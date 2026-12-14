// BrainStone site helper: shared settings. No secrets here (the Turnstile site key is public).
export const CONFIG = {
  endpoint: "/api/intake",
  turnstileSiteKey: "0x4AAAAAAGbmLcSpuAJzmbTs", // same public key as /intake
  turnstileScript: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
  phoneDisplay: "(864) 528-4483",
  phoneHref: "tel:+18645284483",
  submitTimeoutMs: 40000,
  stateKey: "bs_chat_open", // sessionStorage only: "1" while the panel is open. No transcript or PII is stored.
};
