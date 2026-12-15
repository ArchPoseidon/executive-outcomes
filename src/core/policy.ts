// Policy = committee baseline + replay of the applied amendment log. Never stored as editable settings.
// HARD limits are the committee's and the system's; no instruction by any channel can exceed them.
export interface Policy {
  maxPositionPct: number; maxHoldDays: number; maxEntriesPerDay: number; cashFloorPct: number; confidenceThreshold: number;
  blockedSectors: string[]; blockedTickers: string[]; targetPct: number; stopPct: number; dailyLossBreakerPct: number;
}
export const BASELINE: Policy = {
  maxPositionPct: 10, maxHoldDays: 3, maxEntriesPerDay: 2, cashFloorPct: 2, confidenceThreshold: 0.45,
  blockedSectors: [], blockedTickers: [], targetPct: 8, stopPct: 6, dailyLossBreakerPct: 3,
};
export const SYSTEM_CEILING_POSITION_PCT = 25;
export const FIXED = { priceFloor: 5, maxVolumeSharePct: 1, expectedMoveExhaustedPct: 5, longOnly: true };

type NumField = 'maxPositionPct' | 'maxHoldDays' | 'maxEntriesPerDay' | 'cashFloorPct' | 'confidenceThreshold' | 'targetPct' | 'stopPct' | 'dailyLossBreakerPct';
export const NUM_BOUNDS: Record<NumField, { min: number; max: number; why: string }> = {
  maxPositionPct: { min: 1, max: 10, why: "the committee's 10% per-position cap (the system's own ceiling is 25%)" },
  maxHoldDays: { min: 1, max: 3, why: "the committee's three-trading-day maximum hold" },
  maxEntriesPerDay: { min: 1, max: 5, why: 'the system limit of 5 new entries per session' },
  cashFloorPct: { min: 2, max: 50, why: "the committee's 2% cash floor (it can only be raised)" },
  confidenceThreshold: { min: 0.3, max: 0.95, why: 'the allowed confidence range 0.30–0.95' },
  targetPct: { min: 2, max: 15, why: 'the allowed profit-target range 2–15%' },
  stopPct: { min: 2, max: 10, why: 'the allowed stop range 2–10%' },
  dailyLossBreakerPct: { min: 0.5, max: 3, why: "the committee's 3% daily loss limit (it can only be tightened)" },
};
export const AMENDABLE_FIELDS = [...Object.keys(NUM_BOUNDS), 'blockedSectors', 'blockedTickers'] as const;
export const SECTORS = ['Communication Services','Consumer Discretionary','Consumer Staples','Energy','Financials','Health Care','Industrials','Information Technology','Materials','Real Estate','Utilities'];

export interface Instruction { field: string; op?: 'set' | 'add' | 'remove'; value: number | string | string[]; quote?: string }
export interface Applied { field: string; from: unknown; to: unknown; note: string }
export interface Refused { field: string; requested: unknown; reason: string; quote?: string }

const norm = (s: string) => s.trim().toLowerCase();
export function canonicalSector(s: string): string | null {
  const n = norm(s);
  const alias: Record<string, string> = { tech: 'Information Technology', technology: 'Information Technology', it: 'Information Technology', healthcare: 'Health Care', 'health care': 'Health Care', pharma: 'Health Care', banks: 'Financials', banking: 'Financials', finance: 'Financials', staples: 'Consumer Staples', discretionary: 'Consumer Discretionary', retail: 'Consumer Discretionary', telecom: 'Communication Services', media: 'Communication Services', oil: 'Energy', 'oil and gas': 'Energy', 'oil & gas': 'Energy' };
  return SECTORS.find((x) => norm(x) === n) ?? alias[n] ?? null;
}

/** Validate instructions against the closed field list and hard bounds. Pure: returns the new policy plus what was applied/refused. */
export function applyInstructions(p: Policy, ins: Instruction[]): { policy: Policy; applied: Applied[]; refused: Refused[] } {
  const policy: Policy = { ...p, blockedSectors: [...p.blockedSectors], blockedTickers: [...p.blockedTickers] };
  const applied: Applied[] = [], refused: Refused[] = [];
  for (const i of ins) {
    const f = i.field;
    if (f in NUM_BOUNDS) {
      const k = f as NumField; const b = NUM_BOUNDS[k]; const v = Number(i.value);
      if (!Number.isFinite(v)) { refused.push({ field: f, requested: i.value, reason: 'not a number', quote: i.quote }); continue; }
      if (v > b.max || v < b.min) {
        const extra = k === 'maxPositionPct' && v > SYSTEM_CEILING_POSITION_PCT ? ` and the system's own ${SYSTEM_CEILING_POSITION_PCT}% ceiling` : '';
        refused.push({ field: f, requested: v, reason: `outside ${b.min}–${b.max}: breaches ${b.why}${extra}. No instruction arriving by email can move it.`, quote: i.quote }); continue;
      }
      if (policy[k] === v) { applied.push({ field: f, from: policy[k], to: v, note: 'already in force' }); continue; }
      applied.push({ field: f, from: policy[k], to: v, note: 'applied' }); (policy as any)[k] = v;
    } else if (f === 'blockedSectors' || f === 'blockedTickers') {
      const vals = (Array.isArray(i.value) ? i.value : [String(i.value)]).map(String);
      const op = i.op ?? 'add';
      for (const raw of vals) {
        const val = f === 'blockedSectors' ? canonicalSector(raw) : raw.trim().toUpperCase();
        if (!val || (f === 'blockedTickers' && !/^[A-Z.]{1,6}$/.test(val))) { refused.push({ field: f, requested: raw, reason: f === 'blockedSectors' ? 'not a recognised sector (use the 11 GICS sectors)' : 'not a valid ticker', quote: i.quote }); continue; }
        const list = (policy as any)[f] as string[]; const before = [...list];
        if (op === 'remove') (policy as any)[f] = list.filter((x) => x !== val); else if (!list.includes(val)) list.push(val);
        applied.push({ field: f, from: before, to: [...(policy as any)[f]], note: op === 'remove' ? `unblocked ${val}` : `blocked ${val}` });
      }
    } else refused.push({ field: f, requested: i.value, reason: `"${f}" is not one of the ten amendable fields`, quote: i.quote });
  }
  return { policy, applied, refused };
}

/** Reconstruct the policy in force from the ordered amendment log (the only way policy changes). */
export function reconstruct(log: { applied: Applied[] }[]): Policy {
  const p: Policy = { ...BASELINE, blockedSectors: [], blockedTickers: [] };
  for (const a of log) for (const x of a.applied) {
    if (x.note === 'already in force') continue;
    if (Array.isArray(x.to)) (p as any)[x.field] = [...(x.to as string[])]; else (p as any)[x.field] = x.to;
  }
  return p;
}
