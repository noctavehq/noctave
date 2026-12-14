const { expect } = require("chai");
const { E, HOUR, DAY, setTime, deploy, base, approveAll } = require("./helpers.cjs");

describe("RecallRelay (idea 1)", () => {
  let f, rr, lender, borrower, standbyA, standbyB;
  beforeEach(async () => {
    f = await base();
    [, lender, borrower, standbyA, standbyB] = f.signers;
    rr = await deploy("RecallRelay", f.stock, f.usdg, f.mark, f.cal);
    await approveAll([f.usdg, f.stock], f.signers.slice(0, 8), rr);
    await setTime(f.opens[0] + HOUR);
    await f.mark.set(f.stock, E(100));
    await rr.connect(lender).postOffer(E(10), 500);           // 5 % p.a.
  });

  it("borrow needs 150 % collateral, then the borrower holds the shares to sell", async () => {
    await expect(rr.connect(borrower).borrow(0, E(1499))).to.be.revertedWith("collateral < 150%");
    const sb = await f.stock.balanceOf(borrower);
    await rr.connect(borrower).borrow(0, E(1500));
    expect(await f.stock.balanceOf(borrower) - sb).to.equal(E(10));
  });

  it("recall opens an auction; the lowest valid bid replaces the lender and the short survives", async () => {
    await rr.connect(borrower).borrow(0, E(1500));
    await rr.connect(standbyA).postStandby(E(10), 600);
    await rr.connect(standbyB).postStandby(E(10), 400);
    await setTime(f.opens[0] + 8 * DAY);                       // past the 7-day early window
    await f.mark.set(f.stock, E(100));
    await rr.connect(lender).recall(0);
    expect(await rr.capRate(500)).to.equal(800n);              // max(750, 800)
    await rr.connect(standbyA).bid(0, 0, 700);
    await expect(rr.connect(standbyB).bid(0, 1, 900)).to.be.revertedWith("above cap");
    await expect(rr.connect(standbyB).bid(0, 1, 300)).to.be.revertedWith("below standby minimum");
    await rr.connect(standbyB).bid(0, 1, 450);
    await expect(rr.connect(standbyA).withdrawStandby(0, E(1))).to.not.be.reverted; // A was outbid, unlocked
    const l = await rr.loans(0);
    await setTime(Number(l.auctionEnd) + 1);
    await f.mark.set(f.stock, E(100));
    const lb = await f.stock.balanceOf(lender);
    await rr.finalizeAuction(0);
    expect(await f.stock.balanceOf(lender) - lb).to.equal(E(10));  // recaller got shares back
    const after = await rr.loans(0);
    expect(after.lender).to.equal(standbyB.address);
    expect(after.rateBps).to.equal(450n);
    expect(after.state).to.equal(1n);                           // Active: the short was never closed
  });

  it("the recalling lender cannot bid in its own auction", async () => {
    await rr.connect(borrower).borrow(0, E(1500));
    await rr.connect(lender).postStandby(E(10), 0);
    await setTime(f.opens[0] + 8 * DAY); await f.mark.set(f.stock, E(100));
    await rr.connect(lender).recall(0);
    await expect(rr.connect(lender).bid(0, 0, 500)).to.be.revertedWith("recaller cannot bid");
  });

  it("recall in the first 7 days pays 0.2 % of notional to the borrower", async () => {
    await rr.connect(borrower).borrow(0, E(1500));
    const bb = await f.usdg.balanceOf(borrower);
    await rr.connect(lender).recall(0);
    expect(await f.usdg.balanceOf(borrower) - bb).to.equal(E(2));
  });

  it("no bid: buy-in window of 2 sessions, then collateral pays the lender 1.05x mark", async () => {
    await rr.connect(borrower).borrow(0, E(1500));
    await setTime(f.opens[0] + 8 * DAY - 20 * HOUR); await f.mark.set(f.stock, E(100));
    await rr.connect(lender).recall(0);
    const l = await rr.loans(0);
    await setTime(Number(l.auctionEnd) + 1); await f.mark.set(f.stock, E(100));
    await rr.finalizeAuction(0);
    const b = await rr.loans(0);
    expect(b.state).to.equal(3n);                               // BuyIn
    await expect(rr.buyIn(0)).to.be.revertedWith("not due");
    await setTime(Number(b.buyInDeadline) + 1); await f.mark.set(f.stock, E(100));
    const lb = await f.usdg.balanceOf(lender);
    await rr.buyIn(0);
    const got = await f.usdg.balanceOf(lender) - lb;
    expect(got).to.be.gte(E(1050));                             // 1.05x mark plus accrued interest
    expect(got).to.be.lt(E(1052));
  });

  it("borrower can return the shares during the buy-in window and keep the collateral", async () => {
    await rr.connect(borrower).borrow(0, E(1500));
    await setTime(f.opens[0] + 8 * DAY - 20 * HOUR); await f.mark.set(f.stock, E(100));
    await rr.connect(lender).recall(0);
    const l = await rr.loans(0);
    await setTime(Number(l.auctionEnd) + 1); await f.mark.set(f.stock, E(100));
    await rr.finalizeAuction(0);
    const bb = await f.usdg.balanceOf(borrower);
    await rr.connect(borrower).repay(0);
    expect(await f.usdg.balanceOf(borrower) - bb).to.be.gt(E(1498));
  });

  it("maintenance: a squeeze above 120 % coverage lets anyone buy in", async () => {
    await rr.connect(borrower).borrow(0, E(1500));
    await expect(rr.buyIn(0)).to.be.revertedWith("not due");
    await f.mark.set(f.stock, E(130));                          // 1500 < 1.2 * 1300
    await rr.buyIn(0);
    expect((await rr.loans(0)).state).to.equal(4n);
  });
});
