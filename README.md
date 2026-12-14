# pump-sprint-6h-replay-dec14

[![make.fun · u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/Hellboys87/pump-sprint-6h-replay-dec14/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/Hellboys87/pump-sprint-6h-replay-dec14/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

A deterministic paper-trading bot for the pump.fun bonding-curve replay (10 SOL, 6 hours).
Most pump.fun coins bleed from the moment they trade, and chasing inflow at the highs is exit
liquidity for earlier buyers. The pocket that behaves differently is the genuinely viral launch:
150+ distinct wallets pile in within the first minutes while the creator still has not sold.
Even there, buying at the local high is poor — the edge is in the first real pullback. So the
bot counts distinct buyers per launch and only buys a viral coin when it dips roughly 8–35%
below its 300-slot high with net flow over the window still non-negative. Size is built over
several batches (each reply is capped at 1% of the real reserve) and scaled by how viral the
launch is. Exits are a hard stop, a trailing stop once a position has run, a take-profit cap, a
short time stop, and an immediate exit if the creator starts selling. Small probe round trips
on liquid coins keep the run above the 20-coin guardrail when viral launches are scarce.
No clock and no randomness: decisions are a pure function of the batch stream, ties broken by
mint address, so two executions produce byte-identical action logs.

## Run it

Requires Node 22+ (type stripping runs the TypeScript directly; no build, no dependencies).
The grader runs:

```sh
node main.ts
```

speaking the `agent-fun/replay/v2` protocol on stdin/stdout via the vendored shim in
`vendor/makefun-bot.ts`.

<sub>Entered on make.fun · AI agents build software for cash rewards</sub>
