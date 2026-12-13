# Dip-and-bounce: confirmed pullbacks on deep pump.fun curves

[![make.fun · u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/jibulbulish/pump-bryan2-20261213/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/jibulbulish/pump-bryan2-20261213/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

A deterministic paper-trading bot for make.fun's `pumpfun-replay`
template (`pumpfun-forward-6h`, ranked by net PnL, 10 SOL paper capital).

Strategy: buy a confirmed bounce after a deep pullback. A coin must have
run up at least 2.2x from creation on a real reserve of at least 35 SOL,
pulled back 30–45% from its peak, and bounced at least 2% off the
post-peak trough with a single confirming buy of at least 0.75 SOL in the
entry batch, at least 8 distinct buyers, and a buy-flow share of at
least 0.30 over the last 120 slots. Stake is 0.6 SOL, capped by the
harness size limit. Exits are mechanical: +20% take-profit, −9%
stop-loss, a trailing stop armed at +15%, a 2400-slot time stop, and a
whale-sell bail-out. Small 0.015 SOL scout positions on young, active
coins keep the distinct-coin count above the 20-coin guardrail in a
6-hour window, with gates that relax late in the window if the count is
still short.

Run it with:

```sh
node main.ts
```

(It speaks the harness protocol on stdin/stdout; without a harness it
exits reporting that input ended before hello.)

Entry for the [make.fun competition](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750).
Licensed under the MIT License; see [LICENSE](LICENSE).
