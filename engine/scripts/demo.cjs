// End-to-end story for all four engines on an in-process Hardhat chain. Writes data/demo.json.
const fs = require("node:fs");
const path = require("node:path");
const { ethers, network } = require("hardhat");
const E = (n) => ethers.parseEther(String(n)), F = (x) => Number(ethers.formatEther(x));
const HOUR = 3600, DAY = 86400;
const setTime = async (t) => { await network.provider.send("evm_setNextBlockTimestamp", [Number(t)]); await network.provider.send("evm_mine"); };
const now = async () => (await ethers.provider.getBlock("latest")).timestamp;
const dep = async (n, ...a) => { const c = await (await ethers.getContractFactory(n)).deploy(...a); await c.waitForDeployment(); return c; };
const log = [];
const say = (engine, text) => { log.push({ engine, text }); console.log(`  ${text}`); };
const usd = (x) => "$" + F(x).toLocaleString("en-US", { maximumFractionDigits: 2 });

async function world() {
  await network.provider.send("hardhat_reset");
  const s = await ethers.getSigners();
  const usdg = await dep("MockToken", "USDG test", "USDG"), stock = await dep("MockToken", "sNVDA test", "sNVDA");
  const mark = await dep("MarkOracle"), cal = await dep("NyseCalendar");
  const t = await now(), d0 = Math.floor(t / DAY) * DAY + DAY, opens = [], closes = [];
  for (let i = 0; opens.length < 30; i++) {
    const d = d0 + i * DAY, wd = new Date(d * 1000).getUTCDay();
    if (wd === 0 || wd === 6) continue; // weekdays only
    opens.push(d + 14.5 * HOUR); closes.push(d + 21 * HOUR);
  }
  await cal.addSessions(opens, closes);
  // the first Friday session that leaves room for a week of history before it
  const fri = opens.findIndex((o, i) => i >= 5 && new Date(o * 1000).getUTCDay() === 5);
  const sat = closes[fri] + 10 * HOUR; // Saturday 2 a.m. New York
  for (const x of s.slice(0, 10)) { await usdg.mint(x, E(1e6)); await stock.mint(x, E(1000)); }
  const approve = async (spender, who) => { for (const x of who) { await usdg.connect(x).approve(spender, ethers.MaxUint256); await stock.connect(x).approve(spender, ethers.MaxUint256); } };
  return { s, usdg, stock, mark, cal, opens, closes, approve, fri, sat, mon: opens[fri + 1] };
}

async function weekend() {
  console.log("\n1. Weekend receipt");
  const w = await world(); const [arb, maker, holder, reporter] = w.s;
  const print = await dep("OpeningPrintOracle", w.usdg, w.cal, E(1000));
  const swap = await dep("WeekendSwap", w.usdg, w.mark, w.cal, print);
  await swap.setMenu(5000, 800);
  await w.approve(swap, [maker, holder]); await w.approve(print, [reporter]);
  await setTime(w.sat); await w.mark.set(w.stock, E(180));
  say("weekend", "Saturday: NYSE is closed. The NVDA perp mark is $180.");
  await swap.connect(maker).postQuote(w.stock, false, E(100), 30, 5000, w.sat + DAY);
  await swap.connect(holder).fill(0, E(50), E(179));
  const t = await swap.trades(0);
  say("weekend", `A holder sells 50 sNVDA now at ${usd(t.px)} (P0 ${usd(t.p0)} minus 0.30 %). Both sides lock ${usd(t.margin)} correction margin (alpha 50 %, collar 8 %).`);
  await setTime(w.mon + 60);
  await print.connect(reporter).report(w.stock, w.fri + 1, E(171));
  say("weekend", "Monday: the opening print is $171 (-5 %). A bonded reporter posts it; 30 minutes for anyone to challenge.");
  await setTime(w.mon + 32 * 60); await print.finalize(w.stock, w.fri + 1);
  const hb = await w.usdg.balanceOf(holder), mb = await w.usdg.balanceOf(maker);
  await swap.settle(0);
  const toMaker = (await w.usdg.balanceOf(maker)) - mb - t.margin;
  say("weekend", `Settled: the seller pays the buyer ${usd(toMaker)} (50 % of the 5 % gap). The holder gets ${usd((await w.usdg.balanceOf(holder)) - hb)} of margin back. The shares delivered on Saturday never move again.`);
}

async function recall() {
  console.log("\n2. Recall relay");
  const w = await world(); const [, lender, shortSeller, standby] = w.s;
  const rr = await dep("RecallRelay", w.stock, w.usdg, w.mark, w.cal);
  await w.approve(rr, [lender, shortSeller, standby]);
  await setTime(w.opens[0] + HOUR); await w.mark.set(w.stock, E(180));
  await rr.connect(lender).postOffer(E(20), 400);
  await rr.connect(shortSeller).borrow(0, E(5400));
  say("recall", "A short seller borrows 20 sNVDA at 4 % a year and posts $5,400 USDG (150 %).");
  await rr.connect(standby).postStandby(E(50), 500);
  await setTime(w.opens[8] + HOUR); await w.mark.set(w.stock, E(180));
  await rr.connect(lender).recall(0);
  say("recall", `The lender recalls. Instead of a forced buy-in, an auction runs to the next session close. Bids must be at most ${(Number(await rr.capRate(400)) / 100).toFixed(2)} %.`);
  await rr.connect(standby).bid(0, 0, 520);
  say("recall", "A standby lender bids 5.20 %.");
  await setTime(Number((await rr.loans(0)).auctionEnd) + 1); await w.mark.set(w.stock, E(180));
  const lb = await w.stock.balanceOf(lender);
  await rr.finalizeAuction(0);
  const L = await rr.loans(0);
  say("recall", `Done in one transaction: the old lender gets ${F((await w.stock.balanceOf(lender)) - lb)} sNVDA back, the loan moves to the standby lender at ${(Number(L.rateBps) / 100).toFixed(2)} %, and the short stays open.`);
}

async function freeze() {
  console.log("\n3. Frozen liquidation");
  const w = await world(); const [relayer, borrower, buyer] = w.s;
  const lend = await dep("FreezeLending", w.stock, w.usdg, w.mark, w.cal);
  const perp = await dep("MockPerp", w.usdg, w.mark, w.stock, E(10_000));
  const vault = await dep("FreezeVault", w.usdg, perp);
  await w.usdg.mint(lend, E(100_000)); await w.usdg.mint(vault, E(50_000)); await w.usdg.mint(perp, E(50_000));
  await w.approve(lend, [relayer, borrower, buyer]);
  await setTime(w.opens[0] + HOUR); await w.mark.set(w.stock, E(180));
  await lend.connect(borrower).open(); await lend.connect(borrower).deposit(0, E(100)); await lend.connect(borrower).borrow(0, E(12_600));
  say("freeze", "A borrower posts 100 sNVDA ($18,000) and borrows $12,600 USDG (70 %).");
  await setTime(w.sat); await w.mark.set(w.stock, E(155));
  await lend.freeze(0);
  await vault.openHedge(0, E(100), E(155));
  const h = await vault.hedgeOf(0); await lend.confirmFreeze(0, h.entry);
  say("freeze", `Saturday 2 a.m.: the perp mark falls to $155, health drops below 1. No dump: the position freezes and a short perp hedge opens on Elysium at ${usd(h.entry)}. Frozen value V = ${usd((await lend.positions(0)).frozenValue)}.`);
  await setTime(w.mon + 16 * 60); await w.mark.set(w.stock, E(146));
  await lend.startAuction(0);
  await setTime(w.mon + 50 * 60);
  await lend.connect(buyer).buy(0, E(146));
  const sold = await lend.positions(0);
  await w.mark.set(w.stock, E(146)); await vault.closeHedge(0);
  const pnl = (await vault.hedgeOf(0)).pnl;
  await w.usdg.connect(relayer).approve(lend, pnl);
  const bb = await w.usdg.balanceOf(borrower);
  await lend.settleHedge(0, pnl);
  const done = await lend.positions(0);
  say("freeze", `Monday it opens at $146. At open + 15 min a Dutch auction sells the collateral for ${usd(sold.proceeds)} (floor: mark - 1 %), and the hedge earns ${usd(pnl)}.`);
  say("freeze", `Lender recovers ${usd(done.lenderTake)} (debt + 5 % penalty). Borrower gets ${usd((await w.usdg.balanceOf(borrower)) - bb)} back. Bad debt: ${usd(await lend.badDebt())}.`);
}

async function lien() {
  console.log("\n4. Bridgeless lien");
  const w = await world(); const [relayer, user, liquidator] = w.s;
  const hype = await dep("MockToken", "HYPE perp key", "HYPEPERP");
  const rhInbox = await dep("ChallengeInbox", w.usdg, E(500), HOUR), elyInbox = await dep("ChallengeInbox", w.usdg, E(500), HOUR);
  await rhInbox.setRelayer(relayer, true); await elyInbox.setRelayer(relayer, true);
  const box = await dep("LienBox", w.stock, rhInbox), eng = await dep("MarginEngine", w.usdg, w.mark, elyInbox, w.stock, hype);
  await w.usdg.mint(eng, E(100_000));
  for (const x of [relayer, liquidator]) { await w.usdg.connect(x).approve(rhInbox, ethers.MaxUint256); await w.usdg.connect(x).approve(elyInbox, ethers.MaxUint256); await w.usdg.connect(x).approve(eng, ethers.MaxUint256); }
  await w.stock.connect(user).approve(box, ethers.MaxUint256);
  await w.mark.set(w.stock, E(180)); await w.mark.set(hype, E(40));
  await box.connect(user).lock(E(20));
  say("lien", "On Robinhood Chain a holder locks 20 sNVDA ($3,600) in LienBox. The shares never leave.");
  await elyInbox.post(eng, 1, 0, user, E(20), 0);
  await setTime((await now()) + HOUR + 1); await w.mark.set(w.stock, E(180)); await w.mark.set(hype, E(40));
  await eng.registerLock(0);
  say("lien", `A bonded relayer reports the lock to Elysium; after the 1-hour dispute window the engine grants ${usd(await eng.credit(user))} credit (25 % haircut).`);
  await eng.connect(user).openPosition(E(-300));
  say("lien", "The holder shorts 300 HYPE ($12,000) as a hedge, without selling a single share.");
  await w.mark.set(hype, E("47.2"));
  await eng.connect(liquidator).liquidate(user);
  const claim = (await eng.queryFilter(eng.filters.SeizeClaim()))[0].args;
  say("lien", `HYPE jumps 18 % and equity falls under maintenance. The position is closed; the liquidator covers the ${usd(claim.deficit)} deficit and receives a seize claim for ${F(claim.shares).toFixed(2)} sNVDA.`);
  await rhInbox.post(box, 3, 0, liquidator, claim.shares, 0);
  await setTime((await now()) + HOUR + 1);
  const ub = await w.stock.balanceOf(user);
  await box.execute(0);
  say("lien", `After the dispute window LienBox hands ${F(claim.shares).toFixed(2)} sNVDA to the liquidator and returns ${F((await w.stock.balanceOf(user)) - ub).toFixed(2)} to the holder.`);
}

(async () => {
  console.log("Noctave engines: local demo (mock tokens, single local chain, synthetic NYSE calendar)");
  await weekend(); await recall(); await freeze(); await lien();
  const out = path.join(__dirname, "..", "data", "demo.json");
  fs.writeFileSync(out, JSON.stringify({ generated: new Date().toISOString(), note: "Local Hardhat run with mock tokens and a synthetic calendar.", steps: log }, null, 2));
  console.log(`\nWrote ${path.relative(process.cwd(), out)}\n`);
})();
