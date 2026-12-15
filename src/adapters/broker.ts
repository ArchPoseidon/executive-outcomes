import { env, useReal } from '../env.js';
import { addDays, addTradingDays, isTradingDayLocal, now } from '../clock.js';

export interface Account { equity: number; cash: number }
export interface Snap { price: number; prevClose: number; prevVolume: number; open: number | null }
export interface OrderState { id: string; status: string; filledQty: number; avgPrice: number | null; filledAt: Date | null }
export interface Broker {
  name: string;
  account(): Promise<Account>;
  marketOpen(): Promise<boolean>;
  isTradingDay(date: string): Promise<boolean>;
  tradingDayAfter(date: string, n: number): Promise<string>;
  snapshots(symbols: string[]): Promise<Map<string, Snap>>;
  avgVolume20(symbols: string[]): Promise<Map<string, number>>;
  spy(): Promise<number | null>;
  placeOrder(o: { symbol: string; side: 'buy' | 'sell'; qty: number; clientOrderId: string }): Promise<OrderState>;
  getOrder(id: string): Promise<OrderState>;
  positions(): Promise<{ symbol: string; qty: number }[]>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function http(url: string, init: RequestInit & { retries?: number } = {}) {
  let last: any;
  for (let i = 0; i <= (init.retries ?? 2); i++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
      if (res.status === 429 || res.status >= 500) { last = new Error(`${res.status} ${url}`); await sleep(800 * (i + 1)); continue; }
      if (!res.ok) throw new Error(`${res.status} ${url}: ${(await res.text()).slice(0, 300)}`);
      return res.json();
    } catch (e) { last = e; if (i === (init.retries ?? 2)) break; await sleep(500 * (i + 1)); }
  }
  throw last;
}
const toOrder = (o: any): OrderState => ({ id: o.id, status: o.status, filledQty: Number(o.filled_qty ?? 0), avgPrice: o.filled_avg_price ? Number(o.filled_avg_price) : null, filledAt: o.filled_at ? new Date(o.filled_at) : null });

export class AlpacaBroker implements Broker {
  name = 'alpaca-paper';
  private h = { 'APCA-API-KEY-ID': env.alpacaKey, 'APCA-API-SECRET-KEY': env.alpacaSecret };
  private T = (process.env.ALPACA_BASE_URL || 'https://paper-api.alpaca.markets/v2').replace(/\/+$/, '');
  private D = 'https://data.alpaca.markets/v2';
  private cal = new Map<string, boolean>();
  async account() { const a = await http(`${this.T}/account`, { headers: this.h }); return { equity: Number(a.equity), cash: Number(a.cash) }; }
  async marketOpen() { return !!(await http(`${this.T}/clock`, { headers: this.h })).is_open; }
  async isTradingDay(date: string) {
    if (!this.cal.has(date)) {
      try {
        const rows = await http(`${this.T}/calendar?start=${date}&end=${date}`, { headers: this.h });
        this.cal.set(date, rows.some((r: any) => r.date === date));
      } catch { return isTradingDayLocal(date); }
    }
    return this.cal.get(date)!;
  }
  async tradingDayAfter(date: string, n: number) {
    try {
      const rows = await http(`${this.T}/calendar?start=${addDays(date, 1)}&end=${addDays(date, 14 + n * 2)}`, { headers: this.h });
      return rows[n - 1]?.date ?? addTradingDays(date, n);
    } catch { return addTradingDays(date, n); }
  }
  private async snapChunk(chunk: string[], out: Map<string, Snap>): Promise<void> {
    if (!chunk.length) return;
    try {
      const r = await http(`${this.D}/stocks/snapshots?symbols=${encodeURIComponent(chunk.join(','))}&feed=${env.alpacaFeed}`, { headers: this.h, retries: 0 });
      for (const [s, v] of Object.entries<any>(r)) {
        const price = v.latestTrade?.p ?? v.minuteBar?.c ?? v.dailyBar?.c; const prev = v.prevDailyBar;
        if (price && prev) out.set(s, { price, prevClose: prev.c, prevVolume: prev.v, open: v.dailyBar?.o ?? null });
      }
    } catch (e) {
      if (chunk.length === 1) return;                 // one unknown/odd symbol is dropped, never allowed to sink the batch
      const mid = chunk.length >> 1; await this.snapChunk(chunk.slice(0, mid), out); await this.snapChunk(chunk.slice(mid), out);
    }
  }
  async snapshots(symbols: string[]) {
    const out = new Map<string, Snap>();
    const ok = [...new Set(symbols)].filter((s) => /^[A-Z]{1,5}(\.[A-Z])?$/.test(s));
    for (let i = 0; i < ok.length; i += 100) await this.snapChunk(ok.slice(i, i + 100), out);
    return out;
  }
  async avgVolume20(symbols: string[]) {
    const out = new Map<string, number>(); if (!symbols.length) return out;
    const start = addDays(now().toISOString().slice(0, 10), -40);
    let token = ''; const sums = new Map<string, number[]>();
    do {
      const r = await http(`${this.D}/stocks/bars?symbols=${encodeURIComponent(symbols.join(','))}&timeframe=1Day&start=${start}&limit=10000&feed=${env.alpacaFeed}${token ? `&page_token=${token}` : ''}`, { headers: this.h });
      for (const [s, bars] of Object.entries<any[]>(r.bars ?? {})) { const a = sums.get(s) ?? []; for (const b of bars) a.push(b.v); sums.set(s, a); }
      token = r.next_page_token ?? '';
    } while (token);
    for (const [s, a] of sums) { const last = a.slice(-20); if (last.length) out.set(s, last.reduce((x, y) => x + y, 0) / last.length); }
    return out;
  }
  async spy() { const m = await this.snapshots(['SPY']); return m.get('SPY')?.price ?? null; }
  async placeOrder(o: { symbol: string; side: 'buy' | 'sell'; qty: number; clientOrderId: string }) {
    const r = await http(`${this.T}/orders`, { method: 'POST', headers: { ...this.h, 'content-type': 'application/json' }, retries: 0, body: JSON.stringify({ symbol: o.symbol, side: o.side, qty: String(o.qty), type: 'market', time_in_force: 'day', client_order_id: o.clientOrderId }) });
    return toOrder(r);
  }
  async getOrder(id: string) { return toOrder(await http(`${this.T}/orders/${id}`, { headers: this.h })); }
  async positions() { return (await http(`${this.T}/positions`, { headers: this.h })).map((p: any) => ({ symbol: p.symbol, qty: Number(p.qty) })); }
}

/** Deterministic in-memory broker for demo mode and tests. Prices are a seeded walk; orders fill instantly with 9 bps slippage. */
export class FakeBroker implements Broker {
  name = 'fake-paper';
  cash = env.startingCapital; held = new Map<string, { qty: number }>(); prices = new Map<string, number>(); orders = new Map<string, OrderState>(); seq = 0; spyPx = 600;
  volumes = new Map<string, number>(); open = true;
  private base(s: string) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 9973; return 20 + (h % 400); }
  setPrice(s: string, p: number) { this.prices.set(s, p); }
  price(s: string) { if (!this.prices.has(s)) this.prices.set(s, this.base(s)); return this.prices.get(s)!; }
  async account() { let eq = this.cash; for (const [s, p] of this.held) eq += p.qty * this.price(s); return { equity: eq, cash: this.cash }; }
  async marketOpen() { return this.open; }
  async isTradingDay(d: string) { return isTradingDayLocal(d); }
  async tradingDayAfter(d: string, n: number) { return addTradingDays(d, n); }
  async snapshots(symbols: string[]) { const m = new Map<string, Snap>(); for (const s of symbols) { const p = this.price(s); m.set(s, { price: p, prevClose: p / (1 + ((this.premove.get(s) ?? 0.3) / 100)), prevVolume: this.volumes.get(s) ?? 4_000_000, open: p }); } return m; }
  premove = new Map<string, number>();
  async avgVolume20(symbols: string[]) { return new Map(symbols.map((s) => [s, this.volumes.get(s) ?? 4_000_000])); }
  async spy() { return this.spyPx; }
  async placeOrder(o: { symbol: string; side: 'buy' | 'sell'; qty: number; clientOrderId: string }) {
    const px = this.price(o.symbol) * (o.side === 'buy' ? 1.0009 : 0.9991); const cost = px * o.qty;
    if (o.side === 'buy') { if (cost > this.cash) throw new Error('insufficient cash'); this.cash -= cost; this.held.set(o.symbol, { qty: (this.held.get(o.symbol)?.qty ?? 0) + o.qty }); }
    else { const h = this.held.get(o.symbol); if (!h || h.qty < o.qty) throw new Error('insufficient position'); this.cash += cost; h.qty -= o.qty; if (h.qty === 0) this.held.delete(o.symbol); }
    const st: OrderState = { id: `fake-${++this.seq}`, status: 'filled', filledQty: o.qty, avgPrice: Math.round(px * 100) / 100, filledAt: now() };
    this.orders.set(st.id, st); return st;
  }
  async getOrder(id: string) { return this.orders.get(id)!; }
  async positions() { return [...this.held].map(([symbol, p]) => ({ symbol, qty: p.qty })); }
}

let instance: Broker | null = null;
export const getBroker = (): Broker => (instance ??= useReal.broker() ? new AlpacaBroker() : new FakeBroker());
export const setBroker = (b: Broker | null) => { instance = b; };
