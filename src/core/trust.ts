// Per-source reliability: Beta posterior updated after each closed trade; shrunk by a prior; floored at 0.15.
export const SOURCE_DEFS = [
  { key: 'sec', label: 'SEC filings', prior: 0.65 },
  { key: 'wire', label: 'Business wires', prior: 0.55 },
  { key: 'aggregator', label: 'Aggregators', prior: 0.45 },
  { key: 'macro', label: 'Macro calendar', prior: 0.6 },
] as const;
export const PRIOR_STRENGTH = 5;
export const TRUST_FLOOR = 0.15;
export const initBeta = (prior: number) => ({ alpha: prior * PRIOR_STRENGTH, beta: (1 - prior) * PRIOR_STRENGTH });
export function trustOf(alpha: number, beta: number, closedN: number): number {
  const mean = alpha / (alpha + beta);
  // Under five closed trades, additionally shrink toward the neutral 0.5 so a thin record is never shown as a confident score.
  const w = Math.min(1, closedN / 5);
  const shrunk = closedN === 0 ? mean : 0.5 * (1 - w) + mean * w;
  return Math.max(TRUST_FLOOR, Math.round(shrunk * 1000) / 1000);
}
export function updateBeta(alpha: number, beta: number, won: boolean) { return won ? { alpha: alpha + 1, beta } : { alpha, beta: beta + 1 }; }
/** Confidence a candidate needs: base threshold, raised for sources that have led the system wrong. */
export function requiredConfidence(base: number, trust: number): number {
  return Math.min(0.95, Math.max(base, base + (0.8 - trust) * 0.55));
}
