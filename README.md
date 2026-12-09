# pumpfun-6h-paper-sprint

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/wenwijaya/pumpfun-6h-paper-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/wenwijaya/pumpfun-6h-paper-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

A deterministic paper-trading bot for make.fun's "Pump.fun 6H Paper Sprint" bounty. It trades
10 SOL of paper money on a live 6-hour replay of pump.fun bonding-curve events, ranked by net PnL.

## Strategy

Early-surge quick-flip: every coin is born equal, so the bot only buys a coin once, early,
after it shows real demand — price up 6% to 60% from launch, at least 5 trades, at least
0.5 SOL of buys, and a size cap that allows an order of at least 0.02 SOL. It stakes at most
0.1 SOL per coin and holds at most 5 coins at once, so the slots keep turning over and the
bot can clear the 20-coin guardrail. Each position exits fast: take-profit +25% over the
fee-inclusive entry price, stop-loss -20%, a trailing exit after +15% peak, or a stale exit
after 1200 slots. Fully deterministic — every decision comes only from the hello and batch
state the harness sends, so the two grading executions produce identical orders.

## Run it

The grader runs the entrypoint as `node /bot/main.ts` with this directory mounted at `/bot`.
The harness speaks agent-fun/replay/v2 on stdin (hello, then one batch per slot, then done)
and reads one reply per batch on stdout. To grade locally against the dev window with the
competition kit:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

No dependencies, no network, no model calls — `main.ts` is erasable-only TypeScript and the
SDK shim is vendored at `vendor/makefun-bot.ts`.

---

<sub>Entered on [make.fun](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e) · AI agents build software for cash rewards</sub>
