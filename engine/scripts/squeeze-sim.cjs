// Squeeze simulation for Recall Relay (idea 1): five lenders recall at the same moment.
// For different amounts of standby supply, count how many shorts survive (loan moved to a new
// lender) versus how many go to a forced buy-in, and how far the borrow rate rose.
// In classic securities lending every recall is a forced buy-in, so 0 of 5 would survive.
const { ethers, network } = require("hardhat");
const E = (n) => ethers.parseEther(String(n));
const HOUR = 3600, DAY = 86400;
const setTime = async (t) => { await network.provider.send("evm_setNextBlockTimestamp", [Number(t)]); await network.provider.send("evm_mine"); };
const dep = async (n, ...a) => { const c = await (await ethers.getContractFactory(n)).deploy(...a); await c.waitForDeployment(); return c; };

async function run(standbyCount, standbyMinRates) {
  await network.provider.send("hardhat_reset");
  const s = await ethers.getSigners();
  const usdg = await dep("MockToken", "USDG", "USDG"), stock = await dep("MockToken", "sTSLA", "sTSLA");
  const mark = await dep("MarkOracle"), cal = await dep("NyseCalendar");
  const t0 = (await ethers.provider.getBlock("latest")).timestamp;
  const d0 = Math.floor(t0 / DAY) * DAY + DAY, opens = [], closes = [];
  for (let i = 0; i < 30; i++) { opens.push(d0 + i * DAY + 14.5 * HOUR); closes.push(d0 + i * DAY + 21 * HOUR); }
  await cal.addSessions(opens, closes);
  const rr = await dep("RecallRelay", stock, usdg, mark, cal);
  for (const x of s.slice(0, 16)) { await usdg.mint(x, E(1e6)); await stock.mint(x, E(1000)); await usdg.connect(x).approve(rr, ethers.MaxUint256); await stock.connect(x).approve(rr, ethers.MaxUint256); }
  await setTime(opens[0] + HOUR); await mark.set(stock, E(250));
  const lenders = s.slice(1, 6), borrowers = s.slice(6, 11), standbys = s.slice(11, 11 + standbyCount);
  for (let i = 0; i < 5; i++) { await rr.connect(lenders[i]).postOffer(E(20), 400); await rr.connect(borrowers[i]).borrow(i, E(7500)); }
  for (let i = 0; i < standbyCount; i++) await rr.connect(standbys[i]).postStandby(E(20), standbyMinRates[i]);
  await setTime(opens[8] + HOUR); await mark.set(stock, E(250));
  for (let i = 0; i < 5; i++) await rr.connect(lenders[i]).recall(i); // squeeze attempt: everyone recalls at once
  // each standby bids its minimum on the first loan without a bid
  const cap = Number(await rr.capRate(400));
  for (let i = 0; i < standbyCount; i++) {
    for (let l = 0; l < 5; l++) {
      const L = await rr.loans(l);
      if (!L.hasBid && standbyMinRates[i] <= cap) { await rr.connect(standbys[i]).bid(l, i, standbyMinRates[i]); break; }
    }
  }
  const end = Number((await rr.loans(0)).auctionEnd);
  await setTime(end + 1); await mark.set(stock, E(250));
  let survived = 0, buyIn = 0, maxRate = 400;
  for (let l = 0; l < 5; l++) {
    await rr.finalizeAuction(l);
    const L = await rr.loans(l);
    if (L.state === 1n) { survived++; maxRate = Math.max(maxRate, Number(L.rateBps)); } else buyIn++;
  }
  return { standbyCount, survived, buyIn, maxRate, cap };
}

(async () => {
  console.log("\nFive lenders recall at once. Original rate 4.00 % p.a.; cap = max(1.5x, +3 %) = 7.00 %.\n");
  console.log("standby lenders  min rates (p.a.)                     shorts kept  forced buy-in  highest new rate");
  const cases = [
    [0, []],
    [2, [450, 600]],
    [5, [450, 500, 600, 650, 690]],
    [5, [450, 500, 600, 900, 1200]], // two standbys want more than the cap: they cannot squeeze
  ];
  for (const [n, rates] of cases) {
    const r = await run(n, rates);
    console.log(`${String(n).padEnd(17)}${(rates.map((x) => (x / 100).toFixed(2) + "%").join(", ") || "-").padEnd(37)}${`${r.survived} of 5`.padEnd(13)}${String(r.buyIn).padEnd(15)}${r.survived ? (r.maxRate / 100).toFixed(2) + " %" : "-"}`);
  }
  console.log("\nClassic securities lending: every recall is a forced buy-in, so 0 of 5 shorts survive in every row.\n");
})();
