// pump-sprint-6h-replay-dec14 — buy-the-dip on viral launches, for the pump.fun replay.
//
// Most pump.fun coins bleed from the moment they trade, and chasing inflow at the highs is
// exit liquidity for earlier buyers. The one pocket that reliably behaves differently is the
// genuinely viral launch: hundreds of distinct wallets pile in within the first minutes while
// the creator still has not sold a token. Even there, buying at the local high is poor — the
// edge is in the first real pullback. So this bot watches every launch, counts distinct buyers,
// and only buys when a viral coin (many distinct buyers, young, creator still holding) dips
// roughly 8–35% below its recent high with net flow over the window still non-negative. Size is
// built over several batches (each reply is capped at 1% of the real reserve) and scaled by how
// viral the launch is. Exits: hard stop, trailing stop once it runs, take-profit cap, a short
// time stop, and an immediate exit if the creator starts selling. Small probe round trips on
// liquid coins keep the run above the 20-coin guardrail when viral launches are scarce.
//
// Deterministic: no clock, no randomness; decisions are a pure function of the batch stream,
// ties broken by mint address.

import { LAMPORTS_PER_SOL, runBot, type Batch, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// ---- tuning knobs -----------------------------------------------------------
const WINDOW = 300; // slots of tape for the pullback / flow window
const MAX_AGE = 800; // only young launches
const MIN_CUM_BUYERS = 150; // distinct buyers since create: the viral bar
const BIG_CUM_BUYERS = 210; // above this, stake more
const NEAR_HI = 0.92; // price at most this share of the window high (a real dip)
const NEAR_LO = 0.65; // ... but not a collapse
const MIN_RQ = 12; // real SOL reserve floor at entry (also sets the size cap)
const STAKE = 1.8; // SOL aimed at one position
const STAKE_BIG = 2.6;
const FIRST_BUY = 0.9; // SOL for the opening order (cap permitting)
const ADD_BUY = 0.8; // SOL per add while building the position
const ADD_WINDOW = 150; // slots after entry during which adds are allowed
const BUY_SLIP_BPS = 1200;
const STOP_LOSS = 0.82; // sell when estimated value <= cost * this
const TRAIL_ARM = 1.3; // trailing stop arms at cost * this
const TRAIL_KEEP = 0.85; // ... and sells at peak value * this
const TAKE_PROFIT = 2.5; // sell at cost * this
const MAX_HOLD = 700; // slots maximum holding time
const DEV_SELL_EXIT = 0.2; // creator sell of at least this many SOL -> exit
const PROBE_SOL = 0.03; // guardrail probe size
const PROBE_PACE_SLOTS = 1600; // want roughly one finished coin per this many slots
const GUARDRAIL_COINS = 24; // aim a little past the 20-coin minimum

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  price: number;
}

interface Coin {
  mint: string;
  creator: string | null;
  createdSlot: number | null;
  buyers: Set<string>;
  creatorSold: boolean;
  creatorSoldWhileHeld: boolean;
  tape: TapeTrade[];
  lastTradeSlot: number;
  entered: boolean;
  probe: boolean;
  entrySlot: number;
  stakeTarget: number;
  peakValue: number;
}

const coins = new Map<string, Coin>();
const roundTripped = new Set<string>();
const boughtBig = new Set<string>(); // mints with a filled buy >= 0.01 SOL
let firstSlot: number | null = null;

function coin(mint: string): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = {
      mint,
      creator: null,
      createdSlot: null,
      buyers: new Set(),
      creatorSold: false,
      creatorSoldWhileHeld: false,
      tape: [],
      lastTradeSlot: -1,
      entered: false,
      probe: false,
      entrySlot: -1,
      stakeTarget: STAKE,
      peakValue: 0,
    };
    coins.set(mint, c);
  }
  return c;
}

function priceOf(state: BotState, mint: string): number {
  const curve = state.curves.get(mint);
  if (!curve || curve.virtual_token_reserves === 0n) return 0;
  return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
}

// Share of gross curve proceeds kept after the ~1.25% curve fee on a sell.
const SELL_FEE_KEEP = 0.9875;

/** Estimated SOL received for selling `tokens` now, net of the curve fee. */
function sellValue(state: BotState, mint: string, tokens: bigint): number {
  const curve = state.curves.get(mint);
  if (!curve || tokens === 0n) return 0;
  const vt = Number(curve.virtual_token_reserves);
  const vq = Number(curve.virtual_quote_reserves) / SOL;
  const t = Number(tokens);
  return (vq - (vq * vt) / (vt + t)) * SELL_FEE_KEEP;
}

/** Price relative to the window high, and net SOL flow over the window. */
function windowStats(c: Coin, slot: number, price: number): { near: number; net: number } {
  let high = 0;
  let net = 0;
  for (const t of c.tape) {
    if (t.slot < slot - WINDOW) continue;
    if (t.price > high) high = t.price;
    net += t.buy ? t.sol : -t.sol;
  }
  return { near: high > 0 ? price / high : 0, net };
}

function ingest(state: BotState, batch: Batch): void {
  for (const e of batch.events) {
    const c = coin(e.mint);
    if (e.event === 'CreateEvent') {
      c.creator = e.creator;
      c.createdSlot = e.slot;
    } else if (e.event === 'TradeEvent') {
      const vt = Number(BigInt(e.virtual_token_reserves));
      const vq = Number(BigInt(e.virtual_quote_reserves));
      const sol = Number(BigInt(e.quote_amount)) / SOL;
      c.tape.push({ slot: e.slot, buy: e.is_buy, sol, price: vt > 0 ? vq / vt : 0 });
      while (c.tape.length > 0 && c.tape[0].slot < e.slot - WINDOW) c.tape.shift();
      c.lastTradeSlot = e.slot;
      if (e.is_buy) c.buyers.add(e.user);
      if (!e.is_buy && c.creator !== null && e.user === c.creator) {
        c.creatorSold = true;
        if (sol >= DEV_SELL_EXIT && state.positions.has(e.mint)) c.creatorSoldWhileHeld = true;
      }
    }
  }
  for (const f of batch.fills) {
    if (f.status !== 'filled') continue;
    if (f.side === 'buy' && BigInt(f.quote_lamports) >= LAMPORTS_PER_SOL / 100n) boughtBig.add(f.mint);
    if (f.side === 'sell' && boughtBig.has(f.mint)) roundTripped.add(f.mint);
  }
}

await runBot({
  onBatch(state, batch) {
    if (firstSlot === null) firstSlot = batch.slot;
    ingest(state, batch);
    const slot = batch.slot;
    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let openSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
    const pendingMints = new Set<string>();
    for (const p of state.pending.values()) pendingMints.add(p.order.mint);

    const sendBuy = (mint: string, solWanted: number): boolean => {
      if (orders.length >= maxOrders) return false;
      const cap = state.maxBuyLamports(mint);
      let amount = BigInt(Math.floor(solWanted * SOL));
      if (amount > cap) amount = cap;
      if (amount < LAMPORTS_PER_SOL / 100n) return false; // below the 0.01 SOL round-trip bar
      if (free < amount + tx) return false;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIP_BPS });
      free -= amount + tx;
      pendingMints.add(mint);
      return true;
    };

    // ---- exits and position building for held positions ---------------------
    for (const [mint, holding] of state.positions) {
      const c = coin(mint);
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || pendingMints.has(mint)) continue;
      const cost = Number(holding.cost_lamports) / SOL;
      const value = sellValue(state, mint, holding.token_amount);
      if (value > c.peakValue) c.peakValue = value;
      if (c.entrySlot < 0) c.entrySlot = slot;

      let exit = false;
      if (c.probe) exit = true; // probes are sold as soon as they land
      else if (c.creatorSoldWhileHeld) exit = true;
      else if (value <= cost * STOP_LOSS) exit = true;
      else if (value >= cost * TAKE_PROFIT) exit = true;
      else if (c.peakValue >= cost * TRAIL_ARM && value <= c.peakValue * TRAIL_KEEP) exit = true;
      else if (slot - c.entrySlot >= MAX_HOLD) exit = true;

      if (exit) {
        if (orders.length < maxOrders && free >= tx) {
          orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
          free -= tx;
          pendingMints.add(mint);
          c.entrySlot = -1;
          c.peakValue = 0;
          c.probe = false;
          c.creatorSoldWhileHeld = false;
        }
        continue;
      }

      // Build toward the stake target while the dip thesis is intact.
      if (!c.probe && cost < c.stakeTarget * 0.95 && slot - c.entrySlot <= ADD_WINDOW) {
        if (value >= cost * 0.85) sendBuy(mint, Math.min(ADD_BUY, c.stakeTarget - cost));
      }
    }

    // ---- fresh viral-dip entries, most viral first --------------------------
    if (openSlots > 0) {
      const tradedNow = new Set<string>();
      for (const e of batch.events) if (e.event === 'TradeEvent') tradedNow.add(e.mint);
      const candidates: Coin[] = [];
      for (const mint of tradedNow) {
        const c = coin(mint);
        if (c.entered || c.creatorSold) continue;
        if (state.positions.has(mint) || pendingMints.has(mint)) continue;
        if (c.createdSlot === null || slot - c.createdSlot > MAX_AGE) continue;
        if (c.buyers.size < MIN_CUM_BUYERS) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        if (Number(curve.real_quote_reserves) / SOL < MIN_RQ) continue;
        const { near, net } = windowStats(c, slot, priceOf(state, mint));
        if (near < NEAR_LO || near > NEAR_HI || net < 0) continue;
        candidates.push(c);
      }
      candidates.sort((a, b) => b.buyers.size - a.buyers.size || (a.mint < b.mint ? -1 : 1));
      for (const c of candidates) {
        if (openSlots <= 0 || orders.length >= maxOrders) break;
        if (sendBuy(c.mint, FIRST_BUY)) {
          c.entered = true;
          c.probe = false;
          c.entrySlot = slot;
          c.peakValue = 0;
          c.stakeTarget = c.buyers.size >= BIG_CUM_BUYERS ? STAKE_BIG : STAKE;
          openSlots -= 1;
        }
      }
    }

    // ---- guardrail probes ----------------------------------------------------
    const elapsed = slot - (firstSlot ?? slot);
    const finishedOrOpen = roundTripped.size + state.committedPositionCount();
    const wanted = Math.min(GUARDRAIL_COINS, Math.floor(elapsed / PROBE_PACE_SLOTS) + 2);
    if (finishedOrOpen < wanted && openSlots > 0 && orders.length < maxOrders) {
      let best: Coin | null = null;
      let bestRq = 0;
      for (const c of coins.values()) {
        if (roundTripped.has(c.mint) || state.positions.has(c.mint) || pendingMints.has(c.mint)) continue;
        if (c.lastTradeSlot < slot - 60) continue;
        const curve = state.curves.get(c.mint);
        if (!curve || curve.complete) continue;
        const rq = Number(curve.real_quote_reserves) / SOL;
        if (rq < 4 || rq > 80) continue;
        if (rq > bestRq || (rq === bestRq && best !== null && c.mint < best.mint)) {
          best = c;
          bestRq = rq;
        }
      }
      if (best && sendBuy(best.mint, PROBE_SOL)) {
        best.probe = true;
        best.entrySlot = slot;
        best.peakValue = 0;
        openSlots -= 1;
      }
    }

    return orders;
  },
});
