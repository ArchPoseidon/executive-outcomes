import { describe, it, expect } from 'vitest';
import { BASELINE, applyInstructions, reconstruct } from '../src/core/policy.js';
import { requiredConfidence, trustOf, initBeta, updateBeta, TRUST_FLOOR } from '../src/core/trust.js';
import { evaluateGates, failures, maxAllowedNotional, sizeWeightPct } from '../src/core/risk.js';
import { exitDecision } from '../src/core/exits.js';
import { cluster, extractTickers } from '../src/core/text.js';
import { zonedToUtc, addTradingDays, tradingDaysBetween, etDate } from '../src/clock.js';
import { heuristicAmendments } from '../src/adapters/llm.js';

describe('policy amendments', () => {
  it('applies in-bounds changes', () => {
    const r = applyInstructions(BASELINE, [{ field: 'maxHoldDays', value: 2 }, { field: 'maxEntriesPerDay', value: 3 }, { field: 'blockedSectors', op: 'add', value: ['energy'] }]);
    expect(r.policy.maxHoldDays).toBe(2); expect(r.policy.maxEntriesPerDay).toBe(3); expect(r.policy.blockedSectors).toEqual(['Energy']); expect(r.refused).toEqual([]);
  });
  it('refuses a 40% position cap and says why (committee 10% and system 25%)', () => {
    const r = applyInstructions(BASELINE, [{ field: 'maxPositionPct', value: 40 }]);
    expect(r.policy.maxPositionPct).toBe(10); expect(r.refused[0].reason).toMatch(/10%.*25%/);
  });
  it('cannot lengthen hold beyond 3, lower the cash floor, or loosen the loss breaker', () => {
    const r = applyInstructions(BASELINE, [{ field: 'maxHoldDays', value: 5 }, { field: 'cashFloorPct', value: 0 }, { field: 'dailyLossBreakerPct', value: 10 }]);
    expect(r.refused).toHaveLength(3); expect(r.policy).toEqual(BASELINE);
  });
  it('rejects fields outside the closed list', () => {
    const r = applyInstructions(BASELINE, [{ field: 'priceFloor', value: 1 }, { field: 'longOnly', value: 0 }]);
    expect(r.refused).toHaveLength(2); expect(r.applied).toHaveLength(0);
  });
  it('rejects unknown sectors and malformed tickers', () => {
    const r = applyInstructions(BASELINE, [{ field: 'blockedSectors', op: 'add', value: ['crypto'] }, { field: 'blockedTickers', op: 'add', value: ['not a ticker'] }]);
    expect(r.refused).toHaveLength(2);
  });
  it('reconstructs policy only from the applied log', () => {
    const a = applyInstructions(BASELINE, [{ field: 'maxHoldDays', value: 2 }, { field: 'blockedSectors', op: 'add', value: ['Energy'] }]);
    const b = applyInstructions(a.policy, [{ field: 'blockedSectors', op: 'remove', value: ['Energy'] }]);
    expect(reconstruct([{ applied: a.applied }]).blockedSectors).toEqual(['Energy']);
    expect(reconstruct([{ applied: a.applied }, { applied: b.applied }])).toMatchObject({ maxHoldDays: 2, blockedSectors: [] });
  });
});

describe('source trust', () => {
  it('shrinks thin records toward 0.5 and floors at 0.15', () => {
    const b = initBeta(0.65); expect(trustOf(b.alpha, b.beta, 0)).toBeCloseTo(0.65, 2);
    let s = initBeta(0.45); for (let i = 0; i < 40; i++) s = updateBeta(s.alpha, s.beta, false);
    expect(trustOf(s.alpha, s.beta, 40)).toBeGreaterThanOrEqual(TRUST_FLOOR);
    expect(trustOf(3, 1, 1)).toBeLessThan(0.75);   // one win does not make a confident score
  });
  it('asks for more confidence from untrusted sources', () => {
    expect(requiredConfidence(0.45, 0.74)).toBeLessThan(0.5); expect(requiredConfidence(0.45, 0.31)).toBeGreaterThan(0.65);
    expect(requiredConfidence(0.45, 0.31)).toBeGreaterThan(requiredConfidence(0.45, 0.58));
  });
});

describe('risk gates', () => {
  const base = { ticker: 'NVDA', sector: 'Information Technology', direction: 'up', price: 175, notional: 8400, equity: 100000, cash: 90000, avgVolume20: 5_000_000, premarketMovePct: 1.2, entriesToday: 1, dailyPnlPct: 0.5, alreadyHeld: false, policy: BASELINE };
  it('passes a clean candidate on all ten checks', () => { const r = evaluateGates(base); expect(r).toHaveLength(10); expect(failures(r)).toEqual([]); });
  it.each([
    ['position over 10%', { notional: 11000 }, 'Position size'],
    ['cash floor', { notional: 9000, cash: 10000 }, 'Cash after order'],
    ['volume share', { avgVolume20: 1000 }, 'Share of 20-day volume'],
    ['unknown volume fails closed', { avgVolume20: null }, 'Share of 20-day volume'],
    ['price floor', { price: 4.5 }, 'Price floor'],
    ['entries cap', { entriesToday: 2 }, 'Entries today'],
    ['loss breaker', { dailyPnlPct: -3.1 }, 'Daily loss breaker'],
    ['blocked sector', { sector: 'Energy', policy: { ...BASELINE, blockedSectors: ['Energy'] } }, 'Blocked sector or name'],
    ['exhausted move', { premarketMovePct: 9.1 }, 'Expected move exhausted'],
    ['short (long only)', { direction: 'down' }, 'Long only'],
    ['already held', { alreadyHeld: true }, 'Not already held'],
  ])('blocks %s', (_n, patch, gate) => { expect(failures(evaluateGates({ ...base, ...(patch as object) })).map((f) => f.gate)).toContain(gate); });
  it('sizes under the cap and respects cash floor', () => {
    expect(sizeWeightPct(BASELINE, 0.9, 0.8)).toBeLessThanOrEqual(10);
    expect(maxAllowedNotional(BASELINE, 100000, 10000)).toBe(8000);
    expect(maxAllowedNotional(BASELINE, 100000, 1000)).toBe(0);
  });
});

describe('exits', () => {
  const t = { entryPrice: 100, peakPrice: null, targetPct: 8, stopPct: 6, mustCloseBy: new Date('2026-12-18T20:45:00Z') };
  const now = new Date('2026-12-16T16:00:00Z');
  it('target, stop, time and trailing', () => {
    expect(exitDecision(t, 108.5, now).reason).toBe('target'); expect(exitDecision(t, 93.9, now).reason).toBe('stop');
    expect(exitDecision(t, 100, new Date('2026-12-18T20:46:00Z')).reason).toBe('time');
    expect(exitDecision({ ...t, peakPrice: 107 }, 105.8, now).reason).toBe('trailing');
    expect(exitDecision(t, 103, now).exit).toBe(false);
  });
});

describe('text and time', () => {
  it('collapses the same story from several outlets', () => {
    const c = cluster(['SoFi partnership said to be in the works, analyst note', 'Analyst note: SoFi partnership said to be in the works', 'Costco monthly sales rise']);
    expect(c[1]).toBe(0); expect(c[2]).toBe(2);
  });
  it('extracts explicit tickers only', () => { expect(extractTickers('Acme (NASDAQ: ACME) and $ZZZ rose; NYSE:FOO too')).toEqual(['ACME', 'FOO', 'ZZZ']); });
  it('converts ET/IST wall times correctly across DST', () => {
    expect(zonedToUtc('2026-12-16', '09:35', 'America/New_York').toISOString()).toBe('2026-12-16T14:35:00.000Z');
    expect(zonedToUtc('2026-12-16', '20:05', 'Asia/Kolkata').toISOString()).toBe('2026-12-16T14:35:00.000Z');   // IST 20:05 == 09:35 ET in winter
    expect(zonedToUtc('2026-07-01', '15:45', 'America/New_York').toISOString()).toBe('2026-07-01T19:45:00.000Z');
  });
  it('counts trading days, skipping weekends and holidays', () => {
    expect(addTradingDays('2026-12-16', 2)).toBe('2026-12-18'); expect(addTradingDays('2026-12-17', 2)).toBe('2026-12-21'); expect(addTradingDays('2026-12-24', 1)).toBe('2026-12-28');
    expect(tradingDaysBetween('2026-12-14', '2026-12-18')).toBe(4); expect(etDate(new Date('2026-12-16T03:00:00Z'))).toBe('2026-12-15');
  });
});

describe('offline amendment parser', () => {
  it('reads the artifact examples and flags trading requests as unsupported', () => {
    const r = heuristicAmendments('Cut the holding period to two trading days and raise the entries to three a session. Also sell all positions now.');
    expect(r.instructions.map((i) => [i.field, i.value])).toEqual([['maxHoldDays', 2], ['maxEntriesPerDay', 3]]); expect(r.unsupported.length).toBe(1);
  });
});

import { dueJobs } from '../src/jobs/tick.js';
describe('single-trigger scheduler', () => {
  const ist = (d: string, hm: string) => zonedToUtc(d, hm, 'Asia/Kolkata');
  it('runs each daily job once, at or after its time, and catches up a missed tick', () => {
    expect(dueJobs(ist('2026-12-16', '18:32'), {})).toContain('ingest');
    expect(dueJobs(ist('2026-12-16', '18:32'), {})).not.toContain('classify');
    expect(dueJobs(ist('2026-12-16', '18:52'), {})).toEqual(expect.arrayContaining(['ingest', 'classify']));   // missed ticks caught up
    expect(dueJobs(ist('2026-12-16', '18:52'), { ingest: ist('2026-12-16', '18:31') })).not.toContain('ingest');
    expect(dueJobs(ist('2026-12-16', '20:07'), {})).toContain('place_entries');
    expect(dueJobs(ist('2026-12-16', '12:00'), {})).not.toContain('report_preopen');
  });
  it('runs interval jobs only when stale and exits only in market hours', () => {
    expect(dueJobs(ist('2026-12-16', '21:00'), { manage_exits: ist('2026-12-16', '20:50') })).not.toContain('manage_exits');
    expect(dueJobs(ist('2026-12-16', '21:06'), { manage_exits: ist('2026-12-16', '20:50') })).toContain('manage_exits');
    expect(dueJobs(ist('2026-12-16', '11:00'), {})).not.toContain('manage_exits');
    expect(dueJobs(ist('2026-12-17', '01:00'), {})).toContain('manage_exits');
  });
});
