// Accelerated run on Robinhood Chain testnet (46630): Weekend Swap, Recall Relay and Freeze Lending through a
// full cycle in about an hour, on a TEST calendar whose one session opens minutes after deployment and lasts
// 40 minutes. Everything else is as in scripts/testnet.cjs (the real-calendar run): real chain, real
// transactions, an official testnet stock token (AMZN here, because the run on the real calendar holds the TSLA),
// real AMZN prices from Yahoo Finance at each step. USDG is a test token and the perp is a mock.
// Contract windows are unchanged: the 30-minute print challenge and the open + 15 min auction delay are real waits.
//   npx hardhat run scripts/testnet-accel.cjs --network rhtest
const fs = require("node:fs");
const path = require("node:path");
const { ethers, network } = require("hardhat");

const OUT = path.join(__dirname, "..", "data", "testnet-accel.json");
const EXPLORER = "https://explorer.testnet.chain.robinhood.com";
const AMZN = "0x5884aD2f920c162CFBbACc88C9C51AA75eC09E02"; // official RH testnet stock token (faucet)
const E = (n) => ethers.parseEther(String(n)), F = (x) => Number(ethers.formatEther(x));
const usd = (x) => "$" + (typeof x === "bigint" ? F(x) : x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MIN = 60;

async function quote() {
  const r = await fetch("https://query1.finance.yahoo.com/v8/finance/chart/AMZN?interval=1m&range=1d&includePrePost=true", { headers: { "user-agent": "Mozilla/5.0" } });
  const res = (await r.json()).chart.result[0], c = res.indicators.quote[0].close;
  for (let i = c.length - 1; i >= 0; i--) if (c[i]) return { px: c[i], at: res.timestamp[i] };
  return { px: res.meta.regularMarketPrice, at: res.meta.regularMarketTime };
}

const S = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { steps: [], done: {}, addr: {} };
const save = () => fs.writeFileSync(OUT, JSON.stringify({ ...S, updated: new Date().toISOString() }, null, 2));
let W;
async function tx(p) { return (await (await p).wait()).hash; }
const recent = async () => Math.max(0, (await ethers.provider.getBlockNumber()) - 3_000_000); // RPC caps log queries at 10M blocks
const now = async () => (await ethers.provider.getBlock("latest")).timestamp;
const hm = (t) => new Date(t * 1000).toISOString().slice(11, 16) + " UTC";

async function step(desk, id, due, fn) {
  if (S.done[id]) return true;
  const d = await due();
  if (d !== true) { console.log(`  [${desk}] waiting: ${id} (${d})`); return false; }
  const r = await fn();
  S.done[id] = { at: new Date().toISOString(), tx: r.tx || null, ...(r.data || {}) };
  if (r.text) S.steps.push({ desk, id, at: S.done[id].at, text: r.text, tx: r.tx || null, txUrl: r.tx ? `${EXPLORER}/tx/${r.tx}` : null });
  save();
  console.log(`  [${desk}] ${id}: ${r.text || "ok"}${r.tx ? "  " + r.tx : ""}`);
  return true;
}
const always = async () => true;
const after = (t, label) => async () => (await now()) >= t ? true : `at ${hm(t)}, ${label}`;

async function deploy(name, key, ...args) {
  if (!S.addr[key]) {
    const c = await (await ethers.getContractFactory(name, W.owner)).deploy(...args);
    await c.waitForDeployment();
    S.addr[key] = await c.getAddress(); save();
    console.log(`  deployed ${key} (${name}) ${S.addr[key]}`);
  }
  return ethers.getContractAt(name, S.addr[key]);
}

async function main() {
  if (network.name !== "rhtest") throw new Error("run with --network rhtest");
  const s = await ethers.getSigners();
  W = { owner: s[0], holder: s[1], maker: s[2], lender: s[3], short: s[4], standby: s[5], borrower: s[6], buyer: s[7] };
  S.wallets = Object.fromEntries(Object.entries(W).map(([k, v]) => [k, v.address]));
  S.chain = { name: "Robinhood Chain testnet", chainId: 46630, explorer: EXPLORER };
  S.calendar = "accelerated test calendar";
  S.addr.AMZN = AMZN;
  const amzn = await ethers.getContractAt("MockToken", AMZN);

  // The test session: opens 15 minutes after the first run, lasts 40 minutes. Two later real sessions follow it.
  if (!S.open) { S.open = (await now()) + 15 * MIN; S.close = S.open + 40 * MIN; save(); }
  console.log(`Accelerated run, test session ${hm(S.open)} to ${hm(S.close)}`);

  const usdg = await deploy("MockToken", "USDG", "USDG test", "USDG");
  const mark = await deploy("MarkOracle", "MarkOracle");
  const cal = await deploy("NyseCalendar", "TestCalendar");
  const print = await deploy("OpeningPrintOracle", "OpeningPrintOracle", S.addr.USDG, S.addr.TestCalendar, E(100));
  const swap = await deploy("WeekendSwap", "WeekendSwap", S.addr.USDG, S.addr.MarkOracle, S.addr.TestCalendar, S.addr.OpeningPrintOracle);
  const rr = await deploy("RecallRelay", "RecallRelay", AMZN, S.addr.USDG, S.addr.MarkOracle, S.addr.TestCalendar);
  const lend = await deploy("FreezeLending", "FreezeLending", AMZN, S.addr.USDG, S.addr.MarkOracle, S.addr.TestCalendar);
  const perp = await deploy("MockPerp", "MockPerp", S.addr.USDG, S.addr.MarkOracle, AMZN, E(10));
  const vault = await deploy("FreezeVault", "FreezeVault", S.addr.USDG, S.addr.MockPerp);

  await step("setup", "calendar", always, async () => {
    const day = 86400, o = [S.open, S.open + day, S.open + 2 * day], c = [S.close, S.close + day, S.close + 2 * day];
    return { tx: await tx(cal.addSessions(o, c)), text: `Test calendar: one 40-minute session opening at ${hm(S.open)}, so a full open-to-close cycle fits in an hour.` };
  });
  await step("setup", "fund", always, async () => {
    for (const k of ["holder", "lender", "standby", "borrower"]) await tx(amzn.connect(W.owner).transfer(W[k].address, E(1)));
    for (const w of Object.values(W)) await tx(usdg.mint(w.address, E(20_000)));
    await tx(usdg.mint(S.addr.FreezeLending, E(10_000))); await tx(usdg.mint(S.addr.FreezeVault, E(5_000))); await tx(usdg.mint(S.addr.MockPerp, E(5_000)));
    await tx(swap.setMenu(5000, 800));
    for (const c of [lend, vault]) await tx(c.setRelayer(W.owner.address, true));
    const MAX = ethers.MaxUint256, ap = (w, t, sp) => tx(t.connect(w).approve(sp, MAX));
    await ap(W.owner, usdg, S.addr.OpeningPrintOracle); await ap(W.owner, usdg, S.addr.FreezeLending);
    for (const w of [W.holder, W.maker]) { await ap(w, usdg, S.addr.WeekendSwap); await ap(w, amzn, S.addr.WeekendSwap); }
    for (const w of [W.lender, W.short, W.standby]) { await ap(w, usdg, S.addr.RecallRelay); await ap(w, amzn, S.addr.RecallRelay); }
    for (const w of [W.borrower, W.buyer]) { await ap(w, usdg, S.addr.FreezeLending); await ap(w, amzn, S.addr.FreezeLending); }
    return { text: "Wallets funded with test USDG; four of them hold 1 official testnet AMZN each." };
  });

  const q = await quote(), pxE = E(q.px.toFixed(2));
  const setMark = (p) => tx(mark.set(AMZN, p));

  // Weekend Swap
  await (async () => {
    if (!(await step("weekend", "w-trade", async () => (await cal.isOpen(await now())) ? "session open" : true, async () => {
      await setMark(pxE);
      await tx(swap.connect(W.maker).postQuote(AMZN, false, E(1), 30, 5000, (await now()) + 86400));
      const h = await tx(swap.connect(W.holder).fill(Number(await swap.quoteCount()) - 1, E(1), pxE * 9960n / 10000n));
      const id = Number(await swap.tradeCount()) - 1, t = await swap.trades(id);
      return { tx: h, data: { trade: id, p0: q.px }, text: `Before the test open, a holder sells 1 testnet AMZN at ${usd(t.px)}: the mark (${usd(t.p0)}, AMZN's latest real quote) minus 0.30 %. Each side locks ${usd(t.margin)} of correction margin.` };
    }))) return;
    if (!(await step("weekend", "w-print", after(S.open + 60, "test open"), async () => {
      const p = await quote();
      const h = await tx(print.report(AMZN, 0, E(p.px.toFixed(2))));
      return { tx: h, data: { p1: p.px }, text: `The test session opens. A bonded reporter posts AMZN's latest real quote, ${usd(p.px)}, as the opening print (${((p.px / S.done["w-trade"].p0 - 1) * 100).toFixed(2)} % from the trade). Anyone can challenge it for 30 minutes.` };
    }))) return;
    await step("weekend", "w-settle", async () => (await now()) >= Date.parse(S.done["w-print"].at) / 1000 + 31 * MIN ? true : "30-minute challenge window", async () => {
      if (!(await print.reports(AMZN, 0)).final_) await tx(print.finalize(AMZN, 0));
      const id = S.done["w-trade"].trade;
      if (!(await swap.trades(id)).settled) await tx(swap.settle(id));
      const log = (await swap.queryFilter(swap.filters.Settled(id), await recent()))[0], ev = log.args, h = log.transactionHash;
      return { tx: h, text: `No challenge, the print is final. Settled: ${ev.payer === W.maker.address ? "the buyer" : "the seller"} pays ${usd(ev.correction)}, half the move, out of the locked margin; each side's unused margin goes back.` };
    });
  })();

  // Recall Relay
  await (async () => {
    if (!(await step("recall", "r-borrow", async () => (await cal.isOpen(await now())) ? "session open" : true, async () => {
      await setMark(pxE);
      await tx(rr.connect(W.lender).postOffer(E(1), 400));
      const h = await tx(rr.connect(W.short).borrow(Number(await rr.loanCount()), pxE * 155n / 100n));
      await tx(rr.connect(W.standby).postStandby(E(1), 500));
      return { tx: h, text: `A short seller borrows 1 testnet AMZN at 4 % a year with ${usd(pxE * 155n / 100n)} of collateral; a standby lender parks 1 AMZN at a 5 % minimum.` };
    }))) return;
    if (!(await step("recall", "r-recall", always, async () => {
      await setMark(pxE);
      const h = await tx(rr.connect(W.lender).recall(0));
      await tx(rr.connect(W.standby).bid(0, 0, 520));
      return { tx: h, data: { end: Number((await rr.loans(0)).auctionEnd) }, text: `The lender recalls before the open. A rate auction runs to the test session's close, capped at ${(Number(await rr.capRate(400)) / 100).toFixed(2)} %, and the standby lender bids 5.20 %.` };
    }))) return;
    await step("recall", "r-final", after(S.close + 30, "test close"), async () => {
      await setMark(pxE);
      const h = await tx(rr.finalizeAuction(0)), l = await rr.loans(0);
      return { tx: h, text: `The test session closes and the auction settles in one transaction: the old lender has its AMZN back, the loan sits with the standby lender at ${(Number(l.rateBps) / 100).toFixed(2)} %, and the short is still open.` };
    });
  })();

  // Freeze Lending
  await (async () => {
    if (!(await step("freeze", "f-freeze", async () => (await cal.isOpen(await now())) ? "session open" : true, async () => {
      await setMark(pxE);
      await tx(lend.connect(W.borrower).open()); await tx(lend.connect(W.borrower).deposit(0, E(1)));
      const debt = pxE * 70n / 100n; await tx(lend.connect(W.borrower).borrow(0, debt));
      const stress = pxE * 86n / 100n; await setMark(stress);
      await tx(lend.freeze(0)); await tx(vault.openHedge(0, E(1), stress));
      const hd = await vault.hedgeOf(0), h = await tx(lend.confirmFreeze(0, hd.entry));
      await setMark(pxE); // back to the real quote for the other desks
      return { tx: h, text: `A borrower posts 1 testnet AMZN and borrows ${usd(debt)} (70 %). Stress input before the open: a ${usd(stress)} mark (-14 %; AMZN did not fall). Health drops below 1, the loan freezes instead of being sold, and a hedge opens at ${usd(hd.entry)}.` };
    }))) return;
    await step("freeze", "f-auction", after(S.open + 15 * MIN + 30, "test open + 15 min"), async () => {
      const p = await quote(); await setMark(E(p.px.toFixed(2)));
      await tx(lend.startAuction(0));
      const ap = await lend.auctionPrice(0);
      await tx(lend.connect(W.buyer).buy(0, ap * 101n / 100n));
      await tx(vault.closeHedge(0));
      const pnl = (await vault.hedgeOf(0)).pnl, bb = await usdg.balanceOf(W.borrower);
      const h = await tx(lend.settleHedge(0, pnl)), ps = await lend.positions(0);
      return { tx: h, text: `At the open + 15 min the mark is AMZN's real quote, ${usd(p.px)}. A Dutch auction sells the collateral for ${usd(ps.proceeds)}, the hedge closes at ${usd(pnl)}, the lender recovers ${usd(ps.lenderTake)}, the borrower gets ${usd((await usdg.balanceOf(W.borrower)) - bb)} back, and bad debt is ${usd(await lend.badDebt())}.` };
    });
  })();

  save();
  console.log(`\n${S.steps.length} steps. Record: ${path.relative(process.cwd(), OUT)}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
