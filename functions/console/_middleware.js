// BrainStone owner console guard (Phase 1, 2026-12-03). Applies to every /console/* route.
// The console is meant to sit behind Cloudflare Access. Access is NOT configured yet, so this guard
// fails closed: without the env below and a valid Access token, every request gets 403/503.
// Env (Pages project > Settings > Variables; names only, never commit values):
//   CF_ACCESS_TEAM_DOMAIN   e.g. yourteam.cloudflareaccess.com (Zero Trust > Settings > Custom pages / team domain)
//   CF_ACCESS_AUD           the Access application's Audience (AUD) tag
//   CONSOLE_ALLOWED_EMAILS  optional, comma-separated; when set the token email must be on the list
//   CONSOLE_DEV_BYPASS      "1" skips the check, and ONLY when the request host is localhost / 127.0.0.1
//                           (for `wrangler pages dev`; never set it on a deployed project)
const TEAM_RE = /^[a-z0-9][a-z0-9-]{0,62}\.cloudflareaccess\.com$/;
const HDR = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow, noarchive",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

let jwksCache = { team: "", keys: null, at: 0 };

function b64urlToBytes(s) {
  const b = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const decodeJson = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

async function getJwks(team, fetchImpl = fetch, now = Date.now(), force = false) {
  if (!force && jwksCache.team === team && jwksCache.keys && now - jwksCache.at < 3600_000) return jwksCache.keys;
  const res = await fetchImpl(`https://${team}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error("jwks");
  const data = await res.json();
  jwksCache = { team, keys: Array.isArray(data.keys) ? data.keys : [], at: now };
  return jwksCache.keys;
}

// Returns the verified payload, or null. Exported for tests.
export async function verifyAccessJwt(token, env, fetchImpl = fetch, now = Date.now()) {
  try {
    const team = String((env && env.CF_ACCESS_TEAM_DOMAIN) || "").toLowerCase();
    const aud = String((env && env.CF_ACCESS_AUD) || "");
    if (!TEAM_RE.test(team) || !aud || typeof token !== "string") return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const header = decodeJson(parts[0]);
    if (header.alg !== "RS256" || !header.kid) return null;
    let keys = await getJwks(team, fetchImpl, now);
    let jwk = keys.find((k) => k.kid === header.kid);
    // Unknown key id: Access may have rotated keys. Refresh once, at most once a minute.
    if (!jwk && now - jwksCache.at >= 60_000) {
      keys = await getJwks(team, fetchImpl, now, true);
      jwk = keys.find((k) => k.kid === header.kid);
    }
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1]));
    if (!ok) return null;
    const p = decodeJson(parts[1]);
    const t = Math.floor(now / 1000);
    if (typeof p.exp !== "number" || p.exp < t) return null;
    if (typeof p.nbf === "number" && p.nbf > t + 60) return null;
    if (p.iss !== `https://${team}`) return null;
    if (!(Array.isArray(p.aud) ? p.aud : [p.aud]).includes(aud)) return null;
    const allowed = String((env && env.CONSOLE_ALLOWED_EMAILS) || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
    if (allowed.length && !allowed.includes(String(p.email || "").toLowerCase())) return null;
    return p;
  } catch {
    return null;
  }
}

function deny(status, text) {
  return new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", ...HDR } });
}

export async function onRequest(context) {
  const { request, env } = context;
  const host = new URL(request.url).hostname;
  const devBypass = env && env.CONSOLE_DEV_BYPASS === "1" && (host === "localhost" || host === "127.0.0.1");
  if (!devBypass) {
    if (!(env && env.CF_ACCESS_TEAM_DOMAIN && env.CF_ACCESS_AUD)) {
      return deny(503, "Console is not set up yet (Cloudflare Access is not configured).");
    }
    const token = request.headers.get("cf-access-jwt-assertion");
    if (!token || !(await verifyAccessJwt(token, env))) return deny(403, "Forbidden");
  }
  const res = await context.next();
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(HDR)) out.headers.set(k, v);
  return out;
}
