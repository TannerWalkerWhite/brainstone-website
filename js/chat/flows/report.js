// Free website report flow: one question at a time, then the Turnstile check, then POST to /api/intake
// with type=website_report (the same fields as the /free-website-report form; the honeypot is `company`).
import * as v from "../validate.js";

const PRIVACY = "/privacy";

function utmFields() {
  const out = {};
  try {
    const stored = JSON.parse(sessionStorage.getItem("bs_utm") || "null") || {};
    for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "landing_page"]) {
      if (stored[k]) out[k] = String(stored[k]).slice(0, 200);
    }
  } catch (e) { /* storage blocked: skip */ }
  if (!out.landing_page) out.landing_page = window.location.pathname.slice(0, 200);
  return out;
}

// Turnstile is loaded only when the visitor reaches the last step (never on page load).
let turnstileLoading = null;
function loadTurnstile(config) {
  if (window.turnstile) return Promise.resolve(true);
  if (!turnstileLoading) {
    turnstileLoading = new Promise((resolve) => {
      const s = document.createElement("script");
      s.src = config.turnstileScript;
      s.async = true;
      s.onload = () => resolve(Boolean(window.turnstile));
      s.onerror = () => resolve(false);
      document.head.append(s);
      setTimeout(() => resolve(Boolean(window.turnstile)), 8000);
    });
  }
  return turnstileLoading;
}

/** Shows the widget and resolves a getter for the token once the visitor presses Send. */
async function checkStep(ui, ctx) {
  const { config } = ctx;
  ui.say("Last step: a quick check that you're a person, then we'll send your request.");
  const box = document.createElement("div");
  box.className = "bs-turnstile";
  const unmount = ui.mount(box);
  const state = { token: "", failed: false, id: null };
  loadTurnstile(config).then((ok) => {
    if (!ok || !ui.isLive()) { state.failed = true; return; }
    try {
      state.id = window.turnstile.render(box, {
        sitekey: config.turnstileSiteKey, theme: "light",
        callback: (t) => { state.token = t; },
        "error-callback": () => { state.failed = true; return true; },
        "expired-callback": () => { state.token = ""; },
      });
    } catch (e) { state.failed = true; }
  });
  await ui.choices([{ id: "send", label: "Send my request", primary: true, cta: "chat-report-send" }]);
  // If the widget has not finished, give it a few seconds. If it can't load, let the server decide.
  const t0 = Date.now();
  while (!state.token && !state.failed && Date.now() - t0 < 8000 && ui.isLive()) {
    await new Promise((r) => setTimeout(r, 200));
  }
  const token = state.token;
  try { if (state.id != null && window.turnstile) window.turnstile.remove(state.id); } catch (e) { /* ignore */ }
  unmount();
  return token;
}

async function send(ui, ctx, data, token) {
  const { config } = ctx;
  const body = new URLSearchParams({
    type: "website_report", name: data.name, business_name: data.business_name, website: data.website,
    email: data.email, phone: data.phone, consent_email: "yes", company: ui.honeypot(), ...utmFields(),
  });
  if (data.notes) body.set("notes", data.notes);
  if (token) body.set("cf-turnstile-response", token);

  const indicator = ui.typing("Sending your request\u2026");
  const slow = setTimeout(() => {
    indicator.label("Still sending. This can take a few seconds\u2026");
    ui.announce("Still sending. This can take a few seconds.");
  }, 5000);
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const abort = ctl ? setTimeout(() => ctl.abort(), config.submitTimeoutMs) : null;
  try {
    const res = await fetch(config.endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: body.toString(),
      signal: ctl ? ctl.signal : undefined,
    });
    const json = await res.json().catch(() => null);
    if (json && json.ok) return { ok: true };
    return { ok: false, error: (json && typeof json.error === "string" && json.error) || `We couldn't send that. Please try again, or call ${config.phoneDisplay}.` };
  } catch (e) {
    return { ok: false, error: `That's taking longer than expected, and we may already have your request. Please try again, or call ${config.phoneDisplay} to check.` };
  } finally {
    clearTimeout(slow);
    if (abort) clearTimeout(abort);
    indicator.stop();
  }
}

export default async function report(ui, ctx) {
  const { config } = ctx;
  ui.say("Great. We'll look at your public website and email you a one-page report with the top three things to fix. This chat takes about a minute, and we usually send it within one business day.");

  const name = await ui.ask({ prompt: "First, what's your name?", validate: v.text(120, "Please add your name."), autocomplete: "name", maxlength: 120 });
  const first = name.split(/\s+/)[0];
  const business_name = await ui.ask({ prompt: `Thanks, ${first}. What's your business called?`, validate: v.text(150, "Please add your business name."), autocomplete: "organization", maxlength: 150 });
  const website = await ui.ask({ prompt: "What's your business website?", validate: v.website, type: "text", inputmode: "url", autocomplete: "url", autocapitalize: "none", spellcheck: false, placeholder: "yourbusiness.com", maxlength: 300 });
  const email = await ui.ask({ prompt: "What email should we send the report to?", validate: v.email, type: "email", inputmode: "email", autocomplete: "email", autocapitalize: "none", spellcheck: false, maxlength: 254 });
  const phone = await ui.ask({ prompt: "What's the best phone number, in case we have a quick question about your site?", validate: v.phone, type: "tel", inputmode: "tel", autocomplete: "tel", maxlength: 40 });
  const notes = await ui.ask({ prompt: "Anything about your website that bugs you? This is optional.", validate: v.optionalText(1000), optional: true, skipLabel: "Skip", maxlength: 1000, placeholder: "For example: it's slow on my phone" });
  ui.say("One more thing before we send it.");
  await ui.consent({ label: "It's okay to email me this report.", linkText: "Privacy", linkHref: PRIVACY, button: "Continue", answer: "Yes, it's okay to email me the report." });

  const data = { name, business_name, website, email, phone, notes: notes || "" };
  for (;;) {
    const token = await checkStep(ui, ctx);
    const result = await send(ui, ctx, data, token);
    if (result.ok) {
      // Same event as the page form, with no personal details.
      try { if (window.bsTrack) window.bsTrack("generate_lead", { form_id: "chat-bubble", lead_type: "website_report" }); } catch (e) { /* ignore */ }
      ui.say(`Thank you, ${first}. We've got your request. We'll email your report to ${email}, usually within one business day (Monday to Friday). Questions? Call ${config.phoneDisplay}.`);
      const done = ui.choices([
        { href: config.phoneHref, label: "Call Tanner", cta: "chat-call" },
        { id: "close", label: "Close" },
      ]);
      done.then((id) => { if (id === "close") ctx.close(); }); // not awaited: the flow is finished
      return;
    }
    ui.say(result.error);
    const next = await ui.choices([
      { id: "retry", label: "Try again", primary: true },
      { href: config.phoneHref, label: "Call Tanner", cta: "chat-call" },
    ]);
    if (next !== "retry") return;
  }
}
