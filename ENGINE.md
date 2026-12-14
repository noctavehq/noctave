# Noctave engines

Four contracts for the hours NYSE is closed (135.5 of 168 a week), built for tokenized stocks on Robinhood Chain and perps on Elysium / HyperCore. Read this before changing code.

The contracts are tested on a local Hardhat chain and deployed, source-verified, on Robinhood Chain testnet (addresses in the README and under On chain on the site). Nothing is on mainnet or audited. Two of the four engines cross chains; in this version a bonded, challengeable relayer carries those messages. That is a trust assumption, stated wherever it applies.

```
engine/
  contracts/common    MockToken, MarkOracle, NyseCalendar, OpeningPrintOracle, ChallengeInbox
  contracts/weekend   WeekendSwap           idea 3, primary
  contracts/recall    RecallRelay           idea 1
  contracts/freeze    FreezeLending, FreezeVault, MockPerp   idea 2
  contracts/lien      LienBox, MarginEngine idea 4
  test/               25 tests, one file per engine
  scripts/backtest.mjs     real weekend gaps (2 years, 6 tickers)
  scripts/squeeze-sim.cjs  five simultaneous recalls
  scripts/demo.cjs         one story per engine, writes data/demo.json for the landing page
```

Run: `cd engine && npm install && npm test`, then `npm run backtest`, `npm run squeeze`, `npm run demo`.

Units: every token has 18 decimals, prices are USDG per share scaled by 1e18, rates and ratios are basis points.

## Shared pieces

- **NyseCalendar**: sessions as `[open, close)` unix pairs, appended by the owner. `isOpen(t)`, `sessionAt(t)`, `nextSession(t)` (first session opening strictly after t). Holidays and half days are just missing or shorter sessions. Production needs a keeper that appends sessions months ahead and a published source for them.
- **MarkOracle**: one permissioned reporter per asset with a staleness check on every read. Stands in for the HyperCore perp mark read through Elysium.
- **OpeningPrintOracle**: anyone posts the opening print of a session with a bond; 30 minutes to challenge with an equal bond; the arbiter rules and the loser's bond goes to the winner; unchallenged reports finalize after the window.
- **ChallengeInbox**: cross-chain messages for ideas 2 and 4. A whitelisted relayer posts a message with a bond; anyone can challenge during the window; the arbiter rules; only the target contract can consume it, once, after it is final. Production: a light client or storage proof of the other chain's state root.

## 1. WeekendSwap (idea 3)

Problem: a holder who wants out on Saturday faces a gap nobody can price until Monday's open, so weekend quotes are wide or absent.

Mechanism:
1. The pool owner sets a menu of `alpha => collar` pairs. A maker posts a quote: asset, side, size, spread, alpha, expiry.
2. A taker fills **only while NYSE is closed**. P0 = perp mark (max 10 minutes old). Price = P0 ± spread. Tokens and USDG move at once.
3. Both sides lock margin = `alpha × collar × qty × P0`.
4. The trade points at the next session. When its opening print P1 is final: `correction = alpha × clamp((P1 − P0)/P0, ±collar) × qty × P0`. P1 above P0 means the buyer pays the seller, below means the seller pays the buyer, out of the payer's own margin. Both sides get the rest back.
5. No final print 3 days after the open: both margins are refunded.

Guarantees (tested): delivered tokens are never pulled back; the correction never exceeds the locked margin; the escrow always ends empty (zero-sum); fills revert while NYSE is open, for off-menu alpha, or past the taker's limit price; a challenged print settles at the corrected price.

Backtest (`npm run backtest`, Yahoo daily data, 2 years, P0 = Friday close as a conservative proxy for the weekend perp mark). Spread a maker needs if every taker knew the gap's direction:

| ticker | weekends | mean abs gap | alpha 0 | alpha 0.5 | alpha 1 |
|---|---|---|---|---|---|
| NVDA | 111 | 1.58 % | 1.58 % | 0.81 % | 0.04 % |
| TSLA | 112 | 1.89 % | 1.89 % | 0.95 % | 0.02 % |
| AAPL | 112 | 0.80 % | 0.80 % | 0.40 % | 0.00 % |

Only 4 of 671 gaps exceeded the 8 % collar. One NVDA print (2026-11-23, +33 %) is excluded as suspect data: the prior close is inconsistent with the same day's open. Check it by hand before quoting the number.

Honest weak point: a critic can call this "spot plus a collared forward". The answer is the backtest: it shows how much tighter weekend quotes can be, which is the product.

## 2. RecallRelay (idea 1)

Per-loan stock lending where a recall is an auction for a replacement lender, not a forced close.

- Lender posts an offer (shares + rate). Borrower posts at least 150 % USDG and receives the shares to sell.
- Standby lenders park idle shares with a minimum rate.
- `recall` opens an auction until the close of the next full session. Valid bids are at most `capRate = max(rate × 1.5, rate + 300 bps)` and at least the bidder's own minimum, and must beat the best bid. The recalling lender cannot bid.
- Winner: in one transaction the winner's shares go to the recalling lender, the loan moves to the winner at the winning rate, and the short stays open.
- No bid: a buy-in window of two more sessions. After it, anyone can trigger the buy-in.
- Early recall (first 7 days) costs the lender 0.2 % of notional, paid to the borrower.
- Below 120 % coverage of mark + owed interest, anyone can buy in (squeeze protection for the lender).

MVP simplification: the buy-in pays the lender USDG worth 1.05 × mark from collateral instead of buying shares at the open.

Squeeze simulation (`npm run squeeze`), five lenders recall at once, base rate 4 %:

| standby lenders | shorts kept | highest new rate |
|---|---|---|
| 0 | 0 of 5 | - |
| 2 | 2 of 5 | 6.00 % |
| 5 | 5 of 5 | 6.90 % |
| 5, two asking above the cap | 3 of 5 | 6.00 % |

Classic securities lending keeps 0 of 5 in every row. Closest prior art: Blend (Blur) refinancing auctions. The differences are the cap, session awareness and the physical buy-in.

## 3. Frozen liquidation (idea 2)

Lending market sNVDA / USDG on Robinhood Chain, with a hedge vault on Elysium.

- Market open and health below 1: ordinary liquidation (repay the debt, take collateral + 5 %).
- Market closed and health below 1: `freeze`. Collateral is locked and no new debt is allowed. The relayer opens a short perp hedge through `FreezeVault`, whose fill is recorded on the venue; `confirmFreeze(entry)` fixes V = qty × entry and adds a 0.1 % freeze fee. The relayer can charge the hedge's funding to the borrower.
- The borrower can repay the whole debt while frozen (`thaw`); the hedge is then closed.
- At the next open + 15 minutes: a Dutch auction from mark + 2 % down to a floor of mark − 1 % (hedged) or mark − 5 % (no hedge, e.g. perp open interest full) over 30 minutes. It never sells below the floor.
- After the sale the relayer closes the hedge and settles its P&L. Proceeds plus hedge P&L pay debt + 5 % penalty, the rest goes to the borrower, and any shortfall is recorded as bad debt.

Demo run: $155 Saturday mark, $146 Monday open. Sale $14,454 + hedge $900 = $15,354 against V = $15,500. Lender fully repaid with penalty, borrower got $2,107.73 back, bad debt $0.

Trust: `confirmFreeze`, `chargeFunding` and `settleHedge` are relayer-only. Watchers can compare each reported entry with `FreezeVault.hedgeOf`, which reverts if it does not match the venue fill. `MockPerp` is a stand-in: it has no order book and no funding market.

## 4. Bridgeless lien (idea 4)

Shares stay in `LienBox` on Robinhood Chain; `MarginEngine` on Elysium counts them as perp margin.

- `lock(qty)` on Robinhood Chain → the relayer posts LOCKED to the Elysium inbox → after the dispute window, `registerLock` grants credit = qty × mark × (1 − haircut). Haircut is 25 % (static) in the MVP.
- One perp market, 20 % initial and 10 % maintenance margin, one position and one lien per account.
- Liquidation: the position is closed first. If cash is still negative, the liquidator pays the deficit in USDC and receives a seize claim for `deficit × 1.05 / mark` shares, capped at the lien. The relayer posts SEIZE to the Robinhood inbox; after its window `LienBox.execute` sends those shares to the liquidator and the rest to the owner.
- Release: flat and not in debt → `requestRelease` → RELEASE message → every share goes back to the owner.
- Shares cannot leave `LienBox` any other way (tested, including a relayer lying about a seize, which is challenged and rejected, with the challenger taking both bonds).

Not built: dividend and vote forwarding, a haircut tied to the calendar (15 % in session, 25 % off-hours), a real light client.

## Known gaps (all engines)

- Single-address arbiter for disputes; whitelisted relayers; single-reporter mark oracle.
- No fees for the protocol, no pausing, no upgrade path, no reentrancy guard (tokens are trusted mocks; real tokens need one).
- Lender liquidity in FreezeLending is a raw balance, with no interest model or shares.
- No front end beyond the landing page and its demo log; no keeper bots (finalize, settle, freeze, auction start are all public functions waiting for someone to call them).
- Nothing is deployed to Robinhood Chain testnet. `hardhat.config.cjs` adds a `robinhood` network when `RH_RPC_URL` and `DEPLOYER_KEY` are set in the environment.

## Roadmap

1. WeekendSwap on Robinhood Chain testnet with one ticker, a keeper for prints and settlement, and a maker bot that quotes from the backtest's alpha table.
2. Opening-print reporting from a real data source, with the challenge game exercised.
3. RecallRelay on testnet; publish the recall-rate curve per ticker.
4. Replace the relayer with a proof of the other chain's state for ideas 2 and 4.
5. External audit before any real asset touches these contracts.

## Legal note (not legal advice)

The weekend correction, stock lending and perp hedges are derivatives or securities activities in most jurisdictions. Keep this to testnets and research until counsel says otherwise. Do not market it, take deposits, or issue a token for it.
