// BrainStone site helper: launcher and loader. This is the only file every page loads (as a deferred module).
//
// Page-speed plan: nothing happens until the page has loaded and the browser is idle. Then it adds the
// stylesheet and a small button. The panel code (panel.js) and the conversation flows load only when a
// visitor opens the helper. Turnstile loads only at the last step of the report flow.
//
// No cookies, no trackers and no third-party requests until a visitor reaches the last step of the report
// flow (Turnstile, the same Cloudflare check the /intake form already uses). The only storage written here is
// sessionStorage "bs_chat_open" (open/closed, this tab only). No transcript or personal details are stored.
//
// Plug-in points for later phases:
//   window.BSChat.registerFlow(id, flowFn)       flowFn(ui, ctx), same shape as js/chat/flows/*.js
//   window.BSChat.open(flowId)                   open the helper on a flow ("home" by default)
//   Any element with data-chat-open="report" opens the report flow (its href is the no-JS fallback).
//   Live chat (Phase 2) = a flow that calls ui.freeText({ onSend }) and talks to its own backend.
//   AI answers (Phase 3) = a flow or onSend handler that calls an answers endpoint. Neither touches panel.js.
import { CONFIG } from "./config.js";

// Flow registry: id -> async () => flowFunction(ui, ctx). Built-in flows load on demand.
const flows = new Map([
  ["home", async () => (await import("./flows/home.js")).default],
  ["report", async () => (await import("./flows/report.js")).default],
]);

let root = null, launcher = null, panel = null, panelLoading = null, started = false;
const track = (name, params) => { try { if (window.bsTrack) window.bsTrack(name, params || {}); } catch (e) { /* ignore */ } };
const store = {
  get() { try { return sessionStorage.getItem(CONFIG.stateKey) === "1"; } catch (e) { return false; } },
  set(open) { try { if (open) sessionStorage.setItem(CONFIG.stateKey, "1"); else sessionStorage.removeItem(CONFIG.stateKey); } catch (e) { /* ignore */ } },
};

const ctx = {
  config: CONFIG,
  start: (id) => startFlow(id),
  close: () => panel && panel.close(),
  track,
};

async function getPanel() {
  if (panel) return panel;
  if (!panelLoading) {
    panelLoading = import("./panel.js").then(({ Panel }) => {
      const foot = document.createElement("span");
      foot.append("Prefer to talk? Call ");
      const a = document.createElement("a");
      a.href = CONFIG.phoneHref; a.textContent = CONFIG.phoneDisplay; a.setAttribute("data-cta", "chat-footer-call");
      foot.append(a, ".");
      panel = new Panel({
        root, launcher,
        title: "BrainStone site helper",
        subtitle: "Automated helper, not a live person",
        footer: foot,
        onClose: () => { store.set(false); lift(); },
        onRestart: () => { panel.reset(); startFlow("home"); },
      });
      return panel;
    });
  }
  return panelLoading;
}

async function startFlow(id) {
  const p = await getPanel();
  const load = flows.get(id) || flows.get("home");
  const fn = await load();
  return p.runFlow(flows.has(id) ? id : "home", fn, ctx);
}

/** Open the helper. flowId defaults to the welcome menu. */
async function open(flowId, { restore = false } = {}) {
  if (!started) await boot();
  const p = await getPanel();
  const wanted = flowId || "home";
  const fresh = !p.currentFlow;
  const restart = !fresh && p.flowDone && p.currentFlow !== wanted;
  const finishedSame = !fresh && p.flowDone && p.currentFlow === wanted && wanted === "report";
  p.open({ focus: !restore });
  lift();
  store.set(true);
  if (fresh) {
    track("chat_open");
    await startFlow(wanted);
  } else if (restart || finishedSame) {
    p.reset();
    await startFlow(wanted);
  } else if (wanted !== p.currentFlow && p.currentFlow === "home") {
    await startFlow(wanted); // menu -> chosen flow, same transcript
  } else if (!restore) {
    p.focusPrimary();
  }
}

function lift() {
  // Keep clear of the cookie notice: if it would overlap the right-hand corner, sit above it.
  const base = parseFloat(getComputedStyle(root).getPropertyValue("--bs-chat-base")) || 16;
  const banner = document.getElementById("consent-banner");
  let bottom = base;
  if (banner) {
    const r = banner.getBoundingClientRect();
    // While the panel is open its width is what could collide with the notice (the launcher is hidden then).
    const w = (panel && panel.isOpen() ? panel.panel.offsetWidth : launcher.offsetWidth) || 56;
    const callbar = parseFloat(getComputedStyle(root).paddingBottom) || 0; // anchor padding = Call bar height
    if (r.height && r.right > window.innerWidth - w - 24) bottom = Math.max(base, window.innerHeight - r.top + 12 - callbar);
  }
  root.style.setProperty("--bs-chat-bottom", bottom + "px");
}

function loadCss() {
  return new Promise((resolve) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/css/chat.css";
    link.onload = () => resolve();
    link.onerror = () => resolve();
    document.head.append(link);
  });
}

async function boot() {
  if (started) return;
  started = true;
  await loadCss();
  root = document.createElement("div");
  root.id = "bs-chat";
  root.className = "bs-chat";
  launcher = document.createElement("button");
  launcher.type = "button";
  launcher.className = "bs-chat-launcher";
  launcher.setAttribute("aria-haspopup", "dialog");
  launcher.setAttribute("aria-expanded", "false");
  launcher.setAttribute("aria-controls", "bs-chat-panel");
  launcher.setAttribute("aria-label", "Free website report: chat with our automated site helper");
  launcher.setAttribute("data-cta", "chat-open");
  launcher.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/></svg><span class="bs-chat-launcher-text">Free website report</span>';
  launcher.addEventListener("click", () => open("home"));
  root.append(launcher);
  document.body.append(root);
  lift();
  window.addEventListener("resize", lift);
  new MutationObserver(lift).observe(document.body, { childList: true });
  if ("ResizeObserver" in window) {
    // The cookie notice is added after load; keep the offset right if it changes size.
    const watch = () => { const b = document.getElementById("consent-banner"); if (b) new ResizeObserver(lift).observe(b); };
    watch();
    new MutationObserver(watch).observe(document.body, { childList: true });
  }
}

// Links and buttons marked data-chat-open open the helper; without JS (or if this fails) the href works.
document.addEventListener("click", (e) => {
  const el = e.target.closest && e.target.closest("[data-chat-open]");
  if (!el || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  open(el.getAttribute("data-chat-open") || "home").catch(() => {
    const href = el.getAttribute("href");
    if (href) window.location.assign(href);
  });
});

window.BSChat = {
  open: (id) => open(id),
  close: () => panel && panel.close(),
  registerFlow(id, flowFn) {
    if (!id || typeof flowFn !== "function") return;
    flows.set(id, async () => flowFn);
  },
};

function start() {
  const go = () => boot().then(() => { if (store.get()) open("home", { restore: true }); });
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 200));
  idle(go, { timeout: 2500 });
}
if (document.readyState === "complete") start(); else window.addEventListener("load", start, { once: true });
