const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));

const STOCKS = [
  { symbol: 'ITC.NS', name: 'ITC' },
  { symbol: 'SBIN.NS', name: 'SBI' },
  { symbol: 'WIPRO.NS', name: 'Wipro' },
  { symbol: 'INFY.NS', name: 'Infosys' },
  { symbol: 'HDFCBANK.NS', name: 'HDFC Bank' },
  { symbol: 'RELIANCE.NS', name: 'Reliance' },
  { symbol: 'TCS.NS', name: 'TCS' }
];

const cache = new Map();      // সর্বশেষ সফল ডেটা
const inFlight = new Map();   // একই সময়ে ডাবল রিকোয়েস্ট আটকানো
const CACHE_TTL = 15000;      // ১৫ সেকেন্ড ক্যাশ (দ্রুত লোড ও ব্লক এড়াতে)

async function fetchWithTimeout(url, ms = 7000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'application/json'
      }
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchYahooChart(symbol) {
  const cached = cache.get(symbol);
  if (cached && Date.now() - cached.time < CACHE_TTL) {
    return cached.data;
  }

  if (inFlight.has(symbol)) {
    return inFlight.get(symbol);
  }

  const job = (async () => {
    const urls = [
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=5d`,
      `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=5d`
    ];

    let lastError = null;
    for (const url of urls) {
      try {
        const res = await fetchWithTimeout(url, 7000);
        if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
        const json = await res.json();
        const result = json?.chart?.result?.[0];
        if (!result) throw new Error('ডেটা খালি এসেছে');

        const meta = result.meta || {};
        const timestamps = result.timestamp || [];
        const quote = result.indicators?.quote?.[0] || {};

        const candles = [];
        for (let i = 0; i < timestamps.length; i++) {
          const o = quote.open?.[i];
          const h = quote.high?.[i];
          const l = quote.low?.[i];
          const c = quote.close?.[i];
          if (o != null && h != null && l != null && c != null) {
            candles.push({
              time: timestamps[i],
              open: Number(o.toFixed(2)),
              high: Number(h.toFixed(2)),
              low: Number(l.toFixed(2)),
              close: Number(c.toFixed(2))
            });
          }
        }

        const price = Number((meta.regularMarketPrice || (candles.at(-1)?.close ?? 0)).toFixed(2));
        const prevClose = Number((meta.chartPreviousClose || meta.previousClose || price).toFixed(2));
        const change = Number((price - prevClose).toFixed(2));
        const changePct = prevClose ? Number(((change / prevClose) * 100).toFixed(2)) : 0;

        const data = {
          symbol,
          name: STOCKS.find(s => s.symbol === symbol)?.name || symbol.replace('.NS', ''),
          price,
          prevClose,
          change,
          changePct,
          marketState: meta.marketState || 'CLOSED',
          candles: candles.slice(-60)
        };

        cache.set(symbol, { time: Date.now(), data });
        return data;
      } catch (err) {
        lastError = err;
      }
    }

    // নতুন ডেটা আনতে দেরি/সমস্যা হলে পুরোনো ক্যাশ করা ডেটা দেখাবে
    if (cached) return cached.data;
    throw lastError || new Error('মার্কেট ডেটা আনতে ব্যর্থ');
  })();

  inFlight.set(symbol, job);
  try {
    return await job;
  } finally {
    inFlight.delete(symbol);
  }
}

// সার্ভার চালু হওয়ার সাথে সাথেই ধীরে ধীরে ডেটা ক্যাশ করে রাখা
async function warmUpCache() {
  for (const s of STOCKS) {
    try {
      await fetchYahooChart(s.symbol);
    } catch (_) {}
    await new Promise(r => setTimeout(r, 350));
  }
}

app.get('/api/chart/:symbol', async (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  if (!/^[A-Z0-9.-]{2,20}$/.test(symbol)) {
    return res.status(400).json({ error: 'অবৈধ স্টক সিম্বল' });
  }
  try {
    const data = await fetchYahooChart(symbol);
    res.json(data);
  } catch (err) {
    res.status(503).json({ error: err.message || 'চার্ট লোড হয়নি' });
  }
});

app.get('/api/stocks', async (req, res) => {
  // ক্যাশ করা ডেটা থাকলে দ্রুত পাঠাবে, না থাকলে ধাপে ধাপে আনবে
  const list = [];
  for (const s of STOCKS) {
    try {
      const data = await fetchYahooChart(s.symbol);
      const { candles, ...summary } = data;
      list.push(summary);
    } catch (_) {}
  }
  if (list.length === 0) {
    return res.status(503).json({ error: 'স্টক তালিকা লোড করা যায়নি' });
  }
  res.json(list);
});

app.listen(PORT, () => {
  console.log(`PaperTrade Live Server চলছে পোর্ট ${PORT}-এ`);
  warmUpCache();
});
