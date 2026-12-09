// Pump.fun 6H Paper Sprint — early-surge quick-flip paper trader.
//
// Idea: every pump.fun coin is born equal (30 SOL of virtual reserves), so a
// coin is only worth a trade once real buyers show up. This bot watches each
// coin from its launch (its CreateEvent, the hello that opens the run, then
// one batch of events per slot) and buys a coin once, early, only after it
// shows real demand: its price up 6% to 60% from launch, at least five
// trades, at least 0.5 SOL of buys, and a size cap that allows a real order.
// It then exits fast: take-profit at +25% over the fee-inclusive entry price,
// stop-loss at -20%, a trailing exit that gives back at most 10% from the
// peak once the coin is up 15%, or a stale exit after 1200 slots. One buy per
// coin and at most five coins held at once, so the five slots keep turning
// over across the six-hour window and the bot can clear the twenty-coin
// guardrail with round trips of at least 0.01 SOL each.
//
// Determinism: every decision comes only from the hello and batch state the
// harness sends on stdin. No clock, no randomness, no network, no model
// call, so the two grading executions produce the same orders byte for byte.
// stdout carries replies only; diagnostics go to stderr.
//
// The grader runs `node /bot/main.ts` with this directory mounted at /bot;
// the SDK shim is vendored beside it at vendor/makefun-bot.ts.

import {
  LAMPORTS_PER_SOL,
  runBot,
  type Batch,
  type BotState,
  type BuyInput,
  type OrderInput,
  type SellInput,
} from './vendor/makefun-bot.ts';

// ------------------------------------------------------------------ tuning

/** SOL staked on one coin (the size cap usually binds first). */
const STAKE_LAMPORTS = LAMPORTS_PER_SOL / 10n;
/** Smallest buy worth sending: twice the 0.01 SOL round-trip guardrail. */
const MIN_BUY_LAMPORTS = LAMPORTS_PER_SOL / 50n;
/** Entry needs the price this far above launch ... */
const ENTRY_MIN_RISE_BPS = 600;
/** ... but not this far: never chase a coin that already ran away. */
const ENTRY_MAX_RISE_BPS = 6000;
/** Entry needs this many trades on the coin. */
const MIN_TRADES = 5;
/** Entry needs this much cumulative buy volume (SOL) on the coin. */
const MIN_BUY_VOLUME_LAMPORTS = LAMPORTS_PER_SOL / 2n;
/** Take-profit over the fee-inclusive entry price. */
const TAKE_PROFIT_BPS = 2500;
/** Stop-loss under the fee-inclusive entry price. */
const STOP_LOSS_BPS = 2000;
/** Once the peak is this far above entry, the trailing exit arms. */
const TRAIL_TRIGGER_BPS = 1500;
/** Trailing exit: sell when the price gives back this much from the peak. */
const TRAIL_GIVEBACK_BPS = 1000;
/** Stale exit: sell a coin held longer than this many slots. */
const MAX_HOLD_SLOTS = 1200;
/** Slippage guard on every order: wide enough to fill through the 2-slot latency. */
const MAX_SLIPPAGE_BPS = 2000;

// ------------------------------------------------------------------ tracking

/** What the bot remembers about one coin, from its launch onward. */
interface CoinTrack {
  /** SOL per token at first sight (the launch reserves). */
  firstPrice: number;
  /** Trades seen on the coin. */
  trades: number;
  /** Cumulative SOL spent by buyers on the coin. */
  buyVolumeLamports: bigint;
  /** A buy order was already sent for this coin (one buy per coin). */
  decided: boolean;
}

/** What the bot remembers about one held coin. */
interface HeldTrack {
  /** Highest price seen since the position appeared. */
  peak: number;
  /** Slot the position first appeared. */
  sinceSlot: number;
}

/** Price of a curve in SOL per token, from its virtual reserves. */
function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken <= 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

// ------------------------------------------------------------------ strategy

const coins = new Map<string, CoinTrack>();
const held = new Map<string, HeldTrack>();

/** Fold this batch's events into the per-coin tracks. */
function foldEvents(batch: Batch): void {
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      if (!coins.has(e.mint)) {
        coins.set(e.mint, {
          firstPrice: priceOf(BigInt(e.virtual_sol_reserves), BigInt(e.virtual_token_reserves)),
          trades: 0,
          buyVolumeLamports: 0n,
          decided: false,
        });
      }
    } else if (e.event === 'TradeEvent') {
      let track = coins.get(e.mint);
      if (track === undefined) {
        track = {
          firstPrice: priceOf(BigInt(e.virtual_sol_reserves), BigInt(e.virtual_token_reserves)),
          trades: 0,
          buyVolumeLamports: 0n,
          decided: false,
        };
        coins.set(e.mint, track);
      }
      track.trades += 1;
      if (e.is_buy) track.buyVolumeLamports += BigInt(e.sol_amount);
    }
    // CompleteEvent needs no track change: the curve is done, no more orders.
  }
}

/**
 * Decide the sells for this batch: for every held coin, compare the live
 * price with the fee-inclusive entry price (cost over tokens held) and the
 * peak since entry, and sell the whole position on take-profit, stop-loss,
 * trailing give-back, or staleness. A position worth less than twice one
 * transaction fee is left for the harness to flatten.
 */
function decideSells(state: BotState): SellInput[] {
  const sells: SellInput[] = [];
  const tx = state.txFeeLamports();
  for (const [mint, holding] of state.positions) {
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete) continue;
    const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (price <= 0) continue;
    let track = held.get(mint);
    if (track === undefined) {
      track = { peak: price, sinceSlot: state.slot };
      held.set(mint, track);
    }
    if (price > track.peak) track.peak = price;
    const entryPrice = Number(holding.cost_lamports) / Number(holding.token_amount);
    if (entryPrice <= 0) continue;
    const valueLamports = BigInt(Math.floor(Number(holding.token_amount) * price));
    if (valueLamports < 2n * tx) continue;
    const upBps = Math.floor(((price - entryPrice) / entryPrice) * 10000);
    const downFromPeakBps = Math.floor(((track.peak - price) / track.peak) * 10000);
    const stale = state.slot - track.sinceSlot > MAX_HOLD_SLOTS;
    const takeProfit = upBps >= TAKE_PROFIT_BPS;
    const stopLoss = upBps <= -STOP_LOSS_BPS;
    const trailing =
      track.peak >= entryPrice * (1 + TRAIL_TRIGGER_BPS / 10000) &&
      downFromPeakBps >= TRAIL_GIVEBACK_BPS;
    if (takeProfit || stopLoss || trailing || stale) {
      sells.push({
        side: 'sell',
        mint,
        token_amount: holding.token_amount,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }
  }
  // Drop tracks for coins no longer held, so a re-buy later starts fresh.
  for (const mint of [...held.keys()]) {
    if (!state.positions.has(mint)) held.delete(mint);
  }
  return sells;
}

/**
 * Decide the buys for this batch: walk the batch's events in order and buy
 * a coin once, the first batch it shows early demand, when a slot and cash
 * are free. The buys on one coin in one reply share one size cap, so one
 * buy per coin per batch is all the cap ever allows.
 */
function decideBuys(state: BotState, batch: Batch): BuyInput[] {
  const buys: BuyInput[] = [];
  const { caps } = state.hello;
  const tx = state.txFeeLamports();
  let free = state.freeCashLamports();
  let slots = caps.max_open_positions - state.committedPositionCount();
  for (const e of batch.events) {
    if (buys.length >= caps.max_orders_per_batch) break;
    if (slots <= 0) break;
    const track = coins.get(e.mint);
    if (track === undefined || track.decided) continue;
    if (state.positions.has(e.mint)) continue;
    const curve = state.curves.get(e.mint);
    if (curve === undefined || curve.complete) continue;
    if (track.trades < MIN_TRADES) continue;
    if (track.buyVolumeLamports < MIN_BUY_VOLUME_LAMPORTS) continue;
    const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (price <= 0 || track.firstPrice <= 0) continue;
    const riseBps = Math.floor(((price - track.firstPrice) / track.firstPrice) * 10000);
    if (riseBps < ENTRY_MIN_RISE_BPS || riseBps > ENTRY_MAX_RISE_BPS) continue;
    const cap = state.maxBuyLamports(e.mint);
    if (cap < MIN_BUY_LAMPORTS) continue;
    const amount = cap < STAKE_LAMPORTS ? cap : STAKE_LAMPORTS;
    if (free < amount + tx) continue;
    track.decided = true;
    buys.push({
      side: 'buy',
      mint: e.mint,
      quote_lamports: amount,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    });
    free -= amount + tx;
    slots -= 1;
  }
  return buys;
}

await runBot({
  onBatch(state, batch) {
    foldEvents(batch);
    const sells = decideSells(state);
    const buys = decideBuys(state, batch);
    const orders: OrderInput[] = [...sells, ...buys];
    return orders;
  },
  onDone(state, done) {
    console.error(
      `done after ${state.seq + 1} batches: cash ${state.cash} lamports, ` +
        `${state.positions.size} positions left, ${coins.size} coins seen`,
    );
  },
});
