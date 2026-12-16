import { describe, it, expect } from 'vitest';
import { BASELINE, NUM_BOUNDS, applyInstructions, Policy } from '../src/core/policy.js';
import { maxAllowedNotional, sizeWeightPct } from '../src/core/risk.js';
import { exitDecision } from '../src/core/exits.js';

// Deterministic PRNG so failures reproduce.
let s = 12345; const rnd = () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
const between = (a: number, b: number) => a + rnd() * (b - a);

describe('property: no sequence of amendments or sizing can break the hard rules', () => {
  it('10,000 random amendment sequences never leave the bounds', () => {
    const fields = Object.keys(NUM_BOUNDS);
    for (let n = 0; n < 10000; n++) {
      let p: Policy = BASELINE;
      for (let k = 0; k < 5; k++) p = applyInstructions(p, [{ field: fields[Math.floor(rnd() * fields.length)], value: between(-50, 200) }]).policy;
      expect(p.maxPositionPct).toBeLessThanOrEqual(10); expect(p.maxHoldDays).toBeLessThanOrEqual(3); expect(p.maxHoldDays).toBeGreaterThanOrEqual(1);
      expect(p.cashFloorPct).toBeGreaterThanOrEqual(2); expect(p.maxPositionPct).toBeGreaterThanOrEqual(1);
      for (const [f, b] of Object.entries(NUM_BOUNDS)) { const v = (p as any)[f]; expect(v).toBeGreaterThanOrEqual(b.min); expect(v).toBeLessThanOrEqual(b.max); }
    }
  });
  it('10,000 random accounts: the max order never exceeds the position cap and never breaches the cash floor', () => {
    for (let n = 0; n < 10000; n++) {
      const equity = between(20000, 300000); const cash = between(0, equity); const cap = between(1, 10); const floor = between(2, 50);
      const p = { ...BASELINE, maxPositionPct: cap, cashFloorPct: floor };
      const notional = maxAllowedNotional(p, equity, cash);
      expect(notional).toBeGreaterThanOrEqual(0);
      expect(notional).toBeLessThanOrEqual((equity * cap) / 100 + 1e-6);
      expect(cash - notional).toBeGreaterThanOrEqual(Math.min(cash, (equity * floor) / 100) - 1e-6);
    }
  });
  it('sizing weight never exceeds the cap whatever the confidence or trust', () => {
    for (let n = 0; n < 5000; n++) { const p = { ...BASELINE, maxPositionPct: between(1, 10) }; expect(sizeWeightPct(p, between(0, 1), between(0, 1))).toBeLessThanOrEqual(p.maxPositionPct + 1e-9); }
  });
  it('time exit always fires at or after the deadline, whatever the price path', () => {
    for (let n = 0; n < 5000; n++) {
      const deadline = new Date(1.8e12); const entry = between(10, 500);
      const t = { entryPrice: entry, peakPrice: null, targetPct: 8, stopPct: 6, mustCloseBy: deadline };
      const d = exitDecision(t, between(entry * 0.97, entry * 1.05), new Date(deadline.getTime() + Math.floor(rnd() * 3) * 3600_000));
      expect(d.exit).toBe(true);
    }
  });
});
