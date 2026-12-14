// Real closing prices for the newspaper texture. Yahoo spark endpoint, 20 symbols per call.
import fs from "node:fs";
const T = `AAPL ABBV ABNB ABT ACN ADBE ADI ADP AEP AFL AIG AMAT AMD AMGN AMT AMZN ANET AON APD APH AVGO AXP AZO BA BAC BDX BK BKNG BLK BMY BRK-B BSX C CAT CB CCI CDNS CEG CHTR CI CL CMCSA CME CMG COF COIN COP COST CRM CRWD CSCO CSX CTAS CVS CVX D DASH DE DELL DHR DIS DOW DUK ECL EL ELV EMR EOG EQIX ETN EW EXC F FCX FDX FI FTNT GD GE GILD GIS GM GOOGL GS HCA HD HLT HON HOOD HPQ HUM IBM ICE INTC INTU ISRG ITW JNJ JPM KDP KHC KKR KLAC KMB KO LIN LLY LMT LOW LRCX LULU MA MAR MCD MCHP MCK MCO MDLZ MDT MET META MMC MMM MO MPC MRK MRNA MRVL MS MSFT MSTR MU NEE NFLX NKE NOC NOW NSC NVDA ORCL ORLY OXY PANW PEP PFE PG PGR PH PLD PLTR PM PNC PSX PYPL QCOM REGN ROP RTX SBUX SCHW SHOP SHW SLB SMCI SNOW SNPS SO SPG SPGI SQ SYK T TGT TJX TMO TMUS TSLA TT TXN UBER UNH UNP UPS USB V VLO VRTX VZ WBA WELL WFC WM WMT XOM ZTS ARM ASML TSM BABA PDD SONY TM SAP NVO SHEL BP RIO BHP UL HSBC SPY QQQ DIA IWM GLD SLV TLT HYG XLF XLE XLK SMH ARKK IBIT ETHA MSCI RBLX SNAP PINS DDOG NET ZS OKTA MDB TEAM WDAY ADSK EA TTWO ROKU ETSY EBAY DKNG LYFT RIVN LCID NIO AAL DAL UAL LUV CCL RCL NCLH MGM WYNN LVS`.split(/\s+/);
const out = {};
for (let i = 0; i < T.length; i += 20) {
  const syms = T.slice(i, i + 20).join(",");
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/spark?symbols=${syms}&range=5d&interval=1d`, { headers: { "user-agent": "Mozilla/5.0" } });
  if (!r.ok) { console.error("batch failed", r.status); continue; }
  const j = await r.json();
  for (const [s, v] of Object.entries(j)) {
    const c = (v.close || []).filter((x) => x != null);
    if (c.length < 2) continue;
    out[s] = { close: c.at(-1), prev: c.at(-2), week: c, ts: v.timestamp.at(-1) };
  }
  await new Promise((r) => setTimeout(r, 300));
}
fs.writeFileSync(new URL("./data/closes.json", import.meta.url), JSON.stringify(out));
const any = Object.values(out)[0];
console.log(Object.keys(out).length, "symbols, last session", new Date(any.ts * 1000).toISOString().slice(0, 10));
