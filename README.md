# Noctave

After-hours rails for tokenized stocks: four contracts for the 135.5 hours a week NYSE is closed.

| engine | what it does |
|---|---|
| Weekend Swap | trade on Saturday at the perp mark; part of Monday's gap is settled from margin both sides locked |
| Recall Relay | a lender's recall runs a capped rate auction for a replacement lender before any short is bought in |
| Freeze Lending | loans that break off-hours are frozen and hedged with a perp, then sold at the next open above a floor |
| Lien Margin | stock tokens stay on Robinhood Chain and back perp margin on Elysium, with no bridge |

```bash
cd engine && npm install
npm test            # 25 tests
npm run backtest    # real weekend gaps, 2 years
npm run squeeze     # five simultaneous recalls
npm run demo        # one story per engine -> data/demo.json
```

Landing page: https://noctave.org. Run it locally with `python3 -m http.server 5944` in this folder, then open http://localhost:5944. The paintings are local FLUX renders (`brand/process_bank.py` rebuilds them), and each desk has a walkthrough video rendered from `tutorials/scene.html` (see `tutorials/README.md`). `./deploy.sh` uploads the static site to the server.

## Live on Robinhood Chain testnet

All four desks are deployed and source-verified on Robinhood Chain testnet (chain id 46630), and run through a real NYSE day on the real session calendar with the official testnet TSLA token. Every step and its transaction is in [`engine/data/testnet.json`](engine/data/testnet.json) and on the site under [On chain](https://noctave.org/#onchain). Re-run or resume with `npx hardhat run scripts/testnet.cjs --network rhtest` in `engine/`.

Real: the chain, every transaction, the testnet TSLA token, NYSE session times, TSLA's Friday close and the day's opening print (Yahoo Finance). Stand-ins: USDG is a test token (testnet has none), the perp is a mock, and the Elysium side of Lien Margin runs on the same testnet. Two marks are stress inputs and labelled as such: a -14 % TSLA mark that freezes the loan and a +18 % HYPE mark that liquidates the lien.

| Contract | Address |
|---|---|
| TSLA (official testnet stock token) | [`0xC9f9c86933092BbbfFF3CCb4b105A4A94bf3Bd4E`](https://explorer.testnet.chain.robinhood.com/address/0xC9f9c86933092BbbfFF3CCb4b105A4A94bf3Bd4E) |
| USDG (test token) | [`0x8C65C3Db08a35B30F14f40EB2F760372195454A8`](https://explorer.testnet.chain.robinhood.com/address/0x8C65C3Db08a35B30F14f40EB2F760372195454A8) |
| MarkOracle | [`0xC0F1669085b65B9Fb30D6d64aD8D1054d6a55660`](https://explorer.testnet.chain.robinhood.com/address/0xC0F1669085b65B9Fb30D6d64aD8D1054d6a55660) |
| FreezeMarkOracle | [`0x77155D37DbF36fEf181C524E177F49b8B2957915`](https://explorer.testnet.chain.robinhood.com/address/0x77155D37DbF36fEf181C524E177F49b8B2957915) |
| NyseCalendar | [`0xE2100Fe30CD49a2858319693fC9d405938FD4862`](https://explorer.testnet.chain.robinhood.com/address/0xE2100Fe30CD49a2858319693fC9d405938FD4862) |
| OpeningPrintOracle | [`0xeE2aF81332889BaaF4EcF49C87f0ed8699217516`](https://explorer.testnet.chain.robinhood.com/address/0xeE2aF81332889BaaF4EcF49C87f0ed8699217516) |
| WeekendSwap | [`0xE3471d8ca6970E02041567E5E6CA03C6F7E0DaA1`](https://explorer.testnet.chain.robinhood.com/address/0xE3471d8ca6970E02041567E5E6CA03C6F7E0DaA1) |
| RecallRelay | [`0x7D5Ba7734EFfAA9d673414aA9Aac4339e55Fd87a`](https://explorer.testnet.chain.robinhood.com/address/0x7D5Ba7734EFfAA9d673414aA9Aac4339e55Fd87a) |
| FreezeLending | [`0x1d63DC1586704F460d608446aB4F1079501867C6`](https://explorer.testnet.chain.robinhood.com/address/0x1d63DC1586704F460d608446aB4F1079501867C6) |
| MockPerp | [`0xC28017C4c511f2690Dd419B040aC8d3C6f1E04d8`](https://explorer.testnet.chain.robinhood.com/address/0xC28017C4c511f2690Dd419B040aC8d3C6f1E04d8) |
| FreezeVault | [`0xf4Aa15Cf30b8FeF953985654DFAC37ce0b9Ea7c8`](https://explorer.testnet.chain.robinhood.com/address/0xf4Aa15Cf30b8FeF953985654DFAC37ce0b9Ea7c8) |
| RobinhoodInbox | [`0x3B861A9208e464abBea7A964b6946ec2D0a0DD7b`](https://explorer.testnet.chain.robinhood.com/address/0x3B861A9208e464abBea7A964b6946ec2D0a0DD7b) |
| ElysiumInbox | [`0x831D711Dc4D10D9717aa778CE11300888244CE14`](https://explorer.testnet.chain.robinhood.com/address/0x831D711Dc4D10D9717aa778CE11300888244CE14) |
| LienBox | [`0x13fF471868A0150C262AFedFc6320F54B555C82B`](https://explorer.testnet.chain.robinhood.com/address/0x13fF471868A0150C262AFedFc6320F54B555C82B) |
| HYPE perp key (mock) | [`0x87120f7F894a106bcD1e7ECAE7203F591C8dEE22`](https://explorer.testnet.chain.robinhood.com/address/0x87120f7F894a106bcD1e7ECAE7203F591C8dEE22) |
| MarginEngine | [`0xbcE19F703C3252Ff73c580E72D5ebde2775c74ef`](https://explorer.testnet.chain.robinhood.com/address/0xbcE19F703C3252Ff73c580E72D5ebde2775c74ef) |

### Accelerated run

A second deployment runs Weekend Swap, Recall Relay and Freeze Lending through a full cycle in about an hour, on a test calendar with one 40-minute session, using the official testnet AMZN token and AMZN's real quotes. The contracts' own waits (30-minute print challenge, open + 15 min auction delay) are unchanged. Record: [`engine/data/testnet-accel.json`](engine/data/testnet-accel.json); script: `scripts/testnet-accel.cjs`.

| Contract | Address |
|---|---|
| AMZN | [`0x5884aD2f920c162CFBbACc88C9C51AA75eC09E02`](https://explorer.testnet.chain.robinhood.com/address/0x5884aD2f920c162CFBbACc88C9C51AA75eC09E02) |
| USDG | [`0x4a145d43dFb6518A379b473de27117f46D0DE39C`](https://explorer.testnet.chain.robinhood.com/address/0x4a145d43dFb6518A379b473de27117f46D0DE39C) |
| MarkOracle | [`0xc923C2C8A4259BabBA4D638a1A9a0fc2D805cAe7`](https://explorer.testnet.chain.robinhood.com/address/0xc923C2C8A4259BabBA4D638a1A9a0fc2D805cAe7) |
| TestCalendar | [`0xD6d815f76A45E9AbEDf76878b49799c9d65C7a1c`](https://explorer.testnet.chain.robinhood.com/address/0xD6d815f76A45E9AbEDf76878b49799c9d65C7a1c) |
| OpeningPrintOracle | [`0x8d12f14c33c4d973Fa9b2615f86c13302CBB4131`](https://explorer.testnet.chain.robinhood.com/address/0x8d12f14c33c4d973Fa9b2615f86c13302CBB4131) |
| WeekendSwap | [`0x8006876B557055Ecfb87c50f3f55db6179a1ECEa`](https://explorer.testnet.chain.robinhood.com/address/0x8006876B557055Ecfb87c50f3f55db6179a1ECEa) |
| RecallRelay | [`0xb919A2838aab8651505FF124d8De69D66d7B6b15`](https://explorer.testnet.chain.robinhood.com/address/0xb919A2838aab8651505FF124d8De69D66d7B6b15) |
| FreezeLending | [`0x6dd77Dde0684890d7C305baafEb2E58A8ad86Ac2`](https://explorer.testnet.chain.robinhood.com/address/0x6dd77Dde0684890d7C305baafEb2E58A8ad86Ac2) |
| MockPerp | [`0x2b3f4d13dfe1Dd64052387141927679fb4047F1D`](https://explorer.testnet.chain.robinhood.com/address/0x2b3f4d13dfe1Dd64052387141927679fb4047F1D) |
| FreezeVault | [`0xa59e83129F9E1ed23Bee8a69a488c02B9C6465Be`](https://explorer.testnet.chain.robinhood.com/address/0xa59e83129F9E1ed23Bee8a69a488c02B9C6465Be) |

Research prototype. Testnet only: not on mainnet, not audited, not an offer of anything. Details and limits: [ENGINE.md](ENGINE.md).
