const { expect } = require("chai");
const { E, HOUR, now, setTime, deploy, base, approveAll, ethers } = require("./helpers.cjs");

describe("Bridgeless lien (idea 4)", () => {
  let f, usdc, hype, rhInbox, elyInbox, box, eng, relayer, user, liquidator, watcher;
  const WINDOW = HOUR;
  beforeEach(async () => {
    f = await base();
    [relayer, user, liquidator, watcher] = f.signers;
    usdc = f.usdg;                                        // stands in for USDC on Elysium
    hype = await deploy("MockToken", "HYPE perp key", "HYPEPERP"); // used only as an oracle key
    rhInbox = await deploy("ChallengeInbox", usdc, E(500), WINDOW);   // on Robinhood Chain, from Elysium
    elyInbox = await deploy("ChallengeInbox", usdc, E(500), WINDOW);  // on Elysium, from Robinhood Chain
    await rhInbox.setRelayer(relayer, true); await elyInbox.setRelayer(relayer, true);
    box = await deploy("LienBox", f.stock, rhInbox);
    eng = await deploy("MarginEngine", usdc, f.mark, elyInbox, f.stock, hype);
    await usdc.mint(eng, E(100_000));                     // engine liquidity (counterparty for perp P&L)
    await approveAll([usdc], [relayer, watcher, liquidator, user], rhInbox);
    await approveAll([usdc], [relayer, watcher, liquidator, user], elyInbox);
    await approveAll([usdc], [liquidator, user], eng);
    await f.stock.connect(user).approve(box, ethers.MaxUint256);
    await f.mark.set(f.stock, E(200));                    // sAAPL
    await f.mark.set(hype, E(40));                        // HYPE
  });

  async function lockAndCredit(qty = 10) {
    await box.connect(user).lock(E(qty));
    await elyInbox.post(eng, 1, 0, user, E(qty), 0);     // relayer reports LOCKED(lien 0)
    await setTime((await now()) + WINDOW + 1);
    await f.mark.set(f.stock, E(200)); await f.mark.set(hype, E(40));
    await eng.registerLock(0);
  }

  it("no credit until the LOCKED message is final; then credit = qty * mark * 75 %", async () => {
    await box.connect(user).lock(E(10));
    await elyInbox.post(eng, 1, 0, user, E(10), 0);
    await expect(eng.registerLock(0)).to.be.revertedWith("window open");
    await setTime((await now()) + WINDOW + 1);
    await f.mark.set(f.stock, E(200));
    await eng.registerLock(0);
    expect(await eng.credit(user)).to.equal(E(1500));
  });

  it("shares never leave LienBox without a final message", async () => {
    await box.connect(user).lock(E(10));
    await rhInbox.post(box, 2, 0, user, 0, 0);
    await expect(box.execute(0)).to.be.revertedWith("window open");
    await expect(rhInbox.connect(user).consume(0)).to.be.revertedWith("target");
    expect(await f.stock.balanceOf(box)).to.equal(E(10));
  });

  it("a false message is challenged and rejected; the challenger takes both bonds", async () => {
    await box.connect(user).lock(E(10));
    await rhInbox.post(box, 3, 0, relayer, E(10), 0);    // relayer lies: SEIZE to itself
    await rhInbox.connect(watcher).challenge(0);
    const wb = await usdc.balanceOf(watcher);
    await rhInbox.resolve(0, false);
    expect(await usdc.balanceOf(watcher) - wb).to.equal(E(1000));
    await setTime((await now()) + WINDOW + 1);
    await expect(box.execute(0)).to.be.revertedWith("used or rejected");
    expect(await f.stock.balanceOf(box)).to.equal(E(10));
  });

  it("losing short: position closed, liquidator covers the deficit and seizes shares on Robinhood Chain", async () => {
    await lockAndCredit(10);                               // credit 1500
    await eng.connect(user).openPosition(E(-150));         // short 150 HYPE = 6000 notional, IM 1200
    await f.mark.set(hype, E(52));                         // HYPE +30 %: upnl -1800, equity -300
    expect(await eng.isLiquidatable(user)).to.equal(true);
    await expect(eng.connect(liquidator).liquidate(user))
      .to.emit(eng, "SeizeClaim").withArgs(0, liquidator.address, E(1800) * 10500n / 10000n * 10n ** 18n / E(200), E(1800));
    // relayer carries the seize claim to Robinhood Chain
    const shares = E(1800) * 10500n / 10000n * 10n ** 18n / E(200); // 9.45 sAAPL
    await rhInbox.post(box, 3, 0, liquidator, shares, 0);
    await setTime((await now()) + WINDOW + 1);
    const ub = await f.stock.balanceOf(user);
    await box.execute(0);
    expect(await f.stock.balanceOf(liquidator)).to.equal(E(10_000) + shares);
    expect(await f.stock.balanceOf(user) - ub).to.equal(E(10) - shares);
  });

  it("flat and debt-free: release brings every share home", async () => {
    await lockAndCredit(10);
    await eng.connect(user).openPosition(E(-50));
    await f.mark.set(hype, E(38));
    await eng.connect(user).closePosition();               // +100 profit
    await expect(eng.connect(user).requestRelease()).to.emit(eng, "ReleaseRequested").withArgs(0, user.address);
    await eng.connect(user).withdrawCash(E(100));
    await rhInbox.post(box, 2, 0, user, 0, 0);
    await setTime((await now()) + WINDOW + 1);
    const ub = await f.stock.balanceOf(user);
    await box.execute(0);
    expect(await f.stock.balanceOf(user) - ub).to.equal(E(10));
  });

  it("initial margin blocks positions larger than credit allows", async () => {
    await lockAndCredit(10);                               // credit 1500 -> max notional 7500
    await expect(eng.connect(user).openPosition(E(-200))).to.be.revertedWith("initial margin"); // 8000
  });
});
