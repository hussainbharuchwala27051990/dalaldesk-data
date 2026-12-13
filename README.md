# DalalDesk daily data

This repo feeds the DalalDesk trading page with fresh NSE data every weekday evening, with no uploads.

```
07:45 IST  Morning Action: overnight global markets → `morning` branch
08:30 IST  Claude's morning check: global cues + which ideas are still valid → DalalDesk
19:00 IST  Evening Action: NSE cash + F&O bhavcopy, index closes, ban list, participant-wise OI,
           FII/DII flows, results and ex-dates, holidays → market.json; scores every past idea → track.json
20:15 IST  Catch-up run in case NSE published late; scripts/focus.js builds focus.json (leaders shortlist + health of every F&O stock)
20:37 IST  Claude's evening Focus check: health of your book, exits, add-on zones, rollovers → DalalDesk and the phone app
Saturday   Claude's Focus review: fundamentals of every shortlisted and book name → theses.json, picks ≤5 Focus ideas
Any change The phone app site (GitHub Pages) rebuilds from app/ and the latest data
```

## The phone app

`app/` is DalalDesk as an installable web app, published with GitHub Pages at
`https://hussainbharuchwala27051990.github.io/dalaldesk-data/`. Open it on your phone and choose
**Add to Home screen** (Chrome on Android) or **Share → Add to Home Screen** (Safari on iPhone).
It works offline with the last downloaded data. The AI buttons only work inside Claude.
Note: a GitHub Pages site on a public repository is public — it shows public market data and the
evening plan only; your trade journal stays on your device or in Claude.

To switch it on once: repository **Settings → Pages → Build and deployment → Source: GitHub Actions**.

## One-time setup (about 10 minutes)

1. **Create a GitHub account** at github.com if you don't have one (free).
2. **Create a new repository** named `dalaldesk-data`. Make it **Public**, so Claude's
   scheduled task can read it without a sign-in. It only holds public NSE market data, and
   there are no passwords or keys in it.
3. **Upload these files**, keeping the folders:
   - `scripts/fetch_nse.py`, `scripts/analyze.js`, `scripts/engine.js`
   - `prompts/master_prompt.md`
   - `README.md`
   - `.github/workflows/nse-daily.yml`. The `.github` folder is hidden on most computers,
     so create this one by hand: **Add file → Create new file**, type
     `.github/workflows/nse-daily.yml` as the name, and paste the file's contents.
4. **Run it once**: open the **Actions** tab, enable workflows if asked, pick
   **NSE daily data → Run workflow**. The first run backfills about a year of data and takes
   15–25 minutes. Later runs take a minute or two.
5. **Check it worked**: switch the branch selector to `data`. You should see `market.json`
   and `status.json` with the latest trading date.
6. **Tell Claude the repo name** (for example `yourname/dalaldesk-data`). Claude then switches
   on the evening scheduled task.

## What's in market.json

| Part | Contents |
|---|---|
| `series.<SYMBOL>.bars` | ~320 days of daily OHLCV for every F&O stock and NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY, sector indices, India VIX. Splits and bonuses are adjusted using NSE's adjusted previous close. |
| `series.<SYMBOL>.fut` | ~90 days of near-month futures: OHLC, settlement, near and total open interest, OI change, volume, expiry, underlying. |
| `series.<SYMBOL>.opt` | Latest option summary: ATM strike and premiums, implied volatility, PCR, max pain, call and put OI walls. |
| `series.<SYMBOL>.ivHist` | Daily ATM implied volatility history. |
| `chains` | NIFTY and BANKNIFTY option chains (nearest two expiries, ±8% strikes). |
| `futMeta` | Lot size, current expiry and next expiry per symbol. |
| `ban` | Securities in the F&O ban period. |

## Troubleshooting

- **The Action fails with "NSE is refusing requests" (HTTP 403).** NSE sometimes blocks cloud
  servers outside India. Re-run later. If it keeps failing, run the fetcher from a computer in
  India as a GitHub *self-hosted runner* (Settings → Actions → Runners → New self-hosted
  runner), then change `runs-on: ubuntu-latest` to `runs-on: self-hosted`.
- **The Action fails at "Publish to the data branch".** Go to Settings → Actions → General →
  Workflow permissions and choose **Read and write permissions**.
- **A stock newly added to F&O has short history.** It fills in day by day, or you can run the
  workflow with **rebuild** ticked to backfill everything again.
- **NSE changes a file format.** The fetcher reads columns by name and supports both the
  current UDiFF format and the older one; if a run breaks, open the run log and share it with Claude.

## Run locally

```bash
pip install requests
python scripts/fetch_nse.py --out data
node scripts/analyze.js data/market.json --capital 500000 --risk 1
```

Educational tool. Not investment advice; not SEBI-registered.
