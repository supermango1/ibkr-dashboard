require('dotenv').config();
const express = require('express');
const nodeFetch = require('node-fetch');
const path = require('path');
const fs = require('fs');
const RSSParser = require('rss-parser');
const YahooFinance = require('yahoo-finance2').default;
const yahooFinance = new YahooFinance();

const app = express();
const PORT = process.env.PORT || 3000;
const FINNHUB = process.env.FINNHUB_API_KEY || '';
const ALERT_PCT = parseFloat(process.env.ALERT_THRESHOLD_PCT) || 3.0;
const PRICE_POLL = parseInt(process.env.PRICE_POLL_MS) || 15000;
const NEWS_POLL = parseInt(process.env.NEWS_POLL_MS) || 300000;

const rssParser = new RSSParser();

// ── State ──
let priceCache = {};       // { symbol: { c, d, dp, h, l, o, pc, t } }
let newsCache = {};        // { symbol: [articles] }
let earningsCache = {};    // { symbol: { date, epsEstimate, ... } }
let alerts = [];           // [{ ticker, type, pct, message, time }]
let openPrices = {};       // baseline for alerts
let lastNewsFetch = 0;
let lastEarningsFetch = 0;
let fxRates = { GBP: 1, USD: 0.79, JPY: 0.0053, HKD: 0.10, AUD: 0.51, PLN: 0.20, CAD: 0.58, SGD: 0.59 };

app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(express.json());

// ── Load holdings ──
function loadHoldings() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'holdings.json'), 'utf8');
    return JSON.parse(raw);
  } catch (e) {
    console.error('Cannot read holdings.json:', e.message);
    return { account: {}, holdings: [], cash: [] };
  }
}

// ── Save holdings (for UI edits) ──
function saveHoldings(data) {
  fs.writeFileSync(path.join(__dirname, '..', 'holdings.json'), JSON.stringify(data, null, 2));
}

// ═══════════════════════════════════════════
// FINNHUB HELPERS
// ═══════════════════════════════════════════

async function finnhub(endpoint) {
  if (!FINNHUB || FINNHUB === 'YOUR_KEY_HERE') return null;
  try {
    const sep = endpoint.includes('?') ? '&' : '?';
    const r = await nodeFetch(`https://finnhub.io/api/v1/${endpoint}${sep}token=${FINNHUB}`);
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    console.warn('Finnhub error:', endpoint, e.message);
    return null;
  }
}

async function getExchangeRates() {
  const pairs = ['USDBGBP', 'JPYBGBP', 'HKDBGBP', 'AUDBGBP', 'PLNBGBP', 'CADBGBP', 'SGDBGBP'];
  const rates = { GBP: 1 };
  for (const pair of pairs) {
    const from = pair.slice(0, 3);
    try {
      const data = await finnhub('forex/rates?base=' + from);
      if (data && data.quote && data.quote.GBP) {
        rates[from] = data.quote.GBP;
      }
    } catch (e) {}
    await sleep(200);
  }
  // Fallback approximate rates if Finnhub doesn't return them
  if (!rates.USD) rates.USD = 0.79;
  if (!rates.JPY) rates.JPY = 0.0053;
  if (!rates.HKD) rates.HKD = 0.10;
  if (!rates.AUD) rates.AUD = 0.51;
  if (!rates.PLN) rates.PLN = 0.20;
  if (!rates.CAD) rates.CAD = 0.58;
  if (!rates.SGD) rates.SGD = 0.59;
  return rates;
}

// ── Quote (price) for one symbol ──
async function getFinnhubQuote(symbol) {
  const data = await finnhub(`quote?symbol=${encodeURIComponent(symbol)}`);
  if (!data) return null;
  return { ...data, source: 'finnhub' };
}

async function getYahooQuote(symbol) {
  try {
    const result = await yahooFinance.quote(symbol);
    if (!result || !result.regularMarketPrice) return null;
    return {
      c: result.regularMarketPrice,
      pc: result.regularMarketPreviousClose || result.regularMarketPrice,
      d: result.regularMarketChange || 0,
      dp: result.regularMarketChangePercent || 0,
      h: result.regularMarketDayHigh || result.regularMarketPrice,
      l: result.regularMarketDayLow || result.regularMarketPrice,
      o: result.regularMarketOpen || result.regularMarketPrice,
      source: 'yahoo',
    };
  } catch (e) {
    console.warn('Yahoo quote failed for ' + symbol + ':', e.message);
    return null;
  }
}

async function getQuote(symbol) {
  let quote = await getFinnhubQuote(symbol);
  if (!quote || quote.c === 0) quote = await getYahooQuote(symbol);

  if (quote && quote.c) {
    priceCache[symbol] = quote;
    // Alert check (existing logic)
    if (!openPrices[symbol] && quote.pc) openPrices[symbol] = quote.pc; // previous close as baseline
    if (openPrices[symbol]) {
      const pct = ((quote.c - openPrices[symbol]) / openPrices[symbol]) * 100;
      if (Math.abs(pct) >= ALERT_PCT) {
        const existing = alerts.find(a => a.ticker === symbol && Math.sign(a.pctNum) === Math.sign(pct));
        if (!existing) {
          alerts.unshift({
            ticker: symbol,
            type: pct > 0 ? 'up' : 'down',
            pct: pct.toFixed(2),
            pctNum: pct,
            price: quote.c,
            baseline: openPrices[symbol],
            message: `${symbol} ${pct > 0 ? '▲' : '▼'} ${Math.abs(pct).toFixed(2)}% (${openPrices[symbol].toFixed(2)} → ${quote.c.toFixed(2)})`,
            time: new Date().toISOString(),
          });
          alerts = alerts.slice(0, 100);
        }
      }
    }
  }

  return quote;
}

// ── Fetch all quotes with rate-limit-safe staggering ──
async function refreshAllPrices() {
  fxRates = await getExchangeRates();
  const h = loadHoldings();
  for (const holding of h.holdings) {
    await getQuote(holding.finnhubSymbol);
    await sleep(300); // ~3.3 per second = well under 60/min limit
  }
}

// ── Company news ──
async function getCompanyNews(symbol) {
  const today = new Date().toISOString().slice(0, 10);
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const data = await finnhub(`company-news?symbol=${encodeURIComponent(symbol)}&from=${weekAgo}&to=${today}`);
  return (data || []).slice(0, 5).map(a => ({
    source: 'finnhub',
    headline: a.headline,
    summary: a.summary ? a.summary.slice(0, 250) : '',
    url: a.url,
    time: a.datetime ? new Date(a.datetime * 1000).toISOString() : null,
    image: a.image,
    sourceName: a.source,
  }));
}

// ── RSS fallback ──
async function getRSSNews(ticker) {
  // Strip exchange suffixes for RSS
  const cleanTicker = ticker.replace(/\.(AX|L|T|HK|WA|SI|TO)$/i, '');
  try {
    const feed = await rssParser.parseURL(
      `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${cleanTicker}&region=US&lang=en-US`
    );
    return (feed.items || []).slice(0, 3).map(item => ({
      source: 'yahoo_rss',
      headline: item.title,
      summary: item.contentSnippet ? item.contentSnippet.slice(0, 250) : '',
      url: item.link,
      time: item.isoDate || item.pubDate,
      image: null,
      sourceName: 'Yahoo Finance',
    }));
  } catch { return []; }
}

// ── Earnings calendar ──
async function getEarnings(symbol) {
  const today = new Date().toISOString().slice(0, 10);
  const future = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
  const data = await finnhub(`calendar/earnings?symbol=${encodeURIComponent(symbol)}&from=${today}&to=${future}`);
  if (data?.earningsCalendar?.length) {
    const e = data.earningsCalendar[0];
    return { date: e.date, epsEstimate: e.epsEstimate, revenueEstimate: e.revenueEstimate, hour: e.hour };
  }
  return null;
}

// ── Refresh news for all holdings ──
async function refreshAllNews() {
  const now = Date.now();
  if (now - lastNewsFetch < NEWS_POLL && Object.keys(newsCache).length > 0) return;
  const h = loadHoldings();
  for (const holding of h.holdings) {
    const sym = holding.finnhubSymbol;
    const [fh, rss] = await Promise.all([getCompanyNews(sym), getRSSNews(sym)]);
    const all = [...fh, ...rss];
    const seen = new Set();
    newsCache[sym] = all.filter(a => {
      const k = a.headline.toLowerCase().slice(0, 40);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).slice(0, 6);
    await sleep(300);
  }
  lastNewsFetch = now;
}

// ── Refresh earnings ──
async function refreshAllEarnings() {
  const now = Date.now();
  if (now - lastEarningsFetch < 6 * 3600000 && Object.keys(earningsCache).length > 0) return;
  const h = loadHoldings();
  for (const holding of h.holdings) {
    const e = await getEarnings(holding.finnhubSymbol);
    if (e) earningsCache[holding.finnhubSymbol] = e;
    await sleep(250);
  }
  lastEarningsFetch = now;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ═══════════════════════════════════════════
// API ROUTES
// ═══════════════════════════════════════════

// Holdings + live prices merged
app.get('/api/portfolio', (req, res) => {
  const h = loadHoldings();
  const positions = h.holdings.map(hold => {
    const q = priceCache[hold.finnhubSymbol];
    const price = q ? q.c : null;
    const prevClose = q ? q.pc : null;
    const change = q ? q.d : null;
    const changePct = q ? q.dp : null;
    const rate = fxRates[hold.currency] || 1;
    const mktValue = price ? price * hold.position * rate : null;
    const unrealPnl = price ? (price - hold.avgCost) * hold.position * rate : null;
    return {
      ...hold,
      price, prevClose, change, changePct,
      mktValue, unrealPnl,
      high: q ? q.h : null,
      low: q ? q.l : null,
      open: q ? q.o : null,
    };
  });
  const totalMktValue = positions.reduce((a, p) => a + (p.mktValue || 0), 0);
  const totalUnrealPnl = positions.reduce((a, p) => a + (p.unrealPnl || 0), 0);
  const totalCash = h.cash.reduce((a, c) => a + c.amount, 0);
  res.json({
    account: h.account,
    positions,
    cash: h.cash,
    totalMktValue,
    totalUnrealPnl,
    totalCash,
    pricesLoaded: Object.keys(priceCache).length,
    totalPositions: h.holdings.length,
  });
});

// Update holdings from UI
app.post('/api/holdings', (req, res) => {
  try {
    saveHoldings(req.body);
    res.json({ status: 'saved' });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// News
app.get('/api/news', (req, res) => res.json(newsCache));
app.get('/api/news/:symbol', async (req, res) => {
  const sym = req.params.symbol;
  const [fh, rss] = await Promise.all([getCompanyNews(sym), getRSSNews(sym)]);
  res.json([...fh, ...rss].slice(0, 10));
});

// Earnings
app.get('/api/earnings', (req, res) => res.json(earningsCache));

// Alerts
app.get('/api/alerts', (req, res) => res.json(alerts));
app.post('/api/alerts/reset', (req, res) => { openPrices = {}; alerts = []; res.json({ status: 'reset' }); });

// Config
app.get('/api/config', (req, res) => {
  res.json({
    pricePoll: PRICE_POLL,
    newsPoll: NEWS_POLL,
    alertThreshold: ALERT_PCT,
    finnhubConfigured: FINNHUB && FINNHUB !== 'YOUR_KEY_HERE',
  });
});

// Refresh trigger
app.post('/api/refresh', async (req, res) => {
  await refreshAllPrices();
  res.json({ status: 'refreshed', prices: Object.keys(priceCache).length });
});

// SPA
app.get('*', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

// ═══════════════════════════════════════════
// START + BACKGROUND LOOPS
// ═══════════════════════════════════════════

app.listen(PORT, async () => {
  const h = loadHoldings();
  console.log(`\n  ┌──────────────────────────────────────────────────┐`);
  console.log(`  │  Portfolio Dashboard v3.1 (Finnhub + Yahoo)  │`);
  console.log(`  │  → http://localhost:${PORT}                        │`);
  console.log(`  │  → ${h.holdings.length} holdings loaded from holdings.json      │`);
  console.log(`  │  → Finnhub: ${FINNHUB && FINNHUB !== 'YOUR_KEY_HERE' ? 'Configured ✓' : 'NOT SET — add key to .env'}          │`);
  console.log(`  │  → Yahoo Finance: Active (international fallback)        │`);
  console.log(`  │  → Price refresh: every ${PRICE_POLL / 1000}s                    │`);
  console.log(`  │  → Alert threshold: ±${ALERT_PCT}%                        │`);
  console.log(`  └──────────────────────────────────────────────────┘\n`);

  // Initial data load
  console.log('  Fetching initial prices...');
  await refreshAllPrices();
  console.log(`  ✓ ${Object.keys(priceCache).length} prices loaded`);

  console.log('  Fetching news & earnings...');
  await Promise.all([refreshAllNews(), refreshAllEarnings()]);
  console.log(`  ✓ ${Object.values(newsCache).reduce((a, b) => a + b.length, 0)} articles, ${Object.keys(earningsCache).length} earnings dates`);
  console.log('  Ready!\n');

  // Background loops
  setInterval(refreshAllPrices, PRICE_POLL);
  setInterval(refreshAllNews, NEWS_POLL);
  setInterval(refreshAllEarnings, 6 * 3600000);
});
