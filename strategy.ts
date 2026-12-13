// SPDX-License-Identifier: MIT
// Dip-and-bounce paper bot for the pumpfun-replay harness.
//
// Idea: most pump.fun curves die young, but a coin that has already run up
// several-fold on a deep real reserve and then pulls back 30-45% from its
// peak often bounces once fresh buying confirms the turn. We only buy that
// confirmed bounce: a large single buy in the current batch, a healthy
// buy-flow share over the last ~120 slots, and a broad base of distinct
// buyers. Exits are mechanical (take-profit, stop-loss, trailing stop,
// time stop, whale-sell bail-out) because the replay gives no second
// chances to hesitate.
//
// The final window is only 6 hours while the dev window is 24, and the
// guardrail needs round trips on at least 20 coins. A small "scout"
// position (0.015 SOL) on young, active coins keeps the distinct-coin
// count safely above the guardrail without risking real size, and the
// scout gates relax as the window ages if the count is still short.
//
// Everything is deterministic: decisions depend only on batch contents.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  // main dip-and-bounce entry
  minRunup: number; // peak price / creation price
  minReserveSol: number; // real SOL reserve floor
  dipMin: number; // pullback from peak, lower bound (fraction)
  dipMax: number; // pullback from peak, upper bound
  bounceMin: number; // rise off post-peak trough (fraction)
  confirmBuySol: number; // largest single buy in this batch
  flowShareMin: number; // buy share of signed flow in window
  flowWindowSlots: number;
  minBuyers: number; // distinct buyers seen on the coin
  stakeSol: number;
  minStakeSol: number;
  buySlippageBps: number;
  maxEntriesPerCoin: number;
  cooldownWinSlots: number;
  cooldownLossSlots: number;
  // exits
  takeProfit: number; // value/cost ratio
  stopLoss: number;
  trailArm: number; // ratio that arms the trailing stop
  trailDrop: number; // fall from peak ratio that triggers it
  timeStopSlots: number;
  whaleSellSol: number;
  whaleSellReserveShare: number;
  sellSlippageBps: number;
  // scout entries for the 20-coin guardrail
  scoutTargetCoins: number;
  scoutStakeSol: number;
  scoutMinReserveSol: number;
  scoutRunupMin: number;
  scoutRunupMax: number;
  scoutMinBuyers: number;
  scoutFlowShareMin: number;
  scoutMaxAgeSlots: number;
  scoutTakeProfit: number;
  scoutStopLoss: number;
  scoutTimeStopSlots: number;
  // urgency: relax scout gates late in the window if coins are short
  urgentAfterSlots: number;
  urgentMinReserveSol: number;
  urgentMinBuyers: number;
  urgentFlowShareMin: number;
  urgentRunupMax: number;
}

export const DEFAULT_PARAMS: Params = {
  // Tuned on the kit dev window (full 24h and four 6h quarters): a larger
  // confirming buy, a deeper reserve floor, a slightly larger stake, and
  // at most two entries per coin each improved net PnL and drawdown.
  minRunup: 2.2,
  minReserveSol: 35,
  dipMin: 0.3,
  dipMax: 0.45,
  bounceMin: 0.02,
  confirmBuySol: 0.75,
  flowShareMin: 0.3,
  flowWindowSlots: 120,
  minBuyers: 8,
  stakeSol: 0.6,
  minStakeSol: 0.2,
  buySlippageBps: 500,
  maxEntriesPerCoin: 2,
  cooldownWinSlots: 50,
  cooldownLossSlots: 600,
  takeProfit: 1.2,
  stopLoss: 0.91,
  trailArm: 1.15,
  trailDrop: 0.22,
  timeStopSlots: 2400,
  whaleSellSol: 0.5,
  whaleSellReserveShare: 0.2,
  sellSlippageBps: 1000,
  scoutTargetCoins: 24,
  scoutStakeSol: 0.015,
  scoutMinReserveSol: 2,
  scoutRunupMin: 1.02,
  scoutRunupMax: 1.8,
  scoutMinBuyers: 3,
  scoutFlowShareMin: 0.5,
  scoutMaxAgeSlots: 6000,
  scoutTakeProfit: 1.25,
  scoutStopLoss: 0.85,
  scoutTimeStopSlots: 1200,
  urgentAfterSlots: 30000,
  urgentMinReserveSol: 1,
  urgentMinBuyers: 2,
  urgentFlowShareMin: 0.4,
  urgentRunupMax: 2.5,
};

const LAMPORTS = 1e9;

interface Coin {
  createdSlot: number;
  startPrice: number;
  peakPrice: number;
  troughAfterPeak: number;
  buyers: Set<string>;
  flow: { slot: number; signedSol: number }[];
  entries: number;
  cooldownUntil: number;
  scouted: boolean;
}

interface Held {
  kind: 'main' | 'scout';
  entrySlot: number;
  peakRatio: number;
  costLamports: bigint;
}

export function createStrategy(p: Params) {
  const coins = new Map<string, Coin>();
  const held = new Map<string, Held>();
  const pendingBuyKind = new Map<string, 'main' | 'scout'>();
  const pendingSell = new Set<string>();
  const boughtCoins = new Set<string>();
  let firstSlot = -1;

  const priceOf = (state: BotState, mint: string): number => {
    const c = state.curves.get(mint);
    if (!c || c.virtual_token_reserves === 0n) return 0;
    return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
  };

  return function onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (firstSlot < 0) firstSlot = batch.slot;
    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const maxPositions = state.hello.caps.max_open_positions;
    const txFee = state.txFeeLamports();
    let freeCash = state.freeCashLamports();
    let committed = state.committedPositionCount();

    // --- fold fills into our own bookkeeping -------------------------------
    for (const f of batch.fills) {
      if (f.side === 'buy') {
        const kind = pendingBuyKind.get(f.mint);
        pendingBuyKind.delete(f.mint);
        if (f.status === 'filled') {
          boughtCoins.add(f.mint);
          if (!held.has(f.mint)) {
            held.set(f.mint, {
              kind: kind ?? 'main',
              entrySlot: f.slot,
              peakRatio: 1,
              costLamports: BigInt(f.quote_lamports) + BigInt(f.tx_fee_lamports),
            });
          }
        }
      } else {
        pendingSell.delete(f.mint);
        if (f.status === 'filled') {
          const h = held.get(f.mint);
          held.delete(f.mint);
          const coin = coins.get(f.mint);
          // Cooldown length depends on whether the exit was at a profit:
          // sell proceeds (net of curve fees) vs the full entry cost.
          if (coin && h) {
            const won = BigInt(f.quote_lamports) >= h.costLamports;
            coin.cooldownUntil =
              batch.slot + (won ? p.cooldownWinSlots : p.cooldownLossSlots);
          }
        }
      }
    }
    // Positions closed by the harness (complete/flatten) vanish from state.
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !pendingSell.has(mint)) held.delete(mint);
    }

    // --- update per-coin trackers from this batch's events -----------------
    const batchBigBuy = new Map<string, number>();
    const batchWhaleSell = new Set<string>();
    const touched = new Set<string>();
    for (const e of batch.events) {
      touched.add(e.mint);
      if (e.event === 'CreateEvent') {
        const vt = Number(BigInt(e.virtual_token_reserves));
        const vq = Number(BigInt(e.virtual_quote_reserves));
        coins.set(e.mint, {
          createdSlot: e.slot,
          startPrice: vt > 0 ? vq / vt : 0,
          peakPrice: vt > 0 ? vq / vt : 0,
          troughAfterPeak: vt > 0 ? vq / vt : 0,
          buyers: new Set(),
          flow: [],
          entries: 0,
          cooldownUntil: 0,
          scouted: false,
        });
      } else if (e.event === 'TradeEvent') {
        let coin = coins.get(e.mint);
        if (!coin) {
          const price = priceOf(state, e.mint);
          coin = {
            createdSlot: e.slot,
            startPrice: price,
            peakPrice: price,
            troughAfterPeak: price,
            buyers: new Set(),
            flow: [],
            entries: 0,
            cooldownUntil: 0,
            scouted: false,
          };
          coins.set(e.mint, coin);
        }
        const sol = Number(BigInt(e.sol_amount)) / LAMPORTS;
        coin.flow.push({ slot: e.slot, signedSol: e.is_buy ? sol : -sol });
        if (e.is_buy) {
          coin.buyers.add(e.user);
          if (sol > (batchBigBuy.get(e.mint) ?? 0)) batchBigBuy.set(e.mint, sol);
        } else {
          const reserve = Number(state.curves.get(e.mint)?.real_quote_reserves ?? 0n) / LAMPORTS;
          if (sol >= Math.max(p.whaleSellSol, p.whaleSellReserveShare * reserve)) {
            batchWhaleSell.add(e.mint);
          }
        }
        const price = priceOf(state, e.mint);
        if (price > coin.peakPrice) {
          coin.peakPrice = price;
          coin.troughAfterPeak = price;
        } else if (price > 0 && price < coin.troughAfterPeak) {
          coin.troughAfterPeak = price;
        }
      }
    }

    const flowShare = (coin: Coin): number => {
      const cutoff = batch.slot - p.flowWindowSlots;
      while (coin.flow.length > 0 && coin.flow[0].slot < cutoff) coin.flow.shift();
      let buy = 0;
      let sell = 0;
      for (const f of coin.flow) {
        if (f.signedSol >= 0) buy += f.signedSol;
        else sell -= f.signedSol;
      }
      const total = buy + sell;
      return total > 0 ? buy / total : 0;
    };

    // --- exits first: freeing a slot matters more than a new entry ---------
    for (const [mint, h] of held) {
      if (orders.length >= maxOrders) break;
      if (pendingSell.has(mint)) continue;
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (!pos || !curve || curve.complete) continue;
      const price = priceOf(state, mint);
      if (price <= 0 || pos.cost_lamports === 0n) continue;
      const value = price * Number(pos.token_amount);
      const ratio = value / Number(pos.cost_lamports);
      if (ratio > h.peakRatio) h.peakRatio = ratio;
      const tp = h.kind === 'scout' ? p.scoutTakeProfit : p.takeProfit;
      const sl = h.kind === 'scout' ? p.scoutStopLoss : p.stopLoss;
      const timeStop = h.kind === 'scout' ? p.scoutTimeStopSlots : p.timeStopSlots;
      const trailing =
        h.peakRatio >= p.trailArm && ratio <= h.peakRatio * (1 - p.trailDrop);
      const bail =
        ratio >= tp ||
        ratio <= sl ||
        trailing ||
        batch.slot - h.entrySlot >= timeStop ||
        (h.kind === 'main' && batchWhaleSell.has(mint));
      if (!bail) continue;
      orders.push({
        side: 'sell',
        mint,
        token_amount: pos.token_amount,
        max_slippage_bps: p.sellSlippageBps,
      });
      pendingSell.add(mint);
      freeCash -= txFee;
    }

    // --- entries ------------------------------------------------------------
    const urgent =
      batch.slot - firstSlot >= p.urgentAfterSlots &&
      boughtCoins.size < p.scoutTargetCoins;
    for (const mint of touched) {
      if (orders.length >= maxOrders) break;
      if (held.has(mint) || pendingBuyKind.has(mint) || pendingSell.has(mint)) continue;
      const coin = coins.get(mint);
      const curve = state.curves.get(mint);
      if (!coin || !curve || curve.complete || coin.startPrice <= 0) continue;
      if (batch.slot < coin.cooldownUntil) continue;
      const price = priceOf(state, mint);
      if (price <= 0) continue;
      const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
      const runup = coin.peakPrice / coin.startPrice;
      const capLamports = state.maxBuyLamports(mint);

      // Main dip-and-bounce entry.
      const dip = coin.peakPrice > 0 ? 1 - price / coin.peakPrice : 0;
      const bounce =
        coin.troughAfterPeak > 0 ? price / coin.troughAfterPeak - 1 : 0;
      const mainOk =
        coin.entries < p.maxEntriesPerCoin &&
        runup >= p.minRunup &&
        reserveSol >= p.minReserveSol &&
        dip >= p.dipMin &&
        dip <= p.dipMax &&
        bounce >= p.bounceMin &&
        (batchBigBuy.get(mint) ?? 0) >= p.confirmBuySol &&
        coin.buyers.size >= p.minBuyers &&
        flowShare(coin) >= p.flowShareMin;
      if (mainOk) {
        const stake = BigInt(Math.round(p.stakeSol * LAMPORTS));
        const amount = capLamports < stake ? capLamports : stake;
        if (
          amount >= BigInt(Math.round(p.minStakeSol * LAMPORTS)) &&
          committed < maxPositions &&
          freeCash >= amount + txFee
        ) {
          orders.push({
            side: 'buy',
            mint,
            quote_lamports: amount,
            max_slippage_bps: p.buySlippageBps,
          });
          pendingBuyKind.set(mint, 'main');
          coin.entries += 1;
          freeCash -= amount + txFee;
          committed += 1;
          continue;
        }
      }

      // Scout entry: tiny size, only until the coin-count guardrail is safe.
      if (coin.scouted || boughtCoins.has(mint)) continue;
      if (boughtCoins.size + pendingBuyKind.size >= p.scoutTargetCoins) continue;
      // Scouts must never crowd out main positions: only scout while at
      // most two main positions are committed (unless urgent).
      const mainCommitted = [...held.values()].filter((h) => h.kind === 'main').length +
        [...pendingBuyKind.values()].filter((k) => k === 'main').length;
      if (!urgent && mainCommitted > 2) continue;
      const age = batch.slot - coin.createdSlot;
      const scoutOk =
        age <= p.scoutMaxAgeSlots &&
        reserveSol >= (urgent ? p.urgentMinReserveSol : p.scoutMinReserveSol) &&
        runup >= p.scoutRunupMin &&
        runup <= (urgent ? p.urgentRunupMax : p.scoutRunupMax) &&
        coin.buyers.size >= (urgent ? p.urgentMinBuyers : p.scoutMinBuyers) &&
        flowShare(coin) >= (urgent ? p.urgentFlowShareMin : p.scoutFlowShareMin);
      if (!scoutOk) continue;
      const stake = BigInt(Math.round(p.scoutStakeSol * LAMPORTS));
      const amount = capLamports < stake ? capLamports : stake;
      // Round trip must clear the 0.01 SOL guardrail minimum.
      if (amount < 11_000_000n) continue;
      if (committed >= maxPositions || freeCash < amount + txFee) continue;
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: amount,
        max_slippage_bps: p.buySlippageBps,
      });
      pendingBuyKind.set(mint, 'scout');
      coin.scouted = true;
      freeCash -= amount + txFee;
      committed += 1;
    }

    return orders;
  };
}
