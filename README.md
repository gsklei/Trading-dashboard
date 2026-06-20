# Trading Terminal

A single-page personal trading dashboard. Black / monospace / electric-orange command-center
styling. Replicates your four Finviz/TradingView screeners against the **Financial Modeling Prep**
API, shows a SPY+VIX market-mood light, color-codes results by screener, links each ticker to
Seeking Alpha, supports sortable columns, and auto-refreshes every 5 minutes.

```
trading-dashboard/
├─ index.html          # page shell
├─ styles.css          # command-center theme
├─ app.js              # screener logic + FMP data layer + rendering
├─ config.js           # YOUR API KEY lives here  (gitignored — never committed)
├─ config.example.js   # template to copy
└─ .gitignore
```

---

## 1. Paste your API key

Open **`config.js`** and replace the placeholder:

```js
FMP_API_KEY: "PASTE_YOUR_FMP_API_KEY_HERE",   // <- your real key here
```

`config.js` is listed in `.gitignore`, so it will **not** be committed to GitHub. (You can tune
refresh interval, caps, and feature toggles in the same file — see the comments there.)

---

## 2. Run it locally first

A browser won't run `fetch()` from a `file://` path cleanly, so serve the folder over HTTP. From
the `trading-dashboard/` directory:

```powershell
# Option A — Python (already on most machines)
python -m http.server 8080

# Option B — Node
npx serve .
```

Open <http://localhost:8080>. You should see the mood light, the four screener chips, and rows
populate within a few seconds. If you see a banner asking for a key, click **API KEY** and paste it
(this stores the key in the browser only — handy on the deployed site, see §5).

---

## 3. Create the GitHub repo

Install [Git](https://git-scm.com/download/win) if you haven't, then in PowerShell:

```powershell
cd C:\Users\abiga\trading-dashboard
git init
git add .
git commit -m "Trading terminal dashboard"
```

> `config.js` is gitignored, so your key is **not** in this commit — confirm with `git status`
> (it should not list `config.js`).

Create the repo on GitHub:

```powershell
# Easiest: GitHub CLI (https://cli.github.com) — prompts you to log in once
gh auth login
gh repo create trading-dashboard --public --source=. --remote=origin --push
```

Or do it in the browser: create a new empty repo named `trading-dashboard` on github.com, then:

```powershell
git remote add origin https://github.com/<your-username>/trading-dashboard.git
git branch -M main
git push -u origin main
```

---

## 4. Turn on GitHub Pages

There are two ways to deploy, depending on how you handle the key (§5):

**A — Deploy from a branch** (use with key option 1 or 2):
1. Repo → **Settings** → **Pages**.
2. **Build and deployment → Source**: **Deploy from a branch**.
3. Branch: **main**, folder: **/ (root)** → **Save**.

**B — GitHub Actions** (use with key option 3, the secret-injection workflow):
1. Repo → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**.
   Name `FMP_API_KEY`, value = your key.
2. Repo → **Settings** → **Pages** → **Source**: **GitHub Actions**.
3. Push to `main` (or **Actions** tab → run *Deploy to GitHub Pages*). The included
   `.github/workflows/deploy.yml` builds `config.js` from the secret and publishes.

Either way, wait ~1 minute. Your site appears at
`https://<your-username>.github.io/trading-dashboard/`. Bookmark it. Done.

---

## 5. The key + GitHub Pages tradeoff (read this)

You asked to keep the key out of the repo — `config.js` is gitignored, so it is. But that means
**`config.js` is not deployed either**, so the live Pages site has no key baked in. Pick one:

- **Recommended — enter it in the browser once.** On the live site, click **API KEY** and paste your
  key. It's saved in that browser's `localStorage` (never in the repo, never in the page source).
  Do this once per device. The 404 you'll see for `config.js` in the console is harmless.

- **Bake it in (simplest, least private).** Remove `config.js` from `.gitignore` and commit it. The
  site just works anywhere — but anyone who views the page can read the key. A **free FMP key is low
  value**; if it leaks, rotate it in the FMP dashboard. Consider making the repo **private** (note:
  serving a *public* Pages site from a private repo needs a paid GitHub plan).

- **Inject at deploy via Actions secret (most secure, no manual entry).** Included as
  `.github/workflows/deploy.yml`. Keep `config.js` gitignored, store the key as a repo **Secret**
  named `FMP_API_KEY`, and the workflow writes `config.js` during each build — the key stays out of
  your repo *and* git history, and the live site works for everyone with no browser step. Set it up
  with **deploy path B** in §4. (The key is still readable in the *served* page's network traffic, as
  with any front-end key — this protects your source/history, not the running page.)

> Reality check: any API key used by front-end JavaScript is visible to whoever loads the page. There
> is no way to fully hide a client-side key on a public site — localStorage entry (option 1) keeps it
> out of your *code*, which is the meaningful win here.

---

## 6. How the screeners map to FMP

The FMP free tier doesn't expose every Finviz/TradingView field, so each screener is built in layers
and the app degrades gracefully (missing fundamental data = the stock is **kept**, not hidden):

| Your criterion | How it's enforced |
|---|---|
| Large cap / price / price-range / avg-volume / exchange | FMP `/stock-screener` (server-side) + NYSE/NASDAQ client filter |
| Price vs 200/50 SMA, SMA50 > SMA200 | `/quote` fields `priceAvg200`, `priceAvg50` |
| % change, volume, **RVOL** | `/quote` — RVOL = `volume ÷ avgVolume` |
| ROE, current ratio, debt/equity | `/ratios-ttm` (fetched once per symbol per day, cached) |
| EPS growth positive | `/financial-growth` (cached daily) |
| Institutional ownership > 20% | `/institutional-ownership` — **off by default** (usually a premium endpoint) |
| Pre-market volume above average | Not on the free tier — **skipped** |

**Notes**
- **RVOL builds through the session.** Before/just after the open, intraday volume is small, so
  Momentum (RVOL>2) and Penny (RVOL>3) may show few/no rows early — that's expected and fills in.
- **LT debt/equity** is approximated by TTM debt/equity (FMP free has no clean LT-only ratio).
- **Daily call budget.** Free tier ≈ 250 calls/day. The header shows **CALLS TODAY**. To stretch it:
  raise `REFRESH_SECONDS`, lower `UNIVERSE_LIMIT`/`FUND_CAP`, or set `ENABLE_FUNDAMENTALS: false` in
  `config.js`. Universe + fundamentals are cached aggressively; only quotes refresh every cycle.

---

## 7. Updating the site later

```powershell
git add .
git commit -m "tweak"
git push
```

Pages redeploys automatically in about a minute.
