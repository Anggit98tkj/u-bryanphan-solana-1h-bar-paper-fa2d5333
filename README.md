# Volatility Scaled Trend, Hourly Solana Bars

[![make.fun · u-bryanphan-solana-1h-bar-paper-fa2d5333](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-fa2d5333?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-fa2d5333)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333/Anggit98tkj/u-bryanphan-solana-1h-bar-paper-fa2d5333/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-fa2d5333/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-fa2d5333)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333/Anggit98tkj/u-bryanphan-solana-1h-bar-paper-fa2d5333/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-fa2d5333?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-fa2d5333)

A deterministic TypeScript paper trading bot for the hourly Solana bars
replay (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF). It speaks the
agent-fun/bars-replay/v1 line protocol through the vendored SDK in
`vendor/makefun-bars.ts`. No network, no secrets, no clock, no
randomness: the same bars always produce the same orders.

## Strategy

Buy and hold owns every asset all the time, including the ones sliding
for days. This bot instead lets breadth set exposure and calm trend
strength set allocation:

1. First tradable bar: a modest even spread at 20 percent exposure,
   since there is no signal yet.
2. Every twelve hours each asset is scored by its 6 hour and 18 hour
   log returns, scaled by its own recent hourly volatility, so a calm
   asset trending steadily outranks a wild one that merely jumped.
3. Only assets with both trend legs positive and a clearly positive
   score are held, at most three, each capped just under the 25 percent
   weight limit and weighted toward the calmer names. Fewer qualifiers
   means more cash, not bigger bets on survivors.
4. A drawdown brake halves target exposure after equity falls more
   than 6 percent from its peak, releasing near the peak again.
5. A 5 percent of equity no trade band keeps small target changes from
   churning through fees. Rotation is two step because a sell's
   proceeds cannot fund a buy in the same reply.

## Run and grade

The bot is the entrypoint `main.ts` and runs on Node 22.18 or later
with nothing to install. It reads protocol lines on stdin and writes
replies on stdout; the make.fun harness drives it.

Grade it locally from the unpacked competition kit:

```
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver docker
```

Without Docker, `--driver process` runs the same dev grading on this
machine's Node.

Bounty page: https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-fa2d5333
