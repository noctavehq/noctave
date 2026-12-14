// Weekend gap backtest for the retroactive weekend receipt (idea 3).
// For every gap between a session close and the next open that spans a weekend or holiday:
//   P0 = last close (proxy for the perp mark when the trade happens; conservative, because a live
//        perp mark already prices part of the weekend news), P1 = next opening print.
// A maker filling a taker who knows the gap's direction loses |g| minus the correction it receives:
//   uncovered = |g| - alpha * min(|g|, collar)
// The mean of `uncovered` is the spread a maker needs if every taker were informed (upper bound).
// Data: Yahoo Finance daily chart endpoint, cached in data/. Research use only.
import fs from "node:fs";

const TICKERS = (process.argv[2] || "NVDA,TSLA,AAPL,AMZN,META,MSFT").split(",");
const ALPHAS = [0, 0.25, 0.5, 0.75, 1];
const COLLAR = Number(process.env.COLLAR || 0.08);
const DIR = new URL("../data/", import.meta.url);
const SUSPECT = 0.25; // gaps above this are listed and excluded: check them by hand before trusting
const suspects = [];

async function load(t) {
  const f = new URL(`${t}.json`, DIR);
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, "utf8"));
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${t}?range=2y&interval=1d`, { headers: { "user-agent": "Mozilla/5.0" } });
  if (!r.ok) throw new Error(`${t}: HTTP ${r.status}`);
  const j = (await r.json()).chart.result[0];
  const q = j.indicators.quote[0];
  const rows = j.timestamp.map((ts, i) => ({ t: ts, open: q.open[i], close: q.close[i] })).filter((x) => x.open && x.close);
  fs.writeFileSync(f, JSON.stringify(rows));
  return rows;
}

const pct = (x, d = 2) => (x * 100).toFixed(d) + "%";
const quant = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

const out = { collar: COLLAR, generatedFrom: "Yahoo Finance daily, 2y", tickers: {} };
const all = [];
for (const t of TICKERS) {
  const rows = await load(t);
  const gaps = [];
  for (let i = 1; i < rows.length; i++) {
    const days = (rows[i].t - rows[i - 1].t) / 86400;
    if (days < 2) continue; // overnight only: not a weekend or holiday
    const g = (rows[i].open - rows[i - 1].close) / rows[i - 1].close;
    if (Math.abs(g) > SUSPECT) { suspects.push(`${t} ${new Date(rows[i].t * 1000).toISOString().slice(0, 10)} ${pct(g)}`); continue; }
    gaps.push({ g: (rows[i].open - rows[i - 1].close) / rows[i - 1].close, date: new Date(rows[i].t * 1000).toISOString().slice(0, 10) });
  }
  const abs = gaps.map((x) => Math.abs(x.g));
  const worst = gaps.reduce((a, b) => (Math.abs(b.g) > Math.abs(a.g) ? b : a));
  const res = { weekends: gaps.length, meanAbsGap: abs.reduce((a, b) => a + b, 0) / abs.length, p95AbsGap: quant(abs, 0.95), worst, beyondCollar: abs.filter((x) => x > COLLAR).length, byAlpha: {} };
  for (const a of ALPHAS) {
    const un = abs.map((x) => x - a * Math.min(x, COLLAR));
    res.byAlpha[a] = { meanUncovered: un.reduce((x, y) => x + y, 0) / un.length, p95Uncovered: quant(un, 0.95), marginPerSide: a * COLLAR };
  }
  out.tickers[t] = res;
  all.push(...abs);
}

console.log(`\nWeekend and holiday gaps, last 2 years. Collar ${pct(COLLAR, 0)}. Spread = mean uncovered gap if every taker is informed.\n`);
console.log("ticker  weekends  mean|gap|  p95|gap|  worst              " + ALPHAS.map((a) => `a=${a}`.padEnd(9)).join(""));
for (const [t, r] of Object.entries(out.tickers)) {
  console.log(`${t.padEnd(8)}${String(r.weekends).padEnd(10)}${pct(r.meanAbsGap).padEnd(11)}${pct(r.p95AbsGap).padEnd(10)}${(pct(r.worst.g) + " " + r.worst.date).padEnd(19)}` +
    ALPHAS.map((a) => pct(r.byAlpha[a].meanUncovered).padEnd(9)).join(""));
}
const ex = out.tickers[TICKERS[0]];
console.log(`\nReading: for ${TICKERS[0]}, a maker quoting a fully informed taker needs about ${pct(ex.byAlpha[0].meanUncovered)} spread at alpha 0, ` +
  `${pct(ex.byAlpha[0.5].meanUncovered)} at alpha 0.5 and ${pct(ex.byAlpha[1].meanUncovered)} at alpha 1 (only gaps beyond the collar stay uncovered).`);
if (suspects.length) console.log(`Excluded as suspect data (|gap| > ${pct(SUSPECT, 0)}): ${suspects.join("; ")}`);
out.suspectExcluded = suspects;
console.log(`Gaps beyond the ${pct(COLLAR, 0)} collar across all tickers: ${all.filter((x) => x > COLLAR).length} of ${all.length}.\n`);
fs.writeFileSync(new URL("backtest.json", DIR), JSON.stringify(out, null, 2));
