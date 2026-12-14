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

// ৫ সেকেন্ডের ক্যাশ যাতে ঘনঘন রিকোয়েস্টে ব্লক না হয়
const cache = new Map();
const CACHE_TTL = 5000;

async function fetchYahooChart(symbol, interval = '5m', range = '1d') {
  const key = `${symbol}_${interval}_${range}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.time < CACHE_TTL) {
    return cached.data;
  }

  const urls = [
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`,
    `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`
  ];

  let lastError = null;
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
          'Accept': 'application/json'
        }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result) throw new Error('ডেটা পাওয়া যায়নি');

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
            close: Number(c.toFixed(2)),
            volume: quote.volume?.[i] || 0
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
        candles
      };

      cache.set(key, { time: Date.now(), data });
      return data;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('মার্কেট ডেটা আনতে ব্যর্থ');
}

// সব স্টকের লাইভ দাম
app.get('/api/stocks', async (req, res) => {
  const results = await Promise.allSettled(
    STOCKS.map(s => fetchYahooChart(s.symbol, '5m', '1d'))
  );

  const list = results
    .filter(r => r.status === 'fulfilled')
    .map(r => {
      const { candles, ...summary } = r.value;
      return summary;
    });

  if (list.length === 0) {
    return res.status(503).json({ error: 'লাইভ ডেটা লোড করা যায়নি, একটু পর চেষ্টা করুন।' });
  }
  res.json(list);
});

// নির্দিষ্ট স্টকের চার্ট ও দাম
app.get('/api/chart/:symbol', async (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  if (!/^[A-Z0-9.-]{2,20}$/.test(symbol)) {
    return res.status(400).json({ error: 'অবৈধ স্টক সিম্বল' });
  }
  try {
    const data = await fetchYahooChart(symbol, '5m', '1d');
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'চার্ট লোড করতে সমস্যা হয়েছে' });
  }
});

app.listen(PORT, () => {
  console.log(`PaperTrade Live Server চলছে পোর্ট ${PORT}-এ`);
});
