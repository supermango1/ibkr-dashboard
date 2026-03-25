# Portfolio Dashboard v3 — No Gateway Required

A live portfolio dashboard with real-time prices, news, alerts, earnings calendar and morning brief. Uses Finnhub for market data — **no IBKR Client Portal Gateway needed**.

## Features

- **Live prices** — real-time quotes from Finnhub for all your holdings
- **News feed** — per-ticker news from Finnhub + Yahoo RSS, filterable
- **Price alerts** — notifies when any holding moves ≥ 3% from previous close
- **Earnings calendar** — upcoming earnings for your stocks
- **Morning brief** — daily summary of portfolio, movers, headlines & upcoming events

## Quick Start (3 steps)

### 1. Get a free Finnhub key
Sign up at **[finnhub.io/register](https://finnhub.io/register)** (takes 30 seconds)

### 2. Add your key
Open `.env` in Cursor and replace `YOUR_KEY_HERE`:
```
FINNHUB_API_KEY=paste_your_key_here
```

### 3. Run
```bash
npm install
npm run dev
```

Open **http://localhost:3000** — done!

## Your Holdings

Your positions are stored in `holdings.json`. I've pre-loaded it with your current IBKR positions. When you buy or sell, just edit this file — the format is straightforward:

```json
{
  "ticker": "EQNR",
  "finnhubSymbol": "EQNR",
  "name": "Equinor ASA",
  "exchange": "NYSE",
  "currency": "USD",
  "position": 675,
  "avgCost": 39.38
}
```

For non-US stocks, Finnhub uses suffixes:
- Australian: `.AX` (e.g. `LYC.AX`)
- London: `.L` (e.g. `CMOD.L`)
- Tokyo: `.T` (e.g. `7203.T`)
- Hong Kong: `.HK` (e.g. `2419.HK`)
- Warsaw: `.WA` (e.g. `KGH.WA`)
- Toronto: `.TO` (e.g. `TXG.TO`)
- Singapore: `.SI` (e.g. `U96.SI`)

## Configuration (.env)

| Variable | Default | What it does |
|----------|---------|-------------|
| `FINNHUB_API_KEY` | — | Your free Finnhub API key |
| `PORT` | `3000` | Dashboard port |
| `PRICE_POLL_MS` | `15000` | Price refresh interval (15s) |
| `NEWS_POLL_MS` | `300000` | News refresh interval (5 min) |
| `ALERT_THRESHOLD_PCT` | `3.0` | Alert trigger threshold |

## Keep It Running on Startup

```bash
npm install -g pm2
pm2 start npm --name "portfolio" -- run dev
pm2 save
pm2 startup
```

Now it auto-starts when your computer boots. Open `localhost:3000` anytime.

## Files

```
├── README.md
├── .env              ← add your Finnhub key here
├── holdings.json     ← your positions (pre-loaded)
├── package.json
├── src/
│   └── server.js     ← Express server + Finnhub integration
└── public/
    └── index.html    ← Dashboard UI
```

## Rate Limits

Finnhub free tier allows 60 API calls/minute. The app staggers requests to stay well under this. With 21 positions, a full price refresh takes ~6 seconds and runs every 15 seconds by default.

## Notes

- Prices may differ slightly from IBKR due to Finnhub's data sources
- Some international tickers may not have full Finnhub coverage — the dashboard handles this gracefully
- For informational purposes only. Not financial advice.
