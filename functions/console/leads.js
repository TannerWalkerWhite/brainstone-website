// BrainStone owner console: leads list (Phase 1). Route: /console/leads. Read-only.
// Guarded by functions/console/_middleware.js (Cloudflare Access). Not linked from the public site,
// noindex, and disallowed in robots.txt. Reads the LEADS_DB D1 binding when present.
const LIMIT = 200;

const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeHref = (u) => (/^https?:\/\//i.test(u) ? esc(u) : "");

function page(body, status = 200) {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<title>Leads | BrainStone console</title>
<style>
body{font:16px/1.5 system-ui,"Segoe UI",sans-serif;margin:0;background:#F1F4F5;color:#111827}
main{max-width:72rem;margin:0 auto;padding:1.25rem}
h1{font-size:1.4rem;margin:0 0 .25rem}.muted{color:#5f6673;font-size:.9rem}
.note{background:#fff;border:1px solid #e5e7eb;border-radius:.75rem;padding:1rem;margin:1rem 0}
.lead{background:#fff;border:1px solid #e5e7eb;border-radius:.75rem;padding:.9rem 1rem;margin:.75rem 0}
.lead h2{font-size:1.05rem;margin:0}.row{display:flex;flex-wrap:wrap;gap:.25rem 1.25rem;margin-top:.35rem}
.tag{display:inline-block;background:#D8F6F5;border-radius:999px;padding:0 .6rem;font-size:.8rem;margin-left:.4rem}
a{color:#0b6f6e;word-break:break-all}
</style></head><body><main>
<h1>Leads</h1><p class="muted">Private. Free website report requests, newest first (last ${LIMIT}).</p>
${body}
</main></body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8" } });
}

export async function onRequestGet({ env }) {
  const db = env && env.LEADS_DB && typeof env.LEADS_DB.prepare === "function" ? env.LEADS_DB : null;
  if (!db) {
    return page(`<div class="note"><strong>Leads storage isn't set up yet.</strong><br>
The <code>LEADS_DB</code> D1 binding is missing on this deployment, so there is nothing to show here.
Report requests are still being forwarded by the intake form. See the Phase 1 setup notes to add the database.</div>`);
  }
  let rows;
  try {
    const r = await db.prepare(
      "SELECT id, created_at, name, business_name, website, email, phone, notes, status, report_sent_at, utm_source, utm_campaign " +
      "FROM leads ORDER BY id DESC LIMIT ?1").bind(LIMIT).all();
    rows = r.results || [];
  } catch {
    return page(`<div class="note"><strong>The leads table isn't ready.</strong><br>
Run <code>migrations/0001_leads.sql</code> against the database, then reload.</div>`, 200);
  }
  if (!rows.length) return page(`<div class="note">No leads yet.</div>`);
  const items = rows.map((r) => {
    const web = safeHref(r.website);
    return `<article class="lead"><h2>${esc(r.business_name)} <span class="tag">${esc(r.status || "new")}</span></h2>
<div class="row"><span>${esc(r.name)}</span>
<span><a href="mailto:${esc(encodeURIComponent(r.email).replace(/%40/g, "@"))}">${esc(r.email)}</a></span>
${r.phone ? `<span><a href="tel:${esc(String(r.phone).replace(/[^0-9+]/g, ""))}">${esc(r.phone)}</a></span>` : ""}
<span>${web ? `<a href="${web}" rel="noopener noreferrer nofollow" target="_blank">${esc(r.website)}</a>` : esc(r.website)}</span></div>
${r.notes ? `<p style="margin:.4rem 0 0">${esc(r.notes)}</p>` : ""}
<p class="muted" style="margin:.4rem 0 0">#${esc(r.id)} · ${esc(r.created_at)}${r.report_sent_at ? " · report sent " + esc(r.report_sent_at) : ""}${r.utm_source ? " · src " + esc(r.utm_source) : ""}${r.utm_campaign ? " · " + esc(r.utm_campaign) : ""}</p></article>`;
  }).join("\n");
  return page(items);
}
