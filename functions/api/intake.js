// BrainStone intake proxy (Cloudflare Pages Function).
// Same-origin form posts from /intake are validated here, then forwarded to the intake service.
// Env (Pages project > Settings > Variables; names only, never commit values):
//   INTAKE_UPSTREAM_URL   optional, overrides DEFAULT_UPSTREAM
//   INTAKE_PROXY_SECRET   optional secret; when set it is sent as X-Intake-Proxy-Secret so the
//                         upstream can reject posts that did not come through this proxy
//   TURNSTILE_SECRET_KEY  optional (stub until Tanner creates a Turnstile widget). When set, every
//                         post must carry a valid cf-turnstile-response token.
// Security pass 2026-12-01: field allowlist + caps, control-char strip, per-IP rate limit,
// honeypot, optional Turnstile, fixed upstream (no user-controlled URLs, so no SSRF).
// Phase 1 (2026-12-03): optional type=website_report (free website report requests from
// /free-website-report). Requires name, business_name, website (public http/https), email and the
// email-consent box; phone is required for now (upstream needs it). The visitor's website is stored as text
// and never fetched here (reports are run by script). Env, names only:
//   LEADS_DB   optional D1 binding. When bound, report requests are also written to the `leads`
//              table (see migrations/0001_leads.sql). When absent, everything still works and the
//              request is forwarded upstream exactly like other intake posts.
const DEFAULT_UPSTREAM = "https://mst-help.duckdns.org/api/intake";
const MAX_BODY_BYTES = 16 * 1024;
const UPSTREAM_TIMEOUT_MS = 10000;
const REPORT_UPSTREAM_TIMEOUT_MS = 25000; // the upstream can take 8-13 s for report posts (preview 152ddc1f)
const LIMITS = { name: 120, phone: 40, device: 200, problem: 4000, callback: 200, notes: 1000,
  type: 40, business_name: 150, website: 300, email: 254, consent_email: 10,
  utm_source: 100, utm_medium: 100, utm_campaign: 100, utm_term: 100, utm_content: 100, landing_page: 200 };
const ALLOWED_TYPES = ["application/x-www-form-urlencoded", "multipart/form-data"];
const NO_STORE = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const TURNSTILE_VERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
// Best-effort per-isolate limiter. A Cloudflare WAF rate-limit rule on /api/intake is the durable layer.
const RATE = { limit: 5, windowMs: 10 * 60 * 1000 };
const hits = new Map();
// Best-effort per-isolate cooldown: one website report request per website per week.
const REPORT_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
const reportHosts = new Map();
const REPORT_PATH = "/free-website-report";

function rateLimited(ip, now = Date.now()) {
  if (!ip) return false;
  const entry = hits.get(ip);
  if (!entry || entry.reset <= now) {
    hits.set(ip, { count: 1, reset: now + RATE.windowMs });
    if (hits.size > 5000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
    return false;
  }
  entry.count += 1;
  return entry.count > RATE.limit;
}

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;

// ---- website_report helpers (exported for unit tests) ----
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;
const HOST_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const BAD_SUFFIX = /\.(local|localhost|internal|lan|home|corp|intranet|test|invalid|example|onion|arpa)$/;

export function validEmail(v) {
  return typeof v === "string" && v.length <= 254 && EMAIL_RE.test(v);
}

// Returns a normalized public http(s) URL string, or null. A bare "example.com" gets https://.
// Rejects other schemes, credentials, IP literals, odd ports, single-label and internal-looking hosts.
export function normalizeWebsite(raw) {
  if (typeof raw !== "string") return null;
  let v = raw.trim();
  if (!v || v.length > 300 || /\s/.test(v)) return null;
  if (/^[a-z][a-z0-9+.\-]*:/i.test(v) && !/^https?:\/\//i.test(v)) return null; // javascript:, data:, ftp:, ...
  if (!/^https?:\/\//i.test(v)) v = "https://" + v.replace(/^\/\//, "");
  let u;
  try { u = new URL(v); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  if (u.port && !((u.protocol === "https:" && u.port === "443") || (u.protocol === "http:" && u.port === "80"))) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!HOST_RE.test(host) || BAD_SUFFIX.test(host)) return null; // also rejects IPv4/IPv6 literals
  u.hash = "";
  const out = u.protocol + "//" + host + (u.pathname === "/" ? "/" : u.pathname) + u.search;
  return out.length <= 300 ? out : null;
}

function reportCooledDown(host, now = Date.now()) {
  const until = reportHosts.get(host);
  return Boolean(until && until > now);
}
function markReport(host, now = Date.now()) {
  reportHosts.set(host, now + REPORT_COOLDOWN_MS);
  if (reportHosts.size > 5000) for (const [k, v] of reportHosts) if (v <= now) reportHosts.delete(k);
}

function d1(env) {
  return env && env.LEADS_DB && typeof env.LEADS_DB.prepare === "function" ? env.LEADS_DB : null;
}

async function d1RecentRequest(db, host, now = Date.now()) {
  try {
    const since = new Date(now - REPORT_COOLDOWN_MS).toISOString();
    const row = await db.prepare("SELECT id FROM leads WHERE website_host = ?1 AND created_at > ?2 LIMIT 1")
      .bind(host, since).first();
    return Boolean(row);
  } catch (e) {
    console.error("leads d1 cooldown check failed");
    return false;
  }
}

async function d1StoreLead(db, c, now = new Date()) {
  try {
    await db.prepare(
      "INSERT INTO leads (created_at, type, name, business_name, website, website_host, email, phone, notes, consent_email," +
      " utm_source, utm_medium, utm_campaign, utm_term, utm_content, landing_page) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)")
      .bind(now.toISOString(), "website_report", c.name, c.business_name, c.website, c.website_host, c.email,
        c.phone || null, c.notes || null, 1, c.utm_source || null, c.utm_medium || null, c.utm_campaign || null,
        c.utm_term || null, c.utm_content || null, c.landing_page || null)
      .run();
    return true;
  } catch (e) {
    console.error("leads d1 insert failed"); // never log lead contents
    return false;
  }
}

async function turnstileOk(env, form, ip) {
  const secret = env && env.TURNSTILE_SECRET_KEY;
  if (!secret) return true; // stub: not enforced until the key exists
  const token = form.get("cf-turnstile-response");
  if (typeof token !== "string" || !token || token.length > 2048) return false;
  const body = new URLSearchParams({ secret, response: token });
  if (ip) body.set("remoteip", ip);
  try {
    const res = await fetch(TURNSTILE_VERIFY, { method: "POST", body, signal: AbortSignal.timeout(5000) });
    const data = await res.json();
    return Boolean(data && data.success);
  } catch {
    return false;
  }
}

function wantsJson(request) {
  const accept = (request.headers.get("accept") || "").toLowerCase();
  return accept.includes("application/json") && !accept.includes("text/html");
}

function fallbackError() {
  return "We couldn't send that note. Please call (864) 528-4483.";
}

// JSON callers (js/intake.js) get the message; plain form posts are redirected back to /intake
// with a fixed flag, so no free text is ever reflected from the URL.
function returnPath(request, type) {
  if (type === "website_report") return REPORT_PATH;
  if (type) return "/intake";
  // Early failures (before the form is parsed) go back to the page the visitor came from.
  try {
    const ref = request.headers.get("referer");
    if (ref && new URL(ref).pathname.replace(/\/$/, "") === REPORT_PATH) return REPORT_PATH;
  } catch { /* fall through */ }
  return "/intake";
}

function reply(request, ok, status, error, type) {
  if (wantsJson(request)) {
    return Response.json(ok ? { ok: true } : { ok: false, error: error || fallbackError() },
      { status, headers: NO_STORE });
  }
  const url = new URL(returnPath(request, type), request.url);
  url.searchParams.set(ok ? "sent" : "error", "1");
  return new Response(null, { status: 303, headers: { location: url.toString(), ...NO_STORE } });
}

function sameOrigin(request) {
  const self = new URL(request.url);
  const origin = request.headers.get("origin");
  if (origin) return origin === self.origin;
  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === self.origin;
    } catch {
      return false;
    }
  }
  const site = request.headers.get("sec-fetch-site");
  return !site || site === "same-origin" || site === "none";
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const waitUntil = typeof context.waitUntil === "function" ? context.waitUntil.bind(context) : null;

  if (!sameOrigin(request)) return reply(request, false, 403);

  const ip = request.headers.get("cf-connecting-ip") || "";
  if (rateLimited(ip)) {
    return reply(request, false, 429, "We're getting a lot of notes right now. Please call (864) 528-4483.");
  }

  const type = (request.headers.get("content-type") || "").toLowerCase();
  if (!ALLOWED_TYPES.some((t) => type.startsWith(t))) return reply(request, false, 415);

  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > MAX_BODY_BYTES) return reply(request, false, 413);

  let form;
  try {
    const raw = await request.arrayBuffer();
    if (raw.byteLength > MAX_BODY_BYTES) return reply(request, false, 413);
    form = await new Request(request.url, { method: "POST", headers: { "content-type": type }, body: raw }).formData();
  } catch {
    return reply(request, false, 400);
  }

  // Honeypot: bots that fill the hidden "company" field get a quiet success and nothing is sent.
  const rawType = form.get("type");
  const isReport = typeof rawType === "string" && rawType.trim() === "website_report";
  const formType = isReport ? "website_report" : "intake";
  if (String(form.get("company") || "").trim()) return reply(request, true, 200, null, formType);

  if (!(await turnstileOk(env, form, ip))) {
    return reply(request, false, 403, "Please confirm you're not a robot, or call (864) 528-4483.", formType);
  }

  const clean = new URLSearchParams();
  for (const [key, max] of Object.entries(LIMITS)) {
    const value = form.get(key);
    if (value === null) continue;
    if (typeof value !== "string") return reply(request, false, 400, null, formType); // no file uploads
    const v = value.replace(CONTROL, "").trim();
    if (v.length > max) return reply(request, false, 400, "That note is too long. Please shorten it, or call (864) 528-4483.", formType);
    if (v) clean.set(key, v);
  }

  if (isReport) return handleWebsiteReport(request, env, clean, waitUntil);
  clean.delete("type"); // unknown or missing type is treated as an ordinary intake post
  for (const k of ["business_name", "website", "email", "consent_email"]) clean.delete(k);

  if (!clean.get("name") || !clean.get("problem")) {
    return reply(request, false, 400, "Please add your name and what's going on.", formType);
  }
  const digits = (clean.get("phone") || "").replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) {
    return reply(request, false, 400, "Please add a phone number we can call back.", formType);
  }

  const r = await forwardUpstream(request, env, clean, formType);
  return reply(request, r.ok, r.status, r.error, formType);
}

async function forwardUpstream(request, env, clean, formType, timeoutMs = UPSTREAM_TIMEOUT_MS) {
  const headers = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  if (env && env.INTAKE_PROXY_SECRET) headers["x-intake-proxy-secret"] = env.INTAKE_PROXY_SECRET;

  let upstream;
  try {
    upstream = await fetch((env && env.INTAKE_UPSTREAM_URL) || DEFAULT_UPSTREAM, {
      method: "POST",
      headers,
      body: clean.toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { ok: false, status: 502, error: null };
  }

  const data = await upstream.json().catch(() => null);
  if (upstream.ok && data && data.ok) return { ok: true, status: 200, error: null };
  // Pass through short upstream validation messages only for 4xx; everything else gets the fallback.
  const msg = upstream.status >= 400 && upstream.status < 500 && data && typeof data.error === "string" && data.error.length <= 200
    ? data.error : null;
  return { ok: false, status: upstream.status >= 400 ? upstream.status : 502, error: msg };
}

// Free website report request. Validates, stores to D1 when bound, forwards upstream like other intake posts.
async function handleWebsiteReport(request, env, clean, waitUntil = null) {
  const T = "website_report";
  const bad = (msg) => reply(request, false, 400, msg, T);
  if (!clean.get("name")) return bad("Please add your name.");
  if (!clean.get("business_name")) return bad("Please add your business name.");
  const email = clean.get("email") || "";
  if (!validEmail(email)) return bad("Please add an email address where we can send the report.");
  const website = normalizeWebsite(clean.get("website") || "");
  if (!website) return bad("Please add your business website, like https://example.com.");
  const consent = clean.get("consent_email");
  if (consent !== "yes") return bad("Please check the box so we know it's okay to email you the report.");
  // Phone is required for now: the upstream (MST app) rejects posts without one. Make it optional
  // again once the upstream accepts phone-less website_report posts or D1 is the source of truth.
  const phone = clean.get("phone") || "";
  const phoneDigits = phone.replace(/\D/g, "");
  if (phoneDigits.length < 7 || phoneDigits.length > 15) return bad("Please add a phone number, in case we have a quick question about your site.");
  const host = new URL(website).hostname.toLowerCase().replace(/^www\./, "");

  // One report request per website per week (best-effort in memory; D1 when bound).
  const db = d1(env);
  if (reportCooledDown(host) || (db && await d1RecentRequest(db, host))) {
    return reply(request, false, 429, "We already have a report request for that website this week. If you need it sooner, call (864) 528-4483.", T);
  }

  const lead = {
    name: clean.get("name"), business_name: clean.get("business_name"), website, website_host: host, email,
    phone, notes: clean.get("notes") || "", utm_source: clean.get("utm_source"), utm_medium: clean.get("utm_medium"),
    utm_campaign: clean.get("utm_campaign"), utm_term: clean.get("utm_term"), utm_content: clean.get("utm_content"),
    landing_page: clean.get("landing_page"),
  };
  const stored = db ? await d1StoreLead(db, lead) : false;

  // Upstream gets the same fields as ordinary intake plus the report fields. `problem` carries a
  // readable summary so the existing upstream shows something useful even before it knows the new fields.
  const out = new URLSearchParams();
  for (const k of ["name", "phone", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "landing_page"]) {
    if (clean.get(k)) out.set(k, clean.get(k));
  }
  out.set("type", T);
  out.set("business_name", lead.business_name);
  out.set("website", website);
  out.set("email", email);
  out.set("device", "Free website report");
  out.set("callback", "Email: " + email);
  out.set("problem", ("Free website report request. Business: " + lead.business_name + ". Website: " + website +
    ". Email: " + email + (lead.notes ? ". What bugs them: " + lead.notes : "")).slice(0, LIMITS.problem));
  if (lead.notes) out.set("notes", lead.notes);

  // When the lead is already safe in D1 the visitor does not wait for the (slow) upstream: it is
  // forwarded in the background. Without D1 we still wait, so a failure can be reported to the visitor.
  if (stored && waitUntil) {
    waitUntil(forwardUpstream(request, env, out, T, REPORT_UPSTREAM_TIMEOUT_MS).then((r) => {
      if (!r.ok) console.error("website_report upstream forward failed; lead is stored in D1");
    }).catch(() => console.error("website_report upstream forward failed; lead is stored in D1")));
    markReport(host);
    return reply(request, true, 200, null, T);
  }
  const result = await forwardUpstream(request, env, out, T, REPORT_UPSTREAM_TIMEOUT_MS);
  // A request counts as received if the upstream accepted it or it was stored in D1.
  if (result.ok || stored) {
    markReport(host);
    return reply(request, true, 200, null, T);
  }
  return reply(request, false, result.status, result.error, T);
}

export async function onRequest(context) {
  if (context.request.method === "POST") return onRequestPost(context);
  return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST", ...NO_STORE } });
}
