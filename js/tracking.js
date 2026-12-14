/* BrainStone tracking loader + events. DRAFT scaffolding.
 * Reads window.BRAINSTONE_TRACKING (js/tracking-config.js). Loads nothing unless an ID is set
 * AND the visitor has accepted the cookie notice.
 *
 * Events sent (GA4 names; Meta equivalents in brackets):
 *   phone_click     tel: link taps                       [Contact]
 *   email_click     mailto: link taps                    [Contact]
 *   generate_lead   contact/intake form submits           [Lead]
 *   cta_click       any element with data-cta="..."
 *   outbound_click  links to other domains
 *   view_pricing    /pricing page view                   [ViewContent]
 * UTM parameters (utm_source, utm_medium, utm_campaign, utm_term, utm_content) are captured on
 * first landing, kept for the session, attached to events, and copied into form hidden fields.
 * UTM capture uses sessionStorage only (no cookie) and stays on this site.
 */
(function () {
  "use strict";
  var cfg = window.BRAINSTONE_TRACKING || {};
  var UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];
  window.dataLayer = window.dataLayer || [];

  function log() { if (cfg.debug && window.console) console.log.apply(console, ["[tracking]"].concat([].slice.call(arguments))); }
  function on(tool, idKey) { return !!(cfg[tool] && cfg[tool].enabled && cfg[tool][idKey]); }

  var tools = {
    ga4: on("ga4", "measurementId"),
    gtm: on("gtm", "containerId"),
    meta: on("metaPixel", "pixelId"),
    clarity: on("clarity", "projectId")
  };
  var anyTool = tools.ga4 || tools.gtm || tools.meta || tools.clarity;
  var storageKey = (cfg.consent && cfg.consent.storageKey) || "bs_consent_v1";

  /* ---------- UTM capture (session only) ---------- */
  var utm = {};
  try {
    var params = new URLSearchParams(window.location.search);
    var stored = JSON.parse(sessionStorage.getItem("bs_utm") || "null");
    var fresh = {};
    UTM_KEYS.forEach(function (k) { if (params.get(k)) fresh[k] = params.get(k).slice(0, 100); });
    if (Object.keys(fresh).length) {
      fresh.landing_page = window.location.pathname;
      sessionStorage.setItem("bs_utm", JSON.stringify(fresh));
      utm = fresh;
    } else if (stored) {
      utm = stored;
    }
  } catch (e) { /* storage blocked: ignore */ }

  function fillUtmFields() {
    document.querySelectorAll("[data-utm]").forEach(function (el) {
      var k = el.getAttribute("data-utm");
      if (utm[k]) el.value = utm[k];
    });
  }

  /* ---------- Consent ---------- */
  function getConsent() { try { return localStorage.getItem(storageKey); } catch (e) { return null; } }
  function setConsent(v) { try { localStorage.setItem(storageKey, v); } catch (e) {} }

  function showBanner() {
    if (document.getElementById("consent-banner")) return;
    var privacy = (cfg.consent && cfg.consent.privacyUrl) || "/privacy";
    var div = document.createElement("div");
    div.id = "consent-banner";
    div.className = "consent-banner";
    div.setAttribute("role", "dialog");
    div.setAttribute("aria-label", "Cookie choices");
    div.innerHTML =
      '<p>We use analytics cookies to see how people find and use this site. ' +
      'They only load if you accept. <a href="' + privacy + '">Privacy</a></p>' +
      '<div class="consent-actions">' +
      '<button type="button" class="btn btn-ghost" data-consent="denied">Decline</button>' +
      '<button type="button" class="btn btn-accent" data-consent="granted">Accept</button></div>';
    document.body.appendChild(div);
    div.addEventListener("click", function (e) {
      var choice = e.target.getAttribute && e.target.getAttribute("data-consent");
      if (!choice) return;
      setConsent(choice);
      div.remove();
      if (choice === "granted") loadTools();
      else if (loaded) window.location.reload(); // drop already-loaded tags
    });
  }

  /* ---------- Loaders ---------- */
  var loaded = false;
  function addScript(src) {
    var s = document.createElement("script");
    s.async = true; s.src = src;
    document.head.appendChild(s);
  }

  function loadTools() {
    if (loaded || !anyTool) return;
    loaded = true;
    if (tools.gtm) {
      window.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
      addScript("https://www.googletagmanager.com/gtm.js?id=" + encodeURIComponent(cfg.gtm.containerId));
    }
    if (tools.ga4) {
      window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
      addScript("https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(cfg.ga4.measurementId));
      window.gtag("js", new Date());
      window.gtag("consent", "default", { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied", analytics_storage: "granted" });
      window.gtag("config", cfg.ga4.measurementId, utm.utm_source ? { campaign_source: utm.utm_source, campaign_medium: utm.utm_medium, campaign_name: utm.utm_campaign } : {});
    }
    if (tools.meta) {
      /* Standard Meta Pixel bootstrap */
      !function (f, b, e, v, n, t, s) { if (f.fbq) return; n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
        if (!f._fbq) f._fbq = n; n.push = n; n.loaded = !0; n.version = "2.0"; n.queue = []; t = b.createElement(e); t.async = !0;
        t.src = v; s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s); }(window, document, "script", "https://connect.facebook.net/en_US/fbevents.js");
      window.fbq("init", cfg.metaPixel.pixelId);
      window.fbq("track", "PageView");
    }
    if (tools.clarity) {
      (function (c, l, a, r, i, t, y) { c[a] = c[a] || function () { (c[a].q = c[a].q || []).push(arguments); };
        t = l.createElement(r); t.async = 1; t.src = "https://www.clarity.ms/tag/" + i;
        y = l.getElementsByTagName(r)[0]; y.parentNode.insertBefore(t, y); })(window, document, "clarity", "script", cfg.clarity.projectId);
    }
    log("tools loaded", tools);
    pageEvents();
  }

  /* ---------- Events ---------- */
  var META_MAP = { phone_click: "Contact", email_click: "Contact", generate_lead: "Lead", view_pricing: "ViewContent" };

  function track(name, params) {
    params = params || {};
    UTM_KEYS.forEach(function (k) { if (utm[k]) params[k] = utm[k]; });
    params.page_path = window.location.pathname;
    window.dataLayer.push(Object.assign({ event: name }, params)); // GTM and debugging
    log(name, params);
    if (!loaded) return;
    if (tools.ga4 && window.gtag) window.gtag("event", name, params);
    if (tools.meta && window.fbq && META_MAP[name]) window.fbq("track", META_MAP[name]);
  }

  var pageEventsSent = false;
  function pageEvents() {
    if (pageEventsSent) return;
    pageEventsSent = true;
    if (/\/pricing(\.html)?\/?$/.test(window.location.pathname)) track("view_pricing");
  }

  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a, button");
    if (!a) return;
    var cta = a.getAttribute("data-cta");
    if (cta) track("cta_click", { cta_id: cta, cta_text: (a.textContent || "").trim().slice(0, 80) });
    if (a.tagName !== "A") return;
    var href = a.getAttribute("href") || "";
    if (href.indexOf("tel:") === 0) track("phone_click", { link_location: cta || "inline" });
    else if (href.indexOf("mailto:") === 0) track("email_click", { link_location: cta || "inline" });
    else if (a.host && a.host !== window.location.host && /^https?:/.test(a.protocol)) track("outbound_click", { link_url: a.href, link_domain: a.hostname });
  }, true);

  // Forms marked data-track-skip fire generate_lead themselves, after a successful send
  // (see js/report.js), so a failed or invalid submit is not counted.
  window.bsTrack = track;

  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (f.getAttribute && f.getAttribute("data-track-skip")) return;
    var formId = f.getAttribute("data-track-form") || f.id || "form";
    track("generate_lead", { form_id: formId }); // never sends field contents
  }, true);

  document.addEventListener("click", function (e) {
    if (e.target.closest && e.target.closest("[data-consent-open]")) {
      if (anyTool) showBanner();
      else alert("This site isn't using any analytics or advertising cookies right now.");
    }
  });

  function init() {
    fillUtmFields();
    if (!anyTool) { log("no tracking IDs set; nothing loaded"); return; }
    var c = getConsent();
    if (c === "granted") loadTools();
    else if (c !== "denied") showBanner();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
