(function () {
  var form = document.getElementById("intake-form");
  if (!form) return;
  var status = document.getElementById("intake-status");
  var OK_TEXT = "We've got your note. A person from our team will read this and follow up. If this is an emergency, call 9-1-1.";
  var ERR_TEXT = "We couldn't send that note. Please call (864) 528-4483.";

  function show(kind, text) {
    if (!status) return;
    status.className = kind === "ok" ? "success" : "error";
    status.hidden = false;
    status.textContent = text;
    try { status.focus(); } catch (e) {}
  }

  // No-JS fallback lands back here with ?sent=1 or ?error=1. Never display text taken from the URL.
  var params = new URLSearchParams(window.location.search);
  if (params.get("sent") === "1") show("ok", OK_TEXT);
  else if (params.has("error")) show("err", ERR_TEXT);

  form.addEventListener("submit", function (e) {
    if (!window.fetch) return;
    e.preventDefault();
    var btn = form.querySelector('[type="submit"]');
    if (btn) btn.disabled = true;

    function resetTurnstile() {
      try { if (window.turnstile) window.turnstile.reset(); } catch (e) {}
    }

    function done(kind, text) {
      if (btn) btn.disabled = false;
      resetTurnstile();
      show(kind, text);
    }

    fetch("/api/intake", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json"
      },
      body: new URLSearchParams(new FormData(form)).toString()
    }).then(function (res) {
      return res.json().catch(function () { return null; });
    }).then(function (data) {
      if (data && data.ok) {
        form.reset();
        done("ok", OK_TEXT);
      } else {
        done("err", (data && typeof data.error === "string" && data.error) || ERR_TEXT);
      }
    }).catch(function () {
      done("err", ERR_TEXT);
    });
  });
})();
