/* ============================================================================
   CONFIG TEMPLATE  —  copy this file to "config.js" and paste your real key.
   config.js is gitignored so your key is never committed.
   ========================================================================== */
window.APP_CONFIG = {
  // --- REQUIRED -------------------------------------------------------------
  // Your Financial Modeling Prep API key. Get one free at:
  // https://site.financialmodelingprep.com/developer/docs
  FMP_API_KEY: "PASTE_YOUR_FMP_API_KEY_HERE",

  // --- REFRESH / CACHING (tune to stay under the free tier's daily limit) ---
  REFRESH_SECONDS: 300,          // auto-refresh interval (5 min)
  QUOTE_CACHE_SECONDS: 270,      // how long live quotes are reused
  SCREENER_CACHE_SECONDS: 1800,  // how long the movers universe is reused (30 min)
  UNIVERSE_LIMIT: 25,            // symbols quoted per refresh; free plan can't batch,
                                 //   so each symbol = 1 API call. Keep this small.
  FUND_CAP: 15,                  // max symbols per screener that get fundamentals enrichment

  // --- FEATURE TOGGLES ------------------------------------------------------
  ENABLE_FUNDAMENTALS: true,     // ROE / debt-equity / current-ratio / EPS-growth filters
  ENABLE_INSTITUTIONAL: false,   // institutional ownership (premium-only on the stable API)

  // --- THRESHOLDS -----------------------------------------------------------
  MARKET_CAP_LARGE: 10000000000, // "large cap" floor = $10B
  MOOD: { spyUp: 0.2, vixLow: 18, spyDown: -0.5, vixHigh: 26 },
};
