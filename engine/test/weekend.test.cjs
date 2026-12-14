const { expect } = require("chai");
const { E, HOUR, DAY, setTime, deploy, base, approveAll, ethers } = require("./helpers.cjs");

describe("WeekendSwap (idea 3)", () => {
  let f, swap, print, maker, taker, reporter, challenger;
  beforeEach(async () => {
    f = await base();
    [, maker, taker, reporter, challenger] = f.signers;
    print = await deploy("OpeningPrintOracle", f.usdg, f.cal, E(1000));
    swap = await deploy("WeekendSwap", f.usdg, f.mark, f.cal, print);
    await swap.setMenu(5000, 800);   // alpha 50 %, collar 8 %
    await swap.setMenu(10000, 800);  // alpha 100 %, collar 8 %
    await approveAll([f.usdg, f.stock], [maker, taker], swap);
    await approveAll([f.usdg], [reporter, challenger], print);
    await setTime(f.closes[0] + 2 * HOUR); // market closed (night after session 0)
    await f.mark.set(f.stock, E(100));
  });

  async function fillSell(qty = 10, alpha = 5000, spread = 30) {
    // maker buys from a panicking holder (taker sells)
    await swap.connect(maker).postQuote(f.stock, false, E(100), spread, alpha, f.closes[0] + DAY);
    await swap.connect(taker).fill(0, E(qty), E(99));
    return 0;
  }

  it("fills at once around P0 and locks alpha * collar * notional on both sides", async () => {
    const before = await f.stock.balanceOf(maker);
    await fillSell();
    expect(await f.stock.balanceOf(maker) - before).to.equal(E(10));
    const t = await swap.trades(0);
    expect(t.p0).to.equal(E(100));
    expect(t.px).to.equal(E("99.7"));                 // 30 bps under P0
    expect(t.margin).to.equal(E(40));                 // 1000 * 50 % * 8 %
    expect(t.session).to.equal(1n);
  });

  it("Monday open below P0: the seller pays the buyer alpha * move * notional", async () => {
    await fillSell();
    await setTime(f.opens[1] + 60);
    await print.connect(reporter).report(f.stock, 1, E(97));
    await setTime(f.opens[1] + 31 * 60 + 60);
    await print.finalize(f.stock, 1);
    const mb = await f.usdg.balanceOf(maker), tb = await f.usdg.balanceOf(taker);
    await swap.settle(0);
    // move -3 %, alpha 50 % -> 1.5 % of 1000 = 15 USDG from seller (taker) to buyer (maker)
    expect(await f.usdg.balanceOf(maker) - mb).to.equal(E(55)); // own margin 40 + 15
    expect(await f.usdg.balanceOf(taker) - tb).to.equal(E(25)); // 40 - 15
  });

  it("the collar caps the correction at the locked margin", async () => {
    await fillSell(10, 10000);
    await setTime(f.opens[1] + 60);
    await print.connect(reporter).report(f.stock, 1, E(70)); // -30 % gap
    await setTime(f.opens[1] + 32 * 60);
    await print.finalize(f.stock, 1);
    const tb = await f.usdg.balanceOf(taker);
    await swap.settle(0);
    expect(await f.usdg.balanceOf(taker) - tb).to.equal(0n);     // lost all 80 margin, never more
    expect(await f.usdg.balanceOf(swap)).to.equal(0n);
  });

  it("is zero-sum: escrow ends empty and total USDG is unchanged", async () => {
    await fillSell();
    const sum = async () => (await f.usdg.balanceOf(maker)) + (await f.usdg.balanceOf(taker)) + (await f.usdg.balanceOf(swap));
    const s0 = await sum();
    await setTime(f.opens[1] + 60);
    await print.connect(reporter).report(f.stock, 1, E(104));
    await setTime(f.opens[1] + 32 * 60);
    await print.finalize(f.stock, 1);
    await swap.settle(0);
    expect(await sum()).to.equal(s0);
    expect(await f.usdg.balanceOf(swap)).to.equal(0n);
  });

  it("refuses fills while NYSE is open, off-menu alpha and a moved price", async () => {
    await expect(swap.connect(maker).postQuote(f.stock, false, E(1), 30, 2500, f.closes[0] + DAY)).to.be.revertedWith("alpha not on menu");
    await swap.connect(maker).postQuote(f.stock, false, E(100), 30, 5000, f.closes[0] + DAY);
    await expect(swap.connect(taker).fill(0, E(1), E("99.8"))).to.be.revertedWith("price below limit");
    await setTime(f.opens[1] + 60);
    await f.mark.set(f.stock, E(100));
    await expect(swap.connect(taker).fill(0, E(1), E(99))).to.be.revertedWith("market open: use the spot venue");
  });

  it("a wrong opening print can be challenged; the settlement uses the corrected price", async () => {
    await fillSell();
    await setTime(f.opens[1] + 60);
    await print.connect(reporter).report(f.stock, 1, E(90));
    await print.connect(challenger).challenge(f.stock, 1, E(98));
    await expect(swap.settle(0)).to.be.revertedWith("opening print not final");
    const cb = await f.usdg.balanceOf(challenger);
    await print.resolve(f.stock, 1, false);
    expect(await f.usdg.balanceOf(challenger) - cb).to.equal(E(2000));
    const mb = await f.usdg.balanceOf(maker);
    await swap.settle(0);
    expect(await f.usdg.balanceOf(maker) - mb).to.equal(E(50)); // -2 % * 50 % * 1000 = 10, +40 margin
  });

  it("refunds both margins if no print is final 3 days after the open", async () => {
    await fillSell();
    await expect(swap.refund(0)).to.be.revertedWith("wait for print");
    await setTime(f.opens[1] + 3 * DAY + 60);
    const tb = await f.usdg.balanceOf(taker);
    await swap.refund(0);
    expect(await f.usdg.balanceOf(taker) - tb).to.equal(E(40));
  });
});
