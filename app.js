/* ============================================================================
   TRADING TERMINAL  —  app.js
   Replicates 4 Finviz/TradingView screeners against the Financial Modeling
   Prep STABLE API, renders one data-dense command view, auto-refreshes ~5 min.

   STRATEGY (free-tier safe — FMP's legacy v3/v4 routes and the company-screener
   + batch-quote endpoints are paid-only, so this build avoids them entirely):
     • most-actives + biggest-gainers -> free shared "universe" of live movers
     • /quote?symbol=X (one symbol/call) -> price, %chg, vol, cap, SMA50/200
     • ratios-ttm / key-metrics-ttm / financial-growth -> fundamentals, daily cache
   Each layer is cached in localStorage so a refresh mostly re-hits cache; per-call
   budget matters because the free plan caps daily calls and forbids batching.
   ========================================================================== */

"use strict";

/* ----------------------------- CONFIG ----------------------------- */
const DEFAULTS = {
  FMP_API_KEY: "",
  REFRESH_SECONDS: 300,
  QUOTE_CACHE_SECONDS: 270,
  SCREENER_CACHE_SECONDS: 1800,
  UNIVERSE_LIMIT: 25,
  FUND_CAP: 15,
  ENABLE_FUNDAMENTALS: true,
  ENABLE_INSTITUTIONAL: false,
  MARKET_CAP_LARGE: 10000000000,
  MOOD: { spyUp: 0.2, vixLow: 18, spyDown: -0.5, vixHigh: 26 },
};
const cfg = Object.assign({}, DEFAULTS, window.APP_CONFIG || {});

const FMP_STABLE = "https://financialmodelingprep.com/stable/";
const SA_URL = (t) => `https://seekingalpha.com/symbol/${encodeURIComponent(t)}`;

/* session flags */
let fundamentalsDisabled = !cfg.ENABLE_FUNDAMENTALS; // auto-disables if endpoint is premium-blocked

/* ----------------------------- SCREENER DEFINITIONS ----------------------------- */
/* Each screener mirrors the saved Finviz/TradingView filter logic, but now runs
   ENTIRELY client-side over the shared movers universe (the free plan has no
   server-side screener). Filters that FMP used to do server-side — market-cap
   floor, price band — are applied here against the /quote payload instead.
   quote(q)   = technical test using the live /quote payload (price, cap, SMA, vol)
   needFund   = which fundamentals to fetch+test for surviving candidates
   NOTE: the free /quote has no average-volume field, so the old RVOL (relative-
   volume) tests are replaced by absolute current-volume thresholds. The universe
   is already "most active / biggest gainers", so these names are inherently
   high-RVOL movers.                                                              */
const SCREENERS = [
  {
    id: "capital",
    label: "CAPITAL STRENGTH",
    color: "#ff6a00",
    rank: (q) => q.marketCap,                       // enrich the biggest first
    quote: (q) =>
      q.marketCap > cfg.MARKET_CAP_LARGE &&         // large-cap floor (was server-side)
      q.price > q.priceAvg200,                      // price above 200 SMA
    needFund: { roe: 15, deMax: 0.3, currentMin: 1, epsGrowth: true, inst: 20 },
  },
  {
    id: "prebreakout",
    label: "PREBREAKOUT",
    color: "#00e0d6",
    rank: (q) => q.volume,
    quote: (q) =>
      q.price > q.priceAvg200 &&                    // above 200 SMA
      q.price > q.priceAvg50 &&                     // above 50 SMA
      q.priceAvg50 > q.priceAvg200 &&               // 50 SMA above 200 SMA
      q.volume > 500000,                            // current volume > 500K
    needFund: { epsGrowth: true },
  },
  {
    id: "momentum",
    label: "MOMENTUM / NEWS",
    color: "#ff3b30",
    rank: (q) => q.changesPercentage,
    quote: (q) =>
      q.volume > 500000 &&                          // current volume > 500K
      q.changesPercentage > 3,                      // change > 3%
    needFund: { epsGrowth: true },
  },
  {
    id: "penny",
    label: "PENNY BREAKOUT",
    color: "#ffb000",
    rank: (q) => q.changesPercentage,
    quote: (q) =>
      q.price >= 1 && q.price <= 10 &&              // penny band (was server-side)
      q.volume > 100000 &&                          // current volume > 100K
      q.changesPercentage > 5,                      // change > 5%
    needFund: null,
  },
];

const KEEP_EXCHANGES = new Set(["NYSE", "NASDAQ"]); // NYSE/NASDAQ only

/* ----------------------------- SMALL HELPERS ----------------------------- */
const $ = (id) => document.getElementById(id);
const rvol = (q) => (q.avgVolume > 0 ? q.volume / q.avgVolume : 0);
const today = () => new Date().toISOString().slice(0, 10);
const pad = (n) => String(n).padStart(2, "0");

function fmtNum(n) {
  if (n == null || isNaN(n)) return "—";
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return String(Math.round(n));
}
function fmtPrice(n) { return n == null || isNaN(n) ? "—" : "$" + Number(n).toFixed(2); }
function fmtPct(n) { return n == null || isNaN(n) ? "—" : (n >= 0 ? "+" : "") + Number(n).toFixed(2) + "%"; }

/* ----------------------------- API KEY ----------------------------- */
function getApiKey() {
  const c = cfg.FMP_API_KEY;
  if (c && !c.includes("PASTE")) return c;
  const ls = localStorage.getItem("fmpApiKey");
  return ls || null;
}
function promptForKey() {
  const cur = localStorage.getItem("fmpApiKey") || "";
  const v = window.prompt("Paste your Financial Modeling Prep API key:", cur);
  if (v && v.trim()) {
    localStorage.setItem("fmpApiKey", v.trim());
    hideBanner();
    refresh();
  }
}

/* ----------------------------- CALL COUNTER ----------------------------- */
function callKey() { return "fmpCalls_" + today(); }
function bumpCall() {
  const k = callKey();
  const n = (parseInt(localStorage.getItem(k) || "0", 10) || 0) + 1;
  localStorage.setItem(k, String(n));
  $("callCount").textContent = n;
}
function paintCallCount() { $("callCount").textContent = localStorage.getItem(callKey()) || "0"; }

/* ----------------------------- CACHE ----------------------------- */
function readCache(key) {
  try {
    const raw = localStorage.getItem("c_" + key);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (Date.now() > o.exp) { localStorage.removeItem("c_" + key); return null; }
    return o.data;
  } catch { return null; }
}
function writeCache(key, data, ttlSeconds) {
  try {
    localStorage.setItem("c_" + key, JSON.stringify({ exp: Date.now() + ttlSeconds * 1000, data }));
  } catch { /* quota — ignore */ }
}

/* The free plan only quotes a curated subset of symbols; the rest return 402
   ("Premium Query Parameter"). Remember those for the day so we neither waste
   the daily call budget re-requesting them nor let them crowd out the universe. */
function deadKey() { return "deadSyms_" + today(); }
let DEAD = new Set(readCache(deadKey()) || []);
function markDead(sym) { DEAD.add(sym); writeCache(deadKey(), [...DEAD], 86400); }

/* ----------------------------- FETCH ----------------------------- */
async function stableGet(path, ttl, cacheKey) {
  const key = getApiKey();
  if (!key) throw new Error("NO_API_KEY");

  const ck = cacheKey || path;
  const cached = readCache(ck);
  if (cached !== null) return cached;

  const url = FMP_STABLE + path + (path.includes("?") ? "&" : "?") + "apikey=" + encodeURIComponent(key);
  bumpCall();
  let res;
  try { res = await fetch(url); }
  catch { throw new Error("NETWORK"); }

  // Stable returns 401 for a bad key, 402/403 for plan-gated endpoints (the body
  // is plain text like "Restricted Endpoint…"/"Premium Query Parameter…").
  if (res.status === 401) throw new Error("AUTH");
  if (res.status === 402 || res.status === 403) throw new Error("PREMIUM");
  if (res.status === 429) throw new Error("RATE_LIMIT");
  if (!res.ok) throw new Error("HTTP_" + res.status);

  let data;
  try { data = await res.json(); }
  catch { throw new Error("FMP"); }
  if (data && data["Error Message"]) {
    const m = String(data["Error Message"]);
    if (/api key/i.test(m)) throw new Error("AUTH");
    if (/legacy|premium|restricted|subscription|upgrade|exclusive/i.test(m)) throw new Error("PREMIUM");
    throw new Error("FMP");
  }
  writeCache(ck, data, ttl);
  return data;
}

/* ----------------------------- DATA: SHARED UNIVERSE ----------------------------- */
/* The free plan has no server-side screener, so the universe is the union of the
   two free "movers" feeds. Both are cheap (one call each) and refreshed on the
   screener cache cadence. All four screeners then filter this one list. */
const MOVERS = ["most-actives", "biggest-gainers"];

async function fetchUniverse() {
  const seen = new Set();
  const out = [];
  for (const ep of MOVERS) {
    let rows;
    try { rows = await stableGet(ep, cfg.SCREENER_CACHE_SECONDS, "uni_" + ep); }
    catch (e) { if (e.message === "AUTH" || e.message === "NO_API_KEY") throw e; continue; }
    if (!Array.isArray(rows)) continue;
    for (const r of rows) {
      if (!r || !r.symbol || seen.has(r.symbol)) continue;
      if (DEAD.has(r.symbol)) continue;                                   // unquotable on this plan
      if (!KEEP_EXCHANGES.has((r.exchange || "").toUpperCase())) continue; // NYSE/NASDAQ only
      seen.add(r.symbol);
      out.push({ symbol: r.symbol });
    }
  }
  // cap before quoting — each symbol costs one (non-batchable) free-tier call
  return out.slice(0, cfg.UNIVERSE_LIMIT);
}

/* ----------------------------- DATA: QUOTES (one symbol per call) ----------------------------- */
/* The free plan forbids comma-separated batch quotes, so each symbol is its own
   call. localStorage caching keeps a refresh mostly off the network. */
async function fetchQuotes(symbols) {
  const map = {};
  const uniq = [...new Set(symbols)];
  for (const sym of uniq) {
    if (DEAD.has(sym)) continue; // known-unquotable on this plan — don't spend a call
    let arr;
    try {
      arr = await stableGet("quote?symbol=" + encodeURIComponent(sym), cfg.QUOTE_CACHE_SECONDS, "q_" + sym);
    } catch (e) {
      if (e.message === "AUTH" || e.message === "NO_API_KEY") throw e;
      if (e.message === "PREMIUM") markDead(sym); // free plan refuses this symbol; remember it
      continue; // skip a bad symbol, keep going
    }
    const q = Array.isArray(arr) ? arr[0] : arr;
    if (q && q.symbol) {
      // stable renamed %-change; normalize so the rest of the app is unchanged
      if (q.changesPercentage == null && q.changePercentage != null) q.changesPercentage = q.changePercentage;
      map[q.symbol] = q;
    }
  }
  return map;
}

/* ----------------------------- DATA: FUNDAMENTALS (daily cache) ----------------------------- */
async function getFundamentals(sym, need) {
  const out = { roe: null, de: null, current: null, epsGrowth: null, inst: null };
  if (fundamentalsDisabled || !need) return out;

  try {
    if (need.deMax || need.currentMin) {
      const r = await stableGet(`ratios-ttm?symbol=${encodeURIComponent(sym)}`, 86400, `ratios_${sym}_${today()}`);
      const x = (Array.isArray(r) && r[0]) || {};
      out.de = x.debtToEquityRatioTTM;   // renamed from v3's debtEquityRatioTTM
      out.current = x.currentRatioTTM;
    }
    if (need.roe) {
      // ROE moved out of ratios-ttm into key-metrics-ttm on the stable API
      const k = await stableGet(`key-metrics-ttm?symbol=${encodeURIComponent(sym)}`, 86400, `km_${sym}_${today()}`);
      const x = (Array.isArray(k) && k[0]) || {};
      out.roe = x.returnOnEquityTTM;
    }
    if (need.epsGrowth) {
      const g = await stableGet(`financial-growth?symbol=${encodeURIComponent(sym)}&limit=1`, 86400, `growth_${sym}_${today()}`);
      out.epsGrowth = (Array.isArray(g) && g[0]) ? g[0].epsgrowth : null;
    }
    // institutional ownership is a premium stable endpoint — left unfetched (null => PASS)
  } catch (e) {
    if (e.message === "PREMIUM" || e.message === "AUTH") {
      fundamentalsDisabled = true;
      showBanner("FUNDAMENTAL DATA UNAVAILABLE ON THIS API PLAN — ROE / DEBT / EPS-GROWTH FILTERS SKIPPED.", false);
    }
  }
  return out;
}

/* Apply fundamental thresholds. Missing data => PASS (don't blank the board on free tier). */
function passFundamentals(f, need) {
  if (!need || fundamentalsDisabled) return true;
  if (need.roe != null && f.roe != null && f.roe < need.roe / 100) return false;        // ROE % -> ratio
  if (need.deMax != null && f.de != null && f.de >= need.deMax) return false;
  if (need.currentMin != null && f.current != null && f.current <= need.currentMin) return false;
  if (need.epsGrowth && f.epsGrowth != null && f.epsGrowth <= 0) return false;
  if (need.inst != null && f.inst != null && f.inst < need.inst) return false;
  return true;
}

/* ----------------------------- MARKET MOOD ----------------------------- */
function paintMood(spy, vix) {
  const light = $("moodLight"), state = $("moodState");
  light.className = "mood-light"; state.className = "mood-state";
  if (!spy) { state.textContent = "NO DATA"; return; }

  const chg = spy.changesPercentage;
  const v = vix ? vix.price : null;
  let mood = "yellow", txt = "NEUTRAL";
  const M = cfg.MOOD;
  if (chg >= M.spyUp && (v == null || v < M.vixLow)) { mood = "green"; txt = "RISK-ON"; }
  else if (chg <= M.spyDown || (v != null && v > M.vixHigh)) { mood = "red"; txt = "RISK-OFF"; }

  light.classList.add(mood); state.classList.add(mood); state.textContent = txt;
  $("spyVal").textContent = fmtPrice(spy.price);
  $("spyChg").textContent = fmtPct(chg);
  $("spyChg").className = "v " + (chg >= 0 ? "up" : "down");
  $("vixVal").textContent = v == null ? "—" : v.toFixed(2);
}

/* ----------------------------- ORCHESTRATION ----------------------------- */
let RESULTS = [];               // flat row list across all screeners
let sortState = { key: "changesPercentage", dir: -1 };
const enabled = {};             // screener id -> shown?
SCREENERS.forEach((s) => (enabled[s.id] = true));

async function refresh() {
  if (!getApiKey()) {
    showBanner("NO API KEY SET. CLICK [API KEY] AND PASTE YOUR FINANCIAL MODELING PREP KEY.", true);
    return;
  }
  setLoading(true);
  try {
    // 1) one shared universe from the free movers feeds (cached 30m)
    let universe = [];
    try { universe = await fetchUniverse(); }
    catch (e) { handleErr(e); if (e.message === "AUTH") return; }

    // 2) universe symbols + market indices -> per-symbol quote pass (cached ~5m)
    const allSyms = new Set(["SPY", "^VIX"]);
    universe.forEach((r) => allSyms.add(r.symbol));
    const quotes = await fetchQuotes([...allSyms]);

    paintMood(quotes["SPY"], quotes["^VIX"]);

    // 3) every screener filters the SAME universe: technical -> rank -> cap -> fundamentals
    const rows = [];
    for (const def of SCREENERS) {
      let cands = universe
        .map((r) => quotes[r.symbol])
        .filter((q) => q && isFinite(q.price))   // universe is already NYSE/NASDAQ-only
        .filter((q) => { try { return def.quote(q); } catch { return false; } });

      cands.sort((a, b) => (def.rank(b) || 0) - (def.rank(a) || 0));
      const capped = cands.slice(0, cfg.FUND_CAP * 2); // headroom before fundamentals trim

      const kept = [];
      for (const q of capped) {
        if (kept.length >= cfg.FUND_CAP) break;
        const f = def.needFund ? await getFundamentals(q.symbol, def.needFund) : null;
        if (!passFundamentals(f, def.needFund)) continue;
        kept.push(rowFrom(def, q, "—", f)); // movers feeds carry no sector field
      }
      rows.push(...kept);
    }

    RESULTS = rows;
    renderChips();
    renderTable();
    stampUpdated();
    hideBannerIfClean();
  } catch (e) {
    handleErr(e);
  } finally {
    setLoading(false);
    paintCallCount();
  }
}

function rowFrom(def, q, sector, f) {
  return {
    screener: def.label, screenerId: def.id, color: def.color,
    symbol: q.symbol,
    price: q.price,
    changesPercentage: q.changesPercentage,
    volume: q.volume,
    rvol: rvol(q),
    sector: sector || "—",
    fund: f || null,
  };
}

/* ----------------------------- RENDER: CHIPS ----------------------------- */
function renderChips() {
  const counts = {};
  SCREENERS.forEach((s) => (counts[s.id] = 0));
  RESULTS.forEach((r) => (counts[r.screenerId]++));

  $("filters").innerHTML = SCREENERS.map((s) => `
    <div class="chip ${enabled[s.id] ? "on" : "off"}" data-id="${s.id}">
      <span class="dot" style="background:${s.color}"></span>
      <span>${s.label}</span>
      <span class="cnt">[${counts[s.id]}]</span>
    </div>`).join("");

  document.querySelectorAll(".chip").forEach((el) =>
    el.addEventListener("click", () => {
      const id = el.dataset.id;
      enabled[id] = !enabled[id];
      renderChips(); renderTable();
    }));
}

/* ----------------------------- RENDER: TABLE ----------------------------- */
const COLUMNS = [
  { key: "screener", label: "SCREENER", left: true },
  { key: "symbol", label: "TICKER", left: true },
  { key: "price", label: "PRICE" },
  { key: "changesPercentage", label: "CHG %" },
  { key: "volume", label: "VOLUME" },
  { key: "rvol", label: "RVOL" },
  { key: "sector", label: "SECTOR", left: true },
];

function renderHeader() {
  $("headerRow").innerHTML = COLUMNS.map((c) => {
    const active = sortState.key === c.key;
    const arrow = active ? `<span class="arrow">${sortState.dir < 0 ? "▼" : "▲"}</span>` : "";
    return `<th class="${c.left ? "left" : ""}" data-key="${c.key}">${c.label}${arrow}</th>`;
  }).join("");
  document.querySelectorAll("th[data-key]").forEach((th) =>
    th.addEventListener("click", () => {
      const k = th.dataset.key;
      if (sortState.key === k) sortState.dir *= -1;
      else sortState = { key: k, dir: typeof RESULTS[0]?.[k] === "number" ? -1 : 1 };
      renderTable();
    }));
}

function renderTable() {
  renderHeader();
  const rows = RESULTS.filter((r) => enabled[r.screenerId]).slice().sort((a, b) => {
    const va = a[sortState.key], vb = b[sortState.key];
    if (typeof va === "number" && typeof vb === "number") return (va - vb) * sortState.dir;
    return String(va).localeCompare(String(vb)) * sortState.dir;
  });

  if (!rows.length) {
    $("tbody").innerHTML = `<tr><td class="empty" colspan="7">NO MATCHES — CRITERIA TIGHTEN INTRADAY (RVOL &amp; %CHG BUILD AFTER THE OPEN).</td></tr>`;
    return;
  }

  $("tbody").innerHTML = rows.map((r) => {
    const chgCls = r.changesPercentage >= 0 ? "up" : "down";
    const rvolCls = r.rvol >= 2 ? "rvol-hot" : "";
    return `<tr>
      <td class="left"><span class="tag" style="color:${r.color};border-color:${r.color}">${r.screener}</span></td>
      <td class="left"><a class="ticker" href="${SA_URL(r.symbol)}" target="_blank" rel="noopener">${r.symbol}</a></td>
      <td>${fmtPrice(r.price)}</td>
      <td class="${chgCls}">${fmtPct(r.changesPercentage)}</td>
      <td>${fmtNum(r.volume)}</td>
      <td class="${rvolCls}">${r.rvol ? r.rvol.toFixed(2) + "×" : "—"}</td>
      <td class="left sector">${r.sector}</td>
    </tr>`;
  }).join("");
}

/* ----------------------------- BANNERS / STATUS ----------------------------- */
function showBanner(msg, isErr) {
  const b = $("banner");
  b.textContent = msg;
  b.className = "banner" + (isErr ? " err" : "");
}
function hideBanner() { $("banner").className = "banner hidden"; }
function hideBannerIfClean() { if (!fundamentalsDisabled && getApiKey()) hideBanner(); }

function handleErr(e) {
  const m = e && e.message;
  if (m === "NO_API_KEY") showBanner("NO API KEY SET. CLICK [API KEY] TO ENTER YOURS.", true);
  else if (m === "AUTH") showBanner("API KEY REJECTED (401/403). CLICK [API KEY] TO RE-ENTER.", true);
  else if (m === "RATE_LIMIT") showBanner("FMP RATE LIMIT HIT — DAILY FREE-TIER BUDGET EXHAUSTED. CACHED DATA SHOWN.", true);
  else if (m === "NETWORK") showBanner("NETWORK ERROR REACHING FMP. RETRYING NEXT CYCLE.", true);
  else if (m === "PREMIUM") { /* handled inline */ }
  else showBanner("DATA ERROR: " + (m || "UNKNOWN"), true);
}

function setLoading(on) {
  $("refreshBtn").textContent = on ? "…" : "REFRESH";
  $("lastUpdated").classList.toggle("loading", on);
}
function stampUpdated() {
  const d = new Date();
  $("lastUpdated").textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/* ----------------------------- CLOCK + COUNTDOWN + AUTO-REFRESH ----------------------------- */
let nextRefreshAt = 0;
function tick() {
  const d = new Date();
  $("clock").textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  if (nextRefreshAt) {
    const s = Math.max(0, Math.round((nextRefreshAt - Date.now()) / 1000));
    $("countdown").textContent = `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
  }
}
function scheduleNext() { nextRefreshAt = Date.now() + cfg.REFRESH_SECONDS * 1000; }

let busy = false;
async function cycle() {
  if (busy) return;            // never overlap refreshes
  busy = true;
  scheduleNext();              // push the next tick out immediately so the 1s loop won't re-enter
  try { await refresh(); }
  finally { busy = false; scheduleNext(); }
}

/* ----------------------------- BOOT ----------------------------- */
function boot() {
  if (cfg.ENABLE_INSTITUTIONAL) $("instNote").textContent = "· INSTITUTIONAL OWNERSHIP ENABLED (REQUIRES PREMIUM ENDPOINT)";
  else $("instNote").textContent = "· INSTITUTIONAL OWNERSHIP SKIPPED (PREMIUM ENDPOINT)";

  $("refreshBtn").addEventListener("click", cycle);
  $("keyBtn").addEventListener("click", promptForKey);

  renderChips();
  renderHeader();
  paintCallCount();

  setInterval(tick, 1000);
  tick();

  // auto-refresh loop
  setInterval(() => { if (Date.now() >= nextRefreshAt) cycle(); }, 1000);

  cycle();
}
document.addEventListener("DOMContentLoaded", boot);
