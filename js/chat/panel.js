// BrainStone site helper: the chat panel (UI shell only).
//
// This module knows how to show messages, quick-reply buttons, a one-line composer, a checkbox and a
// widget slot, and it owns the dialog behavior (focus trap, Esc, aria-live, inert page behind it).
// It knows nothing about reports. Conversations live in flows (js/chat/flows/*.js), which receive the
// `ui` object from Panel.runFlow(). Phase 2 (live chat) and Phase 3 (AI answers) plug in as flows or as
// a `ui.freeText()` handler, without touching this file's dialog code.
//
// All text is inserted with textContent. Nothing here uses innerHTML, so visitor input cannot inject markup.
// When a flow is cancelled (Start over, or another flow takes over) its pending awaits simply never settle.

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), iframe, [tabindex]';

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids) if (kid) el.append(kid);
  return el;
}

const reduceMotion = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export class Panel {
  /**
   * @param {{root: HTMLElement, launcher: HTMLElement, title: string, subtitle: string, footer: Node,
   *          onClose?: () => void, onRestart?: () => void}} opts
   */
  constructor(opts) {
    this.root = opts.root;
    this.launcher = opts.launcher;
    this.onClose = opts.onClose || (() => {});
    this.onRestart = opts.onRestart || (() => {});
    this.run = null;
    this.currentFlow = null;
    this.flowDone = false;
    this._modal = false;
    this._inerted = [];
    this._build(opts);
  }

  // ---------------------------------------------------------------- DOM
  _build({ title, subtitle, footer }) {
    this.backdrop = h("div", { class: "bs-chat-backdrop", hidden: true });
    this.backdrop.addEventListener("click", () => this.close());

    const closeBtn = h("button", { type: "button", class: "bs-chat-iconbtn", "aria-label": "Close chat", "data-chat-close": true, text: "\u00D7" });
    const restartBtn = h("button", { type: "button", class: "bs-chat-iconbtn bs-chat-restart", "aria-label": "Start over", title: "Start over", text: "\u21BA" });
    closeBtn.addEventListener("click", () => this.close());
    restartBtn.addEventListener("click", () => this.onRestart());
    const head = h("header", { class: "bs-chat-head" },
      h("div", { class: "bs-chat-titles" },
        h("h2", { id: "bs-chat-title", class: "bs-chat-title", text: title }),
        h("p", { id: "bs-chat-sub", class: "bs-chat-sub", text: subtitle })),
      restartBtn, closeBtn);

    this.log = h("div", { class: "bs-chat-log", role: "log", "aria-live": "polite", "aria-relevant": "additions", "aria-label": "Conversation", tabindex: "0" });
    this.actions = h("div", { class: "bs-chat-actions" });
    this.widget = h("div", { class: "bs-chat-widget" });

    this.input = h("input", { class: "bs-chat-input", type: "text", id: "bs-chat-input", autocomplete: "off" });
    this.inputLabel = h("label", { class: "bs-sr", for: "bs-chat-input" });
    this.sendBtn = h("button", { type: "submit", class: "bs-chat-send", text: "Send" });
    this.skipBtn = h("button", { type: "button", class: "bs-chat-skip", hidden: true, text: "Skip" });
    this.error = h("p", { class: "bs-chat-error", id: "bs-chat-error", role: "alert", hidden: true });
    // data-track-skip: the site-wide submit listener (js/tracking.js) must not count each chat answer as a lead.
    this.composer = h("form", { class: "bs-chat-composer", hidden: true, novalidate: true, "data-track-skip": "1" },
      this.inputLabel,
      h("div", { class: "bs-chat-row" }, this.input, this.sendBtn),
      this.skipBtn, this.error);
    this.composer.addEventListener("submit", (e) => { e.preventDefault(); if (this._onCompose) this._onCompose(this.input.value); });
    this.skipBtn.addEventListener("click", () => { if (this._onSkip) this._onSkip(); });

    // Honeypot for the report post. Off-screen, hidden from assistive tech, not focusable.
    this.honeypot = h("input", { type: "text", name: "company", tabindex: "-1", autocomplete: "off" });
    const hp = h("div", { class: "bs-chat-hp", "aria-hidden": "true" }, this.honeypot);

    this.panel = h("section", {
      id: "bs-chat-panel", class: "bs-chat-panel", role: "dialog", "aria-modal": "true",
      "aria-labelledby": "bs-chat-title", "aria-describedby": "bs-chat-sub", hidden: true,
    }, head, this.log, this.widget, this.actions, this.composer, hp, h("div", { class: "bs-chat-foot" }, footer));

    this.panel.addEventListener("keydown", (e) => this._onKeydown(e));
    // Coming back to a restored (non-modal) panel: the first interaction makes it modal.
    this.panel.addEventListener("focusin", () => { if (!this._modal && this.isOpen()) this._engageModal(); });
    this.panel.addEventListener("pointerdown", () => { if (!this._modal && this.isOpen()) this._engageModal(); });

    this.root.append(this.backdrop, this.panel);
  }

  // ---------------------------------------------------------------- dialog behavior
  isOpen() { return !this.panel.hidden; }

  open({ focus = true } = {}) {
    if (this.isOpen()) { if (focus) this.focusPrimary(); return; }
    this.panel.hidden = false;
    this.launcher.hidden = true;
    this.launcher.setAttribute("aria-expanded", "true");
    if (focus) { this._engageModal(); this.focusPrimary(); }
  }

  close({ silent = false } = {}) {
    if (!this.isOpen()) return;
    this.panel.hidden = true;
    this.backdrop.hidden = true;
    this._releaseModal();
    this.launcher.hidden = false;
    this.launcher.setAttribute("aria-expanded", "false");
    try { this.launcher.focus(); } catch (e) { /* ignore */ }
    if (!silent) this.onClose();
  }

  _engageModal() {
    if (this._modal) return;
    this._modal = true;
    this.backdrop.hidden = false;
    // Everything else on the page is inert while the dialog is open, except the mobile Call bar.
    this._inerted = [];
    for (const el of Array.from(document.body.children)) {
      if (el === this.root || el.classList.contains("mobile-call") || el.tagName === "SCRIPT") continue;
      if ("inert" in el && !el.inert) { el.inert = true; this._inerted.push(el); }
    }
  }

  _releaseModal() {
    this._modal = false;
    for (const el of this._inerted) el.inert = false;
    this._inerted = [];
  }

  _visibleFocusables() {
    return Array.from(this.panel.querySelectorAll(FOCUSABLE)).filter((el) =>
      el.tabIndex >= 0 && !el.closest("[hidden]") && !el.closest("[aria-hidden='true']") && (el.offsetParent !== null || el === document.activeElement));
  }

  _onKeydown(e) {
    if (e.key === "Escape" || e.key === "Esc") { e.preventDefault(); e.stopPropagation(); this.close(); return; }
    if (e.key !== "Tab") return;
    const list = this._visibleFocusables();
    if (!list.length) { e.preventDefault(); return; }
    const first = list[0], last = list[list.length - 1], active = document.activeElement;
    if (e.shiftKey && (active === first || !this.panel.contains(active))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (active === last || !this.panel.contains(active))) { e.preventDefault(); first.focus(); }
  }

  /** Put focus on whatever the visitor should use next: composer, first quick reply, or the close button. */
  focusPrimary() {
    let target = null;
    if (!this.composer.hidden) target = this.input;
    else {
      const choice = this.actions.querySelector("button, a[href], input:not([disabled])");
      if (choice) target = choice;
    }
    if (!target) target = this.panel.querySelector("[data-chat-close]");
    try { target.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    this._scroll();
  }

  // ---------------------------------------------------------------- conversation primitives
  _scroll() {
    // After layout settles (the actions area changes the log's height), keep the newest message in view.
    const go = () => this.log.scrollTo({ top: this.log.scrollHeight, behavior: reduceMotion() ? "auto" : "smooth" });
    if (window.requestAnimationFrame) requestAnimationFrame(() => requestAnimationFrame(go)); else go();
  }

  _message(who, text) {
    const bubble = h("div", { class: `bs-msg bs-msg-${who}` },
      h("span", { class: "bs-sr", text: who === "bot" ? "Site helper: " : "You: " }),
      h("span", { class: "bs-msg-text", text }));
    this.log.append(bubble);
    this._scroll();
    return bubble;
  }

  _clearInputs() {
    this.actions.replaceChildren();
    this.composer.hidden = true;
    this.error.hidden = true;
    this.error.textContent = "";
    this.input.removeAttribute("aria-invalid");
    this.input.removeAttribute("aria-describedby");
    this.skipBtn.hidden = true;
    this.input.value = "";
    this._onCompose = null;
    this._onSkip = null;
  }

  reset() {
    if (this.run) this.run.cancelled = true;
    this.run = null;
    this.log.replaceChildren();
    this.widget.replaceChildren();
    this._clearInputs();
    this.currentFlow = null;
    this.flowDone = false;
  }

  /**
   * Run a flow function with a `ui` object. Starting a new flow cancels the previous one but keeps the
   * transcript, so "Get my free website report" can continue the same conversation.
   */
  runFlow(id, fn, ctx) {
    if (this.run) this.run.cancelled = true;
    this.widget.replaceChildren();
    this._clearInputs();
    const run = { cancelled: false };
    this.run = run;
    this.currentFlow = id;
    this.flowDone = false;
    const ui = this._uiFor(run);
    return Promise.resolve()
      .then(() => fn(ui, ctx))
      .then(() => { if (!run.cancelled) this.flowDone = true; })
      .catch((err) => {
        if (run.cancelled) return;
        if (window.console) console.error("[site helper] flow failed", err && err.message);
        ui.say(`Sorry, something went wrong on our end. Please call ${ctx && ctx.config ? ctx.config.phoneDisplay : "(864) 528-4483"}.`);
      });
  }

  _uiFor(run) {
    const panel = this;
    const live = () => !run.cancelled;
    // Promises from a cancelled run never settle on purpose.
    const forever = new Promise(() => {});
    return {
      /** Bot message. */
      say(text) { if (live()) panel._message("bot", text); },
      /** Visitor message (echo of an answer). */
      me(text) { if (live()) panel._message("me", text); },
      /** Screen-reader-only announcement (no visible bubble). */
      announce(text) {
        if (!live()) return;
        panel.log.append(h("div", { class: "bs-sr", text }));
      },
      /** Typing / sending indicator. Returns { label(text), stop() }. */
      typing(label) {
        if (!live()) return { label() {}, stop() {} };
        const cap = h("span", { class: "bs-typing-label", text: label || "" });
        const row = h("div", { class: "bs-msg bs-msg-bot bs-typing" },
          h("span", { class: "bs-sr", text: "Site helper: " }),
          h("span", { class: "bs-dots", "aria-hidden": "true" }, h("i"), h("i"), h("i")), cap);
        panel.log.append(row);
        panel._scroll();
        return {
          label(t) { cap.textContent = t; },
          stop() { row.remove(); },
        };
      },
      /**
       * Quick replies. Each: { id, label, href?, primary?, cta?, external? }. Items with href are links.
       * Resolves with the id of the clicked button (links just navigate).
       */
      choices(items) {
        if (!live()) return forever;
        panel._clearInputs();
        return new Promise((resolve) => {
          for (const it of items) {
            const attrs = { class: "bs-choice" + (it.primary ? " bs-choice-primary" : ""), "data-cta": it.cta };
            let el;
            if (it.href) {
              el = h("a", { ...attrs, href: it.href, target: it.external ? "_blank" : null, rel: it.external ? "noopener" : null, text: it.label });
            } else {
              el = h("button", { ...attrs, type: "button", text: it.label });
              el.addEventListener("click", () => {
                if (!live()) return;
                panel._clearInputs();
                panel._message("me", it.label);
                resolve(it.id);
              });
            }
            panel.actions.append(el);
          }
          if (panel._modal) panel.focusPrimary(); else panel._scroll(); // no focus move while a restored panel is only showing
        });
      },
      /**
       * Ask one question. cfg: { prompt, type, inputmode, autocomplete, placeholder, maxlength, validate,
       * optional, skipLabel, secret }. Resolves with the validated value, or null if skipped.
       */
      ask(cfg) {
        if (!live()) return forever;
        panel._clearInputs();
        panel._message("bot", cfg.prompt);
        return new Promise((resolve) => {
          const input = panel.input;
          input.type = cfg.type || "text";
          input.setAttribute("inputmode", cfg.inputmode || "text");
          input.setAttribute("autocomplete", cfg.autocomplete || "off");
          input.setAttribute("autocapitalize", cfg.autocapitalize || "sentences");
          input.setAttribute("spellcheck", cfg.spellcheck === false ? "false" : "true");
          if (cfg.maxlength) input.setAttribute("maxlength", String(cfg.maxlength)); else input.removeAttribute("maxlength");
          input.placeholder = cfg.placeholder || "";
          panel.inputLabel.textContent = cfg.prompt;
          panel.sendBtn.textContent = "Send";
          panel.composer.hidden = false;
          panel._onCompose = (raw) => {
            if (!live()) return;
            const r = cfg.validate ? cfg.validate(raw) : { ok: true, value: String(raw).trim() };
            if (!r.ok) {
              panel.error.textContent = r.error;
              panel.error.hidden = false;
              input.setAttribute("aria-invalid", "true");
              input.setAttribute("aria-describedby", "bs-chat-error");
              input.focus();
              return;
            }
            panel._clearInputs();
            panel._message("me", r.value || "(left blank)");
            resolve(r.value);
          };
          if (cfg.optional) {
            panel.skipBtn.textContent = cfg.skipLabel || "Skip";
            panel.skipBtn.hidden = false;
            panel._onSkip = () => {
              if (!live()) return;
              panel._clearInputs();
              panel._message("me", cfg.skipLabel || "Skip");
              resolve(null);
            };
          }
          if (panel._modal) panel.focusPrimary(); else panel._scroll(); // no focus move while a restored panel is only showing
        });
      },
      /** A required checkbox plus a Continue button. cfg: { label (text), linkText, linkHref, button }. Resolves true. */
      consent(cfg) {
        if (!live()) return forever;
        panel._clearInputs();
        return new Promise((resolve) => {
          const box = h("input", { type: "checkbox", id: "bs-chat-consent", value: "yes" });
          const label = h("label", { class: "bs-check", for: "bs-chat-consent" }, box,
            h("span", {}, cfg.label + " ", h("a", { href: cfg.linkHref, target: "_blank", rel: "noopener", text: cfg.linkText })));
          const err = h("p", { class: "bs-chat-error", role: "alert", hidden: true });
          const go = h("button", { type: "button", class: "bs-choice bs-choice-primary", text: cfg.button || "Continue" });
          go.addEventListener("click", () => {
            if (!live()) return;
            if (!box.checked) {
              err.textContent = "Please check the box so we know it's okay to email you the report.";
              err.hidden = false;
              box.setAttribute("aria-invalid", "true");
              box.focus();
              return;
            }
            panel._clearInputs();
            panel._message("me", cfg.answer || "Yes, that's okay.");
            resolve(true);
          });
          panel.actions.append(label, err, go);
          if (panel._modal) panel.focusPrimary(); else panel._scroll(); // no focus move while a restored panel is only showing
        });
      },
      /** Show an element (for example the Turnstile widget) above the buttons. Returns an unmount function. */
      mount(el) {
        if (!live()) return () => {};
        panel.widget.replaceChildren(el);
        panel._scroll();
        return () => { if (el.parentNode === panel.widget) panel.widget.replaceChildren(); };
      },
      /** Value of the honeypot input (empty for people). */
      honeypot() { return panel.honeypot.value || ""; },
      /**
       * Hook for Phase 2/3: free typing. onSend(text) is called for each message; return a promise to show
       * progress. Call the returned stop() to hide the composer again.
       */
      freeText(cfg) {
        if (!live()) return () => {};
        panel._clearInputs();
        const input = panel.input;
        input.type = "text";
        input.setAttribute("autocomplete", "off");
        input.setAttribute("maxlength", String(cfg.maxlength || 500));
        input.placeholder = cfg.placeholder || "Type a message";
        panel.inputLabel.textContent = cfg.label || "Message";
        panel.sendBtn.textContent = "Send";
        panel.composer.hidden = false;
        panel._onCompose = (raw) => {
          const v = String(raw).trim();
          if (!live() || !v) return;
          panel.input.value = "";
          panel._message("me", v);
          cfg.onSend(v);
        };
        return () => { if (live()) panel._clearInputs(); };
      },
      isLive: live,
    };
  }
}
