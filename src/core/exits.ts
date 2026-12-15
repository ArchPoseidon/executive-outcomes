import { Policy } from './policy.js';
export interface OpenTrade { entryPrice: number; peakPrice: number | null; targetPct: number; stopPct: number; mustCloseBy: Date }
export interface ExitDecision { exit: boolean; reason?: 'target' | 'stop' | 'time' | 'trailing'; newPeak: number }
const TRAIL_ARM_FRACTION = 0.75; // trailing arms once the move reaches 75% of target
const TRAIL_GIVEBACK_PCT = 1.0;  // and sells if price gives back 1% from the peak
export function exitDecision(t: OpenTrade, price: number, now: Date): ExitDecision {
  const peak = Math.max(t.peakPrice ?? t.entryPrice, price);
  const move = (price / t.entryPrice - 1) * 100;
  const peakMove = (peak / t.entryPrice - 1) * 100;
  if (now >= t.mustCloseBy) return { exit: true, reason: 'time', newPeak: peak };
  if (move <= -t.stopPct) return { exit: true, reason: 'stop', newPeak: peak };
  if (move >= t.targetPct) return { exit: true, reason: 'target', newPeak: peak };
  if (peakMove >= t.targetPct * TRAIL_ARM_FRACTION && price <= peak * (1 - TRAIL_GIVEBACK_PCT / 100)) return { exit: true, reason: 'trailing', newPeak: peak };
  return { exit: false, newPeak: peak };
}
export const tighterHold = (p: Policy, current: Date, recomputed: Date) => (recomputed < current ? recomputed : current);
