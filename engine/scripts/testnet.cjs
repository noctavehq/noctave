// Live run of all four desks on Robinhood Chain testnet (46630), on the real NYSE calendar.
// Resumable: run it again and it does every step that is due, skips what is done, and says what is next.
//   npx hardhat run scripts/testnet.cjs --network rhtest
// State and the public record: data/testnet.json
//
// What is real here: the chain, every transaction, the official Robinhood Chain testnet TSLA token,
// the NYSE session times, and the TSLA prices (Friday close and today's opening print, from Yahoo Finance).
// What is not: USDG is a test token (there is no USDG on testnet), the Elysium side of Lien Margin runs on
// the same testnet, the perp is a mock, and two marks are stress inputs, labelled as such where they are used.
const fs = require("node:fs");
const path = require("node:path");
const { ethers, network } = require("hardhat");

const OUT = path.join(__dirname, "..", "data", "testnet.json");
const EXPLORER = "https://explorer.testnet.chain.robinhood.com";
const TSLA = "0xC9f9c86933092BbbfFF3CCb4b105A4A94bf3Bd4E"; // official RH testnet stock token (faucet)
const E = (n) => ethers.parseEther(String(n)), F = (x) => Number(ethers.formatEther(x));
const usd = (x) => "$" + (typeof x === "bigint" ? F(x) : x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const HOUR = 3600;

// Real NYSE regular sessions, 9:30 to 16:00 ET (UTC-5 in winter). Holidays absent; Dec 24 closes at 13:00 ET.
function nyseSessions() {
  const hol = new Set(["2026-12-25", "2027-01-01", "2027-01-18"]), early = { "2026-12-24": 18 };
  const opens = [], closes = [];
  for (let d = Date.UTC(2026, 11, 7); d <= Date.UTC(2027, 0, 29); d += 86400e3) {
    const day = new Date(d), iso = day.toISOString().slice(0, 10), wd = day.getUTCDay();
    if (wd === 0 || wd === 6 || hol.has(iso)) continue;
    opens.push(d / 1000 + 14.5 * HOUR); closes.push(d / 1000 + (early[iso] || 21) * HOUR);
  }
  return { opens, closes };
}

async function yahoo(range, interval) {
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/TSLA?interval=${interval}&range=${range}`, { headers: { "user-agent": "Mozilla/5.0" } });
  return (await r.json()).chart.result[0];
}

const S = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { steps: [], done: {}, addr: {} };
const save = () => fs.writeFileSync(OUT, JSON.stringify({ ...S, updated: new Date().toISOString() }, null, 2));
let W, C = {}; // wallets, contracts

async function tx(p) { const t = await p; const r = await t.wait(); return r.hash; }
const recent = async () => Math.max(0, (await ethers.provider.getBlockNumber()) - 3_000_000); // RPC caps log queries at 10M blocks
const now = async () => (await ethers.provider.getBlock("latest")).timestamp;

/** Run a step once. due() returns true or a reason string. fn returns { text, tx?, data? }. */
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
const after = (t, label) => async () => (await now()) >= t ? true : `at ${new Date(t * 1000).toISOString().slice(11, 16)} UTC, ${label}`;

async function deploy(name, key, ...args) {
  if (S.addr[key]) { C[key] = await ethers.getContractAt(name, S.addr[key]); return C[key]; }
  const c = await (await ethers.getContractFactory(name, W.owner)).deploy(...args);
  await c.waitForDeployment();
  S.addr[key] = await c.getAddress(); save();
  console.log(`  deployed ${key} (${name}) ${S.addr[key]}`);
  C[key] = c; return c;
}

async function main() {
  if (network.name !== "rhtest") throw new Error("run with --network rhtest");
  const s = await ethers.getSigners();
  W = { owner: s[0], holder: s[1], maker: s[2], lender: s[3], short: s[4], standby: s[5], borrower: s[6], buyer: s[7], lienUser: s[8], liquidator: s[9] };
  S.wallets = Object.fromEntries(Object.entries(W).map(([k, v]) => [k, v.address]));
  S.chain = { name: "Robinhood Chain testnet", chainId: 46630, explorer: EXPLORER };
  console.log(`Noctave testnet run as ${W.owner.address}, block time ${new Date((await now()) * 1000).toISOString()}`);

  const tsla = await ethers.getContractAt("MockToken", TSLA); // only the IERC20 part is used
  S.addr.TSLA = TSLA;

  // ---- deploy
  const usdg = await deploy("MockToken", "USDG", "USDG test", "USDG");
  const mark = await deploy("MarkOracle", "MarkOracle");
  const stressMark = await deploy("MarkOracle", "FreezeMarkOracle");
  const cal = await deploy("NyseCalendar", "NyseCalendar");
  const print = await deploy("OpeningPrintOracle", "OpeningPrintOracle", S.addr.USDG, S.addr.NyseCalendar, E(100));
  const swap = await deploy("WeekendSwap", "WeekendSwap", S.addr.USDG, S.addr.MarkOracle, S.addr.NyseCalendar, S.addr.OpeningPrintOracle);
  const rr = await deploy("RecallRelay", "RecallRelay", TSLA, S.addr.USDG, S.addr.MarkOracle, S.addr.NyseCalendar);
  const lend = await deploy("FreezeLending", "FreezeLending", TSLA, S.addr.USDG, S.addr.FreezeMarkOracle, S.addr.NyseCalendar);
  const perp = await deploy("MockPerp", "MockPerp", S.addr.USDG, S.addr.FreezeMarkOracle, TSLA, E(10));
  const vault = await deploy("FreezeVault", "FreezeVault", S.addr.USDG, S.addr.MockPerp);
  const rhInbox = await deploy("ChallengeInbox", "RobinhoodInbox", S.addr.USDG, E(50), HOUR);
  const elyInbox = await deploy("ChallengeInbox", "ElysiumInbox", S.addr.USDG, E(50), HOUR);
  const box = await deploy("LienBox", "LienBox", TSLA, S.addr.RobinhoodInbox);
  const hype = await deploy("MockToken", "HYPEPERP", "HYPE perp key", "HYPEPERP");
  const eng = await deploy("MarginEngine", "MarginEngine", S.addr.USDG, S.addr.MarkOracle, S.addr.ElysiumInbox, TSLA, S.addr.HYPEPERP);

  // ---- setup
  const { opens, closes } = nyseSessions();
  if (S.session === undefined) S.session = opens.findIndex((o) => o > (Date.now() / 1000) - 7 * HOUR); // the session this run settles on
  const today = S.session;
  await step("setup", "calendar", always, async () => ({ tx: await tx(cal.addSessions(opens, closes)), text: `NYSE calendar loaded: ${opens.length} real sessions, Dec 7 2026 to Jan 29 2027, holidays left out.` }));
  await step("setup", "fund", always, async () => {
    for (const w of Object.values(W).slice(1)) await tx(W.owner.sendTransaction({ to: w.address, value: E("0.0004") }));
    for (const w of Object.values(W)) await tx(usdg.mint(w.address, E(20_000)));
    for (const k of ["holder", "lender", "standby", "borrower", "lienUser"]) await tx(tsla.connect(W.owner).transfer(W[k].address, E(1)));
    await tx(usdg.mint(S.addr.FreezeLending, E(10_000))); await tx(usdg.mint(S.addr.FreezeVault, E(5_000))); await tx(usdg.mint(S.addr.MockPerp, E(5_000))); await tx(usdg.mint(S.addr.MarginEngine, E(5_000)));
    await tx(swap.setMenu(5000, 800));
    for (const c of [lend, vault]) await tx(c.setRelayer(W.owner.address, true));
    for (const c of [rhInbox, elyInbox]) await tx(c.setRelayer(W.owner.address, true));
    const MAX = ethers.MaxUint256;
    const ap = async (w, token, spender) => tx(token.connect(w).approve(spender, MAX));
    await ap(W.owner, usdg, S.addr.OpeningPrintOracle); await ap(W.owner, usdg, S.addr.RobinhoodInbox); await ap(W.owner, usdg, S.addr.ElysiumInbox); await ap(W.owner, usdg, S.addr.FreezeLending);
    for (const w of [W.holder, W.maker]) { await ap(w, usdg, S.addr.WeekendSwap); await ap(w, tsla, S.addr.WeekendSwap); }
    for (const w of [W.lender, W.short, W.standby]) { await ap(w, usdg, S.addr.RecallRelay); await ap(w, tsla, S.addr.RecallRelay); }
    for (const w of [W.borrower, W.buyer]) { await ap(w, usdg, S.addr.FreezeLending); await ap(w, tsla, S.addr.FreezeLending); }
    await ap(W.lienUser, tsla, S.addr.LienBox); await ap(W.liquidator, usdg, S.addr.MarginEngine);
    return { text: "Ten wallets funded with testnet gas and test USDG; five of them hold 1 official testnet TSLA each." };
  });

  const fri = (await yahoo("5d", "1d")).meta.regularMarketPrice; // last regular close
  const friE = E(fri.toFixed(2));
  const refresh = async () => { await tx(mark.set(TSLA, friE)); };
  const [open0, close0] = [opens[today], closes[today]];
  console.log(`  session ${today}: opens ${new Date(open0 * 1000).toISOString()}, closes ${new Date(close0 * 1000).toISOString()}`);

  // ---- Weekend Swap: trade while closed, settle on the real opening print
  await (async () => {
    if (!(await step("weekend", "w-trade", async () => (await cal.isOpen(await now())) ? "market is open" : true, async () => {
      await refresh();
      await tx(swap.connect(W.maker).postQuote(TSLA, false, E(1), 30, 5000, (await now()) + 3 * 86400));
      const id = Number(await swap.quoteCount()) - 1;
      const h = await tx(swap.connect(W.holder).fill(id, E(1), friE * 9960n / 10000n));
      const t = await swap.trades(Number(await swap.tradeCount()) - 1);
      return { tx: h, data: { trade: Number(await swap.tradeCount()) - 1 }, text: `NYSE is closed. A holder sells 1 testnet TSLA at ${usd(t.px)}: the mark (${usd(t.p0)}, Friday's close) minus 0.30 %. Each side locks ${usd(t.margin)} of correction margin (alpha 50 %, collar 8 %).` };
    }))) return;
    if (!(await step("weekend", "w-print", after(open0 + 120, "after the opening bell"), async () => {
      const r = await yahoo("1d", "1m");
      const i = r.timestamp.findIndex((t) => t >= open0);
      const o = r.indicators.quote[0].open[i];
      if (i < 0 || !o) throw new Error("no opening print from Yahoo yet");
      const p0w = F((await swap.trades(S.done["w-trade"].trade)).p0);
      const h = await tx(print.report(TSLA, today, E(o.toFixed(2))));
      return { tx: h, data: { p1: o }, text: `The bell rings. A bonded reporter posts TSLA's real opening print, ${usd(o)} (${(o / p0w - 1) * 100 >= 0 ? "+" : ""}${((o / p0w - 1) * 100).toFixed(2)} % from Friday's ${usd(p0w)} close). Anyone can challenge it for 30 minutes.` };
    }))) return;
    await step("weekend", "w-settle", async () => { const d = S.done["w-print"]; return (await now()) >= Date.parse(d.at) / 1000 + 31 * 60 ? true : "30-minute challenge window"; }, async () => {
      if (!(await print.reports(TSLA, today)).final_) await tx(print.finalize(TSLA, today));
      const id = S.done["w-trade"].trade;
      if (!(await swap.trades(id)).settled) await tx(swap.settle(id));
      const log = (await swap.queryFilter(swap.filters.Settled(id), await recent()))[0], ev = log.args, h = log.transactionHash;
      return { tx: h, text: `No challenge, so the print is final. Settled: ${ev.payer === W.maker.address ? "the buyer" : "the seller"} pays ${usd(ev.correction)} (50 % of the gap, inside the 8 % collar) out of the locked margin. The TSLA delivered overnight never moves again.` };
    });
  })();

  // ---- Recall Relay: borrow, recall while closed, auction to today's close
  await (async () => {
    if (!(await step("recall", "r-borrow", always, async () => {
      await refresh();
      await tx(rr.connect(W.lender).postOffer(E(1), 400));
      const h = await tx(rr.connect(W.short).borrow(Number(await rr.loanCount()), friE * 155n / 100n));
      return { tx: h, text: `A short seller borrows 1 testnet TSLA at 4 % a year and posts ${usd(friE * 155n / 100n)} of collateral (155 %).` };
    }))) return;
    if (!(await step("recall", "r-recall", always, async () => {
      await tx(rr.connect(W.standby).postStandby(E(1), 500));
      await refresh();
      const h = await tx(rr.connect(W.lender).recall(0));
      const l = await rr.loans(0);
      return { tx: h, data: { auctionEnd: Number(l.auctionEnd) }, text: `The lender recalls. No forced buy-in: a rate auction runs until today's 4 p.m. close, bids capped at ${(Number(await rr.capRate(400)) / 100).toFixed(2)} %.` };
    }))) return;
    if (!(await step("recall", "r-bid", always, async () => ({ tx: await tx(rr.connect(W.standby).bid(0, 0, 520)), text: "A standby lender bids 5.20 %." })))) return;
    await step("recall", "r-final", after(S.done["r-recall"].auctionEnd + 5, "auction ends at the close"), async () => {
      await refresh();
      const h = await tx(rr.finalizeAuction(0));
      const l = await rr.loans(0);
      return { tx: h, text: `The closing bell ends the auction. In one transaction the old lender gets its TSLA back, the loan moves to the standby lender at ${(Number(l.rateBps) / 100).toFixed(2)} %, and the short stays open.` };
    });
  })();

  // ---- Freeze Lending: a stress mark while closed, a Dutch auction after the real open
  await (async () => {
    if (!(await step("freeze", "f-borrow", always, async () => {
      await tx(stressMark.set(TSLA, friE));
      await tx(lend.connect(W.borrower).open());
      await tx(lend.connect(W.borrower).deposit(0, E(1)));
      const debt = friE * 70n / 100n;
      const h = await tx(lend.connect(W.borrower).borrow(0, debt));
      return { tx: h, data: { debt: F(debt) }, text: `A borrower posts 1 testnet TSLA (${usd(friE)}) and borrows ${usd(debt)} test USDG, 70 % loan to value.` };
    }))) return;
    if (!(await step("freeze", "f-freeze", async () => (await cal.isOpen(await now())) ? "market is open" : true, async () => {
      const stress = friE * 86n / 100n;
      await tx(stressMark.set(TSLA, stress));
      await tx(lend.freeze(0));
      await tx(vault.openHedge(0, E(1), stress));
      const hd = await vault.hedgeOf(0);
      const h = await tx(lend.confirmFreeze(0, hd.entry));
      return { tx: h, data: { stress: F(stress) }, text: `Stress test while NYSE is closed: the keeper posts a ${usd(stress)} mark (-14 %; TSLA did not really fall). Health drops below 1. Nothing is dumped: the loan freezes and a short hedge opens at ${usd(hd.entry)}.` };
    }))) return;
    if (!(await step("freeze", "f-auction", after(open0 + 15 * 60 + 30, "opening bell + 15 min"), async () => {
      const r = await yahoo("1d", "1m"); const px = r.meta.regularMarketPrice;
      await tx(stressMark.set(TSLA, E(px.toFixed(2))));
      const h = await tx(lend.startAuction(0));
      return { tx: h, data: { mark: px }, text: `Fifteen minutes after the real open, the mark is TSLA's live price, ${usd(px)}. The Dutch auction starts 2 % above it and decays toward a floor of mark - 1 %.` };
    }))) return;
    await step("freeze", "f-buy", always, async () => {
      const px = await lend.auctionPrice(0);
      await tx(lend.connect(W.buyer).buy(0, px * 101n / 100n));
      await tx(stressMark.set(TSLA, E(S.done["f-auction"].mark.toFixed(2))));
      await tx(vault.closeHedge(0));
      const pnl = (await vault.hedgeOf(0)).pnl;
      const bb = await usdg.balanceOf(W.borrower);
      const h = await tx(lend.settleHedge(0, pnl));
      const p = await lend.positions(0);
      return { tx: h, text: `A buyer takes the collateral for ${usd(p.proceeds)}. The hedge closes at ${usd(pnl)} because the stress never came. The lender recovers ${usd(p.lenderTake)} (debt plus the 5 % penalty), the borrower gets ${usd((await usdg.balanceOf(W.borrower)) - bb)} back instead of a 2 a.m. fire sale, and bad debt is ${usd(await lend.badDebt())}.` };
    });
  })();

  // ---- Lien Margin: shares stay on Robinhood Chain, credit on the other side, two one-hour windows
  await (async () => {
    const marks = async (hp) => { await tx(mark.set(TSLA, friE)); await tx(mark.set(S.addr.HYPEPERP, E(hp))); };
    if (!(await step("lien", "l-lock", always, async () => {
      await tx(box.connect(W.lienUser).lock(E(1)));
      const h = await tx(elyInbox.post(S.addr.MarginEngine, 1, 0, W.lienUser.address, E(1), 0));
      return { tx: h, data: { posted: await now() }, text: "A holder locks 1 testnet TSLA in LienBox; the shares never leave. A bonded relayer reports the lock to the margin engine, which waits out a 1-hour dispute window." };
    }))) return;
    if (!(await step("lien", "l-credit", after(S.done["l-lock"].posted + HOUR + 30, "1-hour dispute window"), async () => {
      await marks(40);
      await tx(eng.registerLock(0));
      const cr = await eng.credit(W.lienUser.address);
      const h = await tx(eng.connect(W.lienUser).openPosition(E(-30)));
      return { tx: h, text: `No dispute, so the engine grants ${usd(cr)} of credit (25 % haircut) and the holder shorts 30 HYPE ($1,200) as a hedge without selling a share.` };
    }))) return;
    if (!(await step("lien", "l-liquidate", always, async () => {
      await marks("47.2");
      let log = (await eng.queryFilter(eng.filters.SeizeClaim(), await recent()))[0];
      if (!log) { await tx(eng.connect(W.liquidator).liquidate(W.lienUser.address)); log = (await eng.queryFilter(eng.filters.SeizeClaim(), await recent()))[0]; }
      const c = log.args, h = log.transactionHash;
      if (!(await rhInbox.get(0).then(() => true, () => false))) await tx(rhInbox.post(S.addr.LienBox, 3, 0, W.liquidator.address, c.shares, 0));
      return { tx: h, data: { posted: await now(), shares: F(c.shares) }, text: `Stress input: HYPE marked 18 % higher. Equity falls under maintenance, the liquidator covers the ${usd(c.deficit)} deficit and gets a claim on ${F(c.shares).toFixed(4)} TSLA, relayed back with another 1-hour window.` };
    }))) return;
    await step("lien", "l-execute", after(S.done["l-liquidate"].posted + HOUR + 30, "1-hour dispute window"), async () => {
      const ub = await tsla.balanceOf(W.lienUser.address);
      const h = await tx(box.execute(0));
      return { tx: h, text: `LienBox hands ${S.done["l-liquidate"].shares.toFixed(4)} TSLA to the liquidator and returns ${F((await tsla.balanceOf(W.lienUser.address)) - ub).toFixed(4)} to the holder. Shares bridged: 0.` };
    });
  })();

  save();
  console.log(`\n${S.steps.length} steps on chain. Record: ${path.relative(process.cwd(), OUT)}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
