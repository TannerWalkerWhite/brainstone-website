(function () {
  var form = document.getElementById("report-form");
  if (!form) return;
  var status = document.getElementById("report-status");
  var OK_TEXT = "Thanks, we've got your request. We'll email your report to the address you gave us, usually within one business day (Monday to Friday). Questions? Call (864) 528-4483.";
  var ERR_TEXT = "We couldn't send that. Please try again, or call (864) 528-4483.";

  function show(kind, text) {
    if (!status) return;
    status.className = kind === "ok" ? "success" : kind === "info" ? "info" : "error";
    status.hidden = false;
    status.textContent = text;
    try { status.focus(); } catch (e) {}
  }

  function showSuccess() {
    form.hidden = true;
    var note = form.parentNode && form.parentNode.querySelector("p.small");
    if (note) note.hidden = true;
    show("ok", OK_TEXT);
  }

  // No-JS fallback lands back here with ?sent=1 or ?error=1. Never display text taken from the URL.
  var params = new URLSearchParams(window.location.search);
  if (params.get("sent") === "1") showSuccess();
  else if (params.has("error")) show("err", ERR_TEXT);

  // Same rule as the server: a bare domain is fine, but only http(s) public-looking hosts.
  function websiteOk(v) {
    v = (v || "").trim();
    if (!v || /\s/.test(v)) return false;
    if (/^[a-z][a-z0-9+.\-]*:/i.test(v) && !/^https?:\/\//i.test(v)) return false;
    try {
      var u = new URL(/^https?:\/\//i.test(v) ? v : "https://" + v);
      return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(u.hostname);
    } catch (e) { return false; }
  }

  form.addEventListener("submit", function (e) {
    var site = form.elements["website"];
    if (site && !websiteOk(site.value)) {
      e.preventDefault();
      show("err", "Please add your business website, like https://yourbusiness.com.");
      try { site.focus(); } catch (x) {}
      return;
    }
    if (!window.fetch) return; // plain form post, server redirects back with ?sent=1
    e.preventDefault();
    var btn = form.querySelector('[type="submit"]');
    var idleLabel = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "Sending\u2026 this can take a few seconds"; btn.setAttribute("aria-busy", "true"); }
    // Plain-text progress note so screen readers hear it too (the status box is focusable and announced).
    show("info", "Sending\u2026 this can take a few seconds.");

    function resetTurnstile() {
      try { if (window.turnstile) window.turnstile.reset(); } catch (x) {}
    }
    function restoreButton() {
      if (btn) { btn.disabled = false; btn.textContent = idleLabel; btn.removeAttribute("aria-busy"); }
    }
    function failed(text) {
      restoreButton();
      resetTurnstile();
      show("err", text);
    }

    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 40000) : null;
    fetch("/api/intake", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(new FormData(form)).toString(),
      signal: ctl ? ctl.signal : undefined
    }).then(function (res) {
      return res.json().catch(function () { return null; });
    }).then(function (data) {
      if (data && data.ok) {
        form.reset();
        restoreButton();
        // generate_lead only after a successful send; no field contents are ever sent to analytics.
        try {
          if (window.bsTrack) window.bsTrack("generate_lead", { form_id: "free-website-report", lead_type: "website_report" });
        } catch (x) {}
        showSuccess();
      } else {
        failed((data && typeof data.error === "string" && data.error) || ERR_TEXT);
      }
    }).catch(function () {
      failed("That's taking longer than expected, and we may already have your request. Please try again, or call (864) 528-4483 to check.");
    }).then(function () { if (timer) clearTimeout(timer); });
  });
})();
