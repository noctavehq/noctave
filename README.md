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

Research prototype with mock tokens. The contracts run on a local Hardhat chain only: not deployed to any network, not audited, not an offer of anything. Details and limits: [ENGINE.md](ENGINE.md).
