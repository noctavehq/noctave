const { expect } = require("chai");
const { E, HOUR, DAY, setTime, deploy, base, approveAll } = require("./helpers.cjs");

describe("Frozen liquidation (idea 2)", () => {
  let f, lend, perp, vault, borrower, liquidator, relayer, buyer;
  beforeEach(async () => {
    f = await base();
    [relayer, borrower, liquidator, buyer] = f.signers;
    lend = await deploy("FreezeLending", f.stock, f.usdg, f.mark, f.cal);
    perp = await deploy("MockPerp", f.usdg, f.mark, f.stock, E(1_000));
    vault = await deploy("FreezeVault", f.usdg, perp);
    await f.usdg.mint(lend, E(100_000));                 // lender liquidity
    await f.usdg.mint(vault, E(50_000));                 // insurance fund on Elysium
    await f.usdg.mint(perp, E(50_000));                  // venue liquidity
    await approveAll([f.usdg, f.stock], f.signers.slice(0, 4), lend);
    await setTime(f.opens[0] + HOUR);
    await f.mark.set(f.stock, E(100));
    await lend.connect(borrower).open();
    await lend.connect(borrower).deposit(0, E(100));     // 10 000 USDG of sNVDA
    await lend.connect(borrower).borrow(0, E(7000));     // LTV 70 %
  });

  it("market open: an unhealthy position is liquidated normally", async () => {
    await f.mark.set(f.stock, E(85));                    // HF = 8500*0.8/7000 < 1
    await expect(lend.freeze(0)).to.be.revertedWith("market open: liquidate");
    await lend.connect(liquidator).liquidate(0);
    expect((await lend.positions(0)).debt).to.equal(0n);
  });

  it("weekend crash: frozen, hedged, sold at the next open; lender recovers about V", async () => {
    await setTime(f.closes[0] + 3 * HOUR);
    await f.mark.set(f.stock, E(85));                    // Saturday 2 a.m. perp mark
    await expect(lend.connect(liquidator).liquidate(0)).to.be.revertedWith("market closed: freeze instead");
    await lend.freeze(0);
    await expect(lend.connect(borrower).borrow(0, 1)).to.be.revertedWith("pos");
    // relayer: Robinhood event -> Elysium hedge -> fill back to Robinhood
    await vault.openHedge(0, E(100), E(85));
    const h = await vault.hedgeOf(0);
    expect(h.entry).to.equal(E(85));
    await lend.confirmFreeze(0, h.entry);
    const p = await lend.positions(0);
    expect(p.frozenValue).to.equal(E(8500));
    expect(p.debt).to.equal(E("7008.5"));                // + 0.1 % freeze fee on V

    // Monday: the stock gaps down further to 78
    await setTime(f.opens[1] + 5 * 60);
    await f.mark.set(f.stock, E(78));
    await expect(lend.startAuction(0)).to.be.revertedWith("wait for open + 15 min");
    await setTime(f.opens[1] + 16 * 60);
    await f.mark.set(f.stock, E(78));
    await lend.startAuction(0);
    const a = await lend.positions(0);
    expect(a.floor).to.equal(E("77.22"));                // mark - 1 %
    await expect(lend.connect(buyer).buy(0, E(77))).to.be.revertedWith("price");
    await setTime(f.opens[1] + 16 * 60 + 31 * 60);
    await lend.connect(buyer).buy(0, E(78));              // at the floor
    // relayer closes the hedge on Elysium and brings the gain over
    await f.mark.set(f.stock, E(78));
    await vault.closeHedge(0);
    const pnl = (await vault.hedgeOf(0)).pnl;
    expect(pnl).to.equal(E(700));                        // (85 - 78) * 100
    await f.usdg.connect(relayer).approve(lend, pnl);
    const bb = await f.usdg.balanceOf(borrower);
    await lend.settleHedge(0, pnl);
    const done = await lend.positions(0);
    // proceeds 7722 + hedge 700 = 8422 ~ V (8500) minus the 1 % floor
    expect(done.lenderTake).to.equal(E("7008.5") * 10500n / 10000n);
    expect(await f.usdg.balanceOf(borrower) - bb).to.equal(E(8422) - done.lenderTake);
    expect(await lend.badDebt()).to.equal(0n);
    // versus dumping 100 sNVDA on a thin DEX at 2 a.m. (assume 15 % slippage at 85): 7225 total,
    // the borrower would get 0 back after a 7359 claim and the lender would eat a shortfall.
  });

  it("perp unavailable (OI full): no hedge, auction floor is mark - 5 %", async () => {
    await perp.setMaxOI(0);
    await setTime(f.closes[0] + 3 * HOUR);
    await f.mark.set(f.stock, E(85));
    await lend.freeze(0);
    await expect(vault.openHedge(0, E(100), E(85))).to.be.revertedWith("OI full");
    await setTime(f.opens[1] + 16 * 60);
    await f.mark.set(f.stock, E(80));
    await lend.startAuction(0);
    expect((await lend.positions(0)).floor).to.equal(E(76));
    await setTime(f.opens[1] + 50 * 60);
    await lend.connect(buyer).buy(0, E(76));
    expect((await lend.positions(0)).state).to.equal(5n);  // settled without a hedge
  });

  it("the borrower can repay while frozen; the hedge is then closed", async () => {
    await setTime(f.closes[0] + 3 * HOUR);
    await f.mark.set(f.stock, E(85));
    await lend.freeze(0);
    await vault.openHedge(0, E(100), E(85));
    await lend.confirmFreeze(0, E(85));
    await expect(lend.connect(borrower).thaw(0)).to.emit(lend, "CloseHedge").withArgs(0);
    expect((await lend.positions(0)).state).to.equal(1n);
  });

  it("only the relayer can confirm a freeze", async () => {
    await setTime(f.closes[0] + 3 * HOUR);
    await f.mark.set(f.stock, E(85));
    await lend.freeze(0);
    await expect(lend.connect(borrower).confirmFreeze(0, E(200))).to.be.revertedWith("relayer");
  });
});
