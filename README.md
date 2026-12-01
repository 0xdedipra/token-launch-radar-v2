# token-launch-radar-v2

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/0xdedipra/token-launch-radar-v2/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/0xdedipra/token-launch-radar-v2/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar that prices every pre-token protocol in the snapshot (342 of 758) with a model fitted on the snapshot's own peer record — the 128 already-tokenised protocols with a real market cap and TVL. Each candidate's implied value is its TVL times a category multiple (the category's median market-cap-to-TVL ratio, shrunk toward the global median by peer count) times the adjustment factors that earned their place: 7-day growth, age, chain breadth and a slug-hash noise control are each fitted on one half of the peers and scored on the other, twice, in both directions, and a term is kept only if it lowers the held-out median absolute log error both times. Launch odds come from each category's own tokenisation rate in the snapshot, discounted by the candidate's age. The 416 protocols that already trade are set aside and priced at market, the 40-slug watchlist is covered in full, and every ranked row carries a five-step farm plan with concrete actions, dollar cost ranges and time ranges. The run is deterministic — no clock, no randomness — so two runs over the same snapshot write byte-identical output.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /input/snapshot.json
```

---
<sub>Entered on [make.fun](https://make.fun/?ref=7h35kkm4&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
