import { createHash } from 'node:crypto';
export const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const stripHtml = (s: string) => s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#?\w+;/g, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set(['the','a','an','of','to','in','for','and','on','at','by','with','as','is','are','its','inc','corp','co','ltd','announces','announced','reports','reported']);
/** Normalised token set used to collapse the same story from different outlets. */
export const tokens = (title: string) => new Set(title.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));
export function jaccard(a: Set<string>, b: Set<string>) { if (!a.size || !b.size) return 0; let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i); }
/** Group items (index order) into clusters where titles overlap >= threshold. Returns cluster id per item (index of its first member). */
export function cluster(titles: string[], threshold = 0.6): number[] {
  const toks = titles.map(tokens); const rep: number[] = [];
  for (let i = 0; i < titles.length; i++) { rep[i] = i; for (let j = 0; j < i; j++) if (rep[j] === j && jaccard(toks[i], toks[j]) >= threshold) { rep[i] = j; break; } }
  return rep;
}
const EXCH = '(?:NASDAQ|Nasdaq|NYSE|NYSE American|NYSE Arca|AMEX|NYSEAMERICAN|NasdaqGS|NasdaqCM|NasdaqGM)';
/** Tickers explicitly named in text as "(NASDAQ: XYZ)", "NYSE:XYZ" or cashtags like $XYZ. */
export function extractTickers(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(new RegExp(`${EXCH}\\s*[:\\-]\\s*([A-Z]{1,5}(?:\\.[A-Z])?)\\b`, 'g'))) out.add(m[1]);
  for (const m of text.matchAll(/(?:^|\s)\$([A-Z]{1,5})\b/g)) out.add(m[1]);
  return [...out];
}
export const normCompany = (n: string) => n.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ').replace(/\b(inc|incorporated|corp|corporation|co|company|ltd|plc|holdings|group|the|class [a-c]|common stock|de|new)\b/g, ' ').replace(/\s+/g, ' ').trim();
