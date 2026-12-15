import { FIXED, Policy, SYSTEM_CEILING_POSITION_PCT } from './policy.js';

export interface GateInput {
  ticker: string; sector: string | null; direction: string; price: number; notional: number; equity: number; cash: number;
  avgVolume20: number | null; premarketMovePct: number | null; entriesToday: number; dailyPnlPct: number; alreadyHeld: boolean;
  policy: Policy;
}
export interface GateResult { gate: string; pass: boolean; observed: string; limit: string; resizable?: boolean }

const pct = (x: number, d = 1) => `${x.toFixed(d)}%`;
/** Nine deterministic gates, all evaluated (none short-circuits) so every failure is recorded. */
export function evaluateGates(g: GateInput): GateResult[] {
  const p = g.policy; const weight = (g.notional / g.equity) * 100;
  const cashAfter = ((g.cash - g.notional) / g.equity) * 100;
  const shares = g.price > 0 ? g.notional / g.price : 0;
  const volShare = g.avgVolume20 && g.avgVolume20 > 0 ? (shares / g.avgVolume20) * 100 : null;
  const cap = Math.min(p.maxPositionPct, SYSTEM_CEILING_POSITION_PCT);
  return [
    { gate: 'Long only', pass: g.direction === 'up', observed: g.direction, limit: 'up' },
    { gate: 'Position size', pass: weight <= cap + 1e-9, observed: pct(weight), limit: pct(cap), resizable: true },
    { gate: 'Cash after order', pass: cashAfter >= p.cashFloorPct, observed: pct(cashAfter), limit: pct(p.cashFloorPct), resizable: true },
    { gate: 'Share of 20-day volume', pass: volShare !== null && volShare <= FIXED.maxVolumeSharePct, observed: volShare === null ? 'unknown' : pct(volShare, 2), limit: pct(FIXED.maxVolumeSharePct, 2) },
    { gate: 'Price floor', pass: g.price >= FIXED.priceFloor, observed: `$${g.price.toFixed(2)}`, limit: `$${FIXED.priceFloor.toFixed(2)}` },
    { gate: 'Entries today', pass: g.entriesToday < p.maxEntriesPerDay, observed: String(g.entriesToday), limit: String(p.maxEntriesPerDay) },
    { gate: 'Daily loss breaker', pass: g.dailyPnlPct > -p.dailyLossBreakerPct, observed: `${g.dailyPnlPct >= 0 ? '+' : ''}${g.dailyPnlPct.toFixed(2)}%`, limit: `−${p.dailyLossBreakerPct.toFixed(2)}%` },
    { gate: 'Blocked sector or name', pass: !(g.sector && p.blockedSectors.includes(g.sector)) && !p.blockedTickers.includes(g.ticker), observed: g.sector ?? 'unknown', limit: p.blockedSectors.concat(p.blockedTickers).join(', ') || 'none' },
    { gate: 'Expected move exhausted', pass: g.premarketMovePct === null || g.premarketMovePct < FIXED.expectedMoveExhaustedPct, observed: g.premarketMovePct === null ? 'no quote' : `${g.premarketMovePct >= 0 ? '+' : ''}${g.premarketMovePct.toFixed(1)}%`, limit: `+${FIXED.expectedMoveExhaustedPct.toFixed(1)}%` },
    { gate: 'Not already held', pass: !g.alreadyHeld, observed: g.alreadyHeld ? 'held' : 'flat', limit: 'flat' },
  ];
}
export const failures = (r: GateResult[]) => r.filter((x) => !x.pass);

/** Weight (percent of equity) for a candidate: scales with blended confidence/trust, never above the position cap. */
export function sizeWeightPct(policy: Policy, confidence: number, trust: number): number {
  const eff = confidence * 0.5 + trust * 0.5;
  const w = policy.maxPositionPct * 0.9 * (0.7 + 0.3 * Math.min(1, eff));
  return Math.round(Math.min(w, policy.maxPositionPct) * 10) / 10;
}
/** Largest notional that satisfies position cap and cash floor. */
export function maxAllowedNotional(policy: Policy, equity: number, cash: number): number {
  const byPos = (Math.min(policy.maxPositionPct, SYSTEM_CEILING_POSITION_PCT) / 100) * equity;
  const byCash = cash - (policy.cashFloorPct / 100) * equity;
  return Math.max(0, Math.min(byPos, byCash));
}
