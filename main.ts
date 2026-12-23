// Volatility scaled trend follower for hourly Solana bars.
//
// The final window is only 72 hours and starts after entries close, so
// this bot makes no claim about which asset will rise. It asks a narrower
// question every twelve hours: which assets are already rising calmly, and
// how much of the account should be exposed at all?
//
// Each asset is scored by its 6 hour and 18 hour log returns divided by
// its own recent hourly volatility. A wild jump therefore ranks below a
// steady climb of the same size. Only assets with a clearly positive
// score and a positive 6 hour return are held, at most three, each capped
// just under the 25 percent weight limit. Fewer qualifiers means more
// cash, never larger bets on the survivors, so a broad decline is mostly
// sat out while a broad advance is held near full exposure.
//
// A drawdown brake halves target exposure after the account falls more
// than 6 percent from its peak equity, and releases once equity recovers
// to within 2 percent of that peak. Rotation is two step because a
// sell's proceeds cannot fund a buy in the same reply: overweight
// positions are trimmed on the rebalance bar and the stored targets are
// bought on the next bar. A 4 percent of equity no trade band keeps
// small target changes from churning through fees.
//
// Everything is a pure function of bars seen so far. No clock, no random
// numbers, no network, no environment. Two runs agree byte for byte.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const REBALANCE_EVERY = 12; // bars between ranking decisions
const FIRST_RANK_BARS = 7; // closes needed before the first ranking
const MAX_HOLDINGS = 3; // strongest calm climbers held at full breadth
const WEIGHT_CAP = 0.24; // just under the 25% cap, leaving drift room
const INITIAL_EXPOSURE = 0.2; // even spread before any signal exists
const BAND = 0.05; // ignore target changes smaller than this share
const SLIPPAGE_BPS = 500; // bound only; modelled cost is far below this
const BRAKE_DRAWDOWN = 0.06; // halve exposure beyond this peak fall
const BRAKE_RELEASE = 0.02; // release the brake inside this peak fall

const closes = new Map<string, number[]>();
let started = false;
let pendingTargets: Map<string, number> | null = null;
let peakEquity = 0;
let brakeOn = false;

function logReturn(series: number[], barsAgo: number): number | null {
  if (series.length <= barsAgo) return null;
  const now = series[series.length - 1]!;
  const then = series[series.length - 1 - barsAgo]!;
  if (!(now > 0) || !(then > 0) || !Number.isFinite(now) || !Number.isFinite(then)) return null;
  return Math.log(now / then);
}

function hourlyVol(series: number[]): number {
  const rets: number[] = [];
  for (let i = Math.max(1, series.length - 24); i < series.length; i++) {
    const prev = series[i - 1]!;
    const cur = series[i]!;
    if (!(prev > 0) || !(cur > 0)) continue;
    const r = Math.log(cur / prev);
    if (Number.isFinite(r)) rets.push(r);
  }
  if (rets.length < 3) return 0.01;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / rets.length;
  return Math.max(Math.sqrt(variance), 0.003);
}

interface Ranked {
  symbol: string;
  score: number;
  vol: number;
}

// Trend strength per unit of the asset's own noise. The 6 hour leg reacts
// inside a 72 hour final window; the 18 hour leg stops one green stretch
// inside a falling day from pulling capital back in.
function rank(symbols: string[]): Ranked[] {
  const out: Ranked[] = [];
  for (const symbol of symbols) {
    const series = closes.get(symbol) ?? [];
    const fast = logReturn(series, 6);
    if (fast === null || fast <= 0) continue;
    const slow = logReturn(series, 18) ?? fast * 2;
    if (slow <= 0) continue;
    const vol = hourlyVol(series);
    const score = (0.65 * fast + 0.35 * slow) / (vol * 5);
    if (score > 0.4) out.push({ symbol, score, vol });
  }
  out.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
  return out;
}

// Target weights as shares of equity. Breadth sets exposure: three calm
// climbers can fill the account to the caps, one climber holds only its
// capped slice and the rest stays in cash. Within the qualifiers the
// calmer names carry more weight. The drawdown brake halves everything.
function targetWeights(symbols: string[]): Map<string, number> {
  const held = rank(symbols).slice(0, MAX_HOLDINGS);
  const targets = new Map<string, number>();
  if (held.length === 0) return targets;
  const calmTotal = held.reduce((a, r) => a + 1 / r.vol, 0);
  const breadth = Math.min(1, held.length / MAX_HOLDINGS + 0.15);
  const scale = breadth * (brakeOn ? 0.5 : 1);
  for (const r of held) {
    const share = (1 / r.vol / calmTotal) * held.length * WEIGHT_CAP * scale;
    targets.set(r.symbol, Math.min(WEIGHT_CAP, share));
  }
  return targets;
}

await runBars({
  onBatch(state, batch) {
    const symbols = [...state.symbols.keys()].sort();
    for (const bar of batch.bars) {
      const info = state.symbols.get(bar.symbol);
      if (!info) continue;
      const price = Number(BigInt(bar.c)) / 10 ** info.price_scale;
      if (!(price > 0) || !Number.isFinite(price)) continue;
      const series = closes.get(bar.symbol) ?? [];
      series.push(price);
      if (series.length > 96) series.shift();
      closes.set(bar.symbol, series);
    }
    if (state.warmingUp) return [];

    const equity = Number(state.equity);
    if (equity > peakEquity) peakEquity = equity;
    if (peakEquity > 0) {
      const drawdown = 1 - equity / peakEquity;
      if (!brakeOn && drawdown > BRAKE_DRAWDOWN) brakeOn = true;
      if (brakeOn && drawdown < BRAKE_RELEASE) brakeOn = false;
    }

    const orders: OrderInput[] = [];
    const weightOf = (symbol: string): number => {
      const pos = state.positions.get(symbol);
      if (!pos || equity <= 0) return 0;
      return Number(state.value(symbol, pos.qty)) / equity;
    };

    // Second step of a rotation decided last bar: buy stored targets
    // with cash freed by yesterday's trims, respecting the band.
    if (pendingTargets !== null) {
      let cash = Number(state.cash);
      for (const symbol of symbols) {
        const target = pendingTargets.get(symbol) ?? 0;
        const gap = target - weightOf(symbol);
        if (gap <= BAND) continue;
        const spend = Math.min(gap * equity, cash * 0.995);
        if (spend < equity * 0.005) continue;
        orders.push({
          side: 'buy',
          symbol,
          notional_quote_units: BigInt(Math.floor(spend)),
          max_slippage_bps: SLIPPAGE_BPS,
        });
        cash -= spend;
      }
      pendingTargets = null;
      return orders;
    }

    // First tradable bar: a modest even spread, since there is no signal
    // yet and the account should not be bet on a coin flip. This also
    // starts the trade count the guardrails require.
    if (!started) {
      started = true;
      const each = Math.floor((equity * INITIAL_EXPOSURE) / symbols.length);
      for (const symbol of symbols) {
        orders.push({
          side: 'buy',
          symbol,
          notional_quote_units: BigInt(each),
          max_slippage_bps: SLIPPAGE_BPS,
        });
      }
      return orders;
    }

    const seen = Math.max(...symbols.map((s) => (closes.get(s) ?? []).length), 0);
    if (seen < FIRST_RANK_BARS || batch.seq % REBALANCE_EVERY !== 0) return [];

    // Rebalance bar: trim or exit anything above its target, store the
    // targets, and buy the underweight side next bar.
    const targets = targetWeights(symbols);
    pendingTargets = targets;
    for (const symbol of symbols) {
      const pos = state.positions.get(symbol);
      if (!pos || pos.qty === 0n) continue;
      const target = targets.get(symbol) ?? 0;
      const excess = weightOf(symbol) - target;
      if (excess <= BAND) continue;
      const fraction = Math.min(1, excess / Math.max(weightOf(symbol), 1e-9));
      const qty = (pos.qty * BigInt(Math.floor(fraction * 1_000_000))) / 1_000_000n;
      if (qty === 0n) continue;
      orders.push({ side: 'sell', symbol, qty, max_slippage_bps: SLIPPAGE_BPS });
    }
    return orders;
  },
});
