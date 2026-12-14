/* BrainStone tracking config. DRAFT: every tool is off until a real ID is set here.
 *
 * - Leave an ID as "" and that tool never loads.
 * - Set enabled:false to keep an ID on file but not load it.
 * - Non-essential tools only load after the visitor clicks "Accept" on the cookie notice.
 * - Search Console and Bing verification are <meta> tags, set in build_pages.py
 *   (GOOGLE_SITE_VERIFICATION / BING_SITE_VERIFICATION), not here.
 * - No accounts have been created. IDs below are placeholders.
 */
window.BRAINSTONE_TRACKING = {
  // Google Analytics 4 via gtag.js. Format: "G-XXXXXXXXXX"
  ga4: { enabled: false, measurementId: "" },

  // Google Tag Manager (optional alternative to direct gtag). Format: "GTM-XXXXXXX"
  // Use GA4 OR GTM for analytics, not both, or page views will double count.
  gtm: { enabled: true, containerId: "GTM-MMDTH6ZP" },

  // Meta (Facebook/Instagram) Pixel. Off by default. Format: 15-16 digit number.
  metaPixel: { enabled: false, pixelId: "" },

  // Microsoft Clarity heatmaps/session replay. Off by default. Format: ~10 char project ID.
  clarity: { enabled: false, projectId: "" },

  // Cookie/consent notice. Only shown when at least one tool above is enabled with an ID.
  consent: {
    storageKey: "bs_consent_v1",
    privacyUrl: "/privacy"
  },

  // Set true while testing to log every event to the browser console.
  debug: false
};
