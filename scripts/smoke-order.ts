// npm run smoke:order -- --yes   Buys then sells 1 share of SPY on the PAPER account to prove order placement and fills. Market hours only.
import 'dotenv/config';
import { getBroker } from '../src/adapters/broker.js';
import { useReal } from '../src/env.js';
if (!useReal.broker()) { console.log('Alpaca keys not set'); process.exit(1); }
if (!process.argv.includes('--yes')) { console.log('Dry run. Add --yes to place a 1-share paper buy and sell of SPY.'); process.exit(0); }
const b = getBroker(); if (!(await b.marketOpen())) { console.log('Market is closed; run during US hours.'); process.exit(1); }
const id = Date.now();
const buy = await b.placeOrder({ symbol: 'SPY', side: 'buy', qty: 1, clientOrderId: `smoke-${id}-b` });
await new Promise((r) => setTimeout(r, 4000)); const bf = await b.getOrder(buy.id); console.log('buy', bf.status, bf.avgPrice);
const sell = await b.placeOrder({ symbol: 'SPY', side: 'sell', qty: 1, clientOrderId: `smoke-${id}-s` });
await new Promise((r) => setTimeout(r, 4000)); const sf = await b.getOrder(sell.id); console.log('sell', sf.status, sf.avgPrice);
