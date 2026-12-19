#!/usr/bin/env node
/*
 * DalalDesk paper portfolio: Claude's own ₹10 crore test book.
 *
 * Claude makes every decision (what to buy, how much, when to exit, where the stop sits) by writing
 * orders to site-data/paper-orders.json. This script never decides anything: it replays those orders
 * against real NSE end-of-day prices from the start date, the way a broker would have filled them,
 * and compares the result with NIFTY 50, Nifty Midcap 100 and Nifty Smallcap 100.
 *
 * Fill rules (no look-ahead: an order placed on day D can only fill from the next session):
 *   market order  → the next session's open
 *   limit buy     → the first session whose low reaches the limit, at the lower of open and limit
 *   limit sell    → the first session whose high reaches the limit, at the higher of open and limit
 *   stop-loss     → every open position carries a stop; a session whose low reaches it exits at the
 *                   stop, or at the open if the stock gaps below it
 *   costs         → costPct per side on every fill (brokerage, STT, exchange fees, slippage)
 * Prices are cash-market prices, sized as futures lots (lots × lot size). Futures basis and rollover
 * costs are ignored; idle cash earns nothing. Exposure is capped at 1× NAV (never leveraged).
 *
 * Usage: node scripts/paper.js <market.json> <paper-orders.json> <out paper.json>
 */
const fs = require('fs');
const zlib = require('zlib');
const readJSON = p => { const b = fs.readFileSync(p); return JSON.parse(p.endsWith('.gz') ? zlib.gunzipSync(b).toString() : b.toString()); };
const r2 = x => Math.round(x * 100) / 100;
function replay(M, O) {
const CAP = O.capital, COST = (O.costPct ?? 0.05) / 100;
const BENCH = { NIFTY: ['NIFTY', 'NIFTY 50'], MIDCAP: ['SECT:MIDCAP100', 'Nifty Midcap 100'], SMALLCAP: ['SECT:SMALLCAP100', 'Nifty Smallcap 100'] };

const barsOf = sym => { const s = M.series[sym]; if (!s || !s.bars) return null; const m = new Map(); s.bars.forEach(b => m.set(b[0], { o: b[1], h: b[2], l: b[3], c: b[4] })); return m; };
const cache = {}; const bar = (sym, d) => { if (!(sym in cache)) cache[sym] = barsOf(sym); return cache[sym] ? cache[sym].get(d) || null : null; };
const days = M.series.NIFTY.bars.map(b => b[0]).filter(d => d > O.start);
const baseDay = M.series.NIFTY.bars.map(b => b[0]).filter(d => d <= O.start).pop();

const pos = {};            // sym → {lots, lot, qty, avg, stop, opened, cost}
const fills = [], closed = [], nav = [], status = {};
let realized = 0, costs = 0, peak = CAP, maxDD = 0;
const orders = (O.orders || []).map(o => Object.assign({}, o));
const live = (o, d) => !status[o.id] && o.placed < d && (!o.expires || d <= o.expires);
const notional = d => Object.entries(pos).reduce((a, [s, p]) => a + p.qty * ((bar(s, d) || {}).c ?? p.last ?? p.avg), 0);
const navAt = d => CAP + realized - costs + Object.entries(pos).reduce((a, [s, p]) => a + p.qty * (((bar(s, d) || {}).c ?? p.last ?? p.avg) - p.avg), 0);

function buy(o, d, px, why) {
  const lot = o.lot || ((M.futMeta || {})[o.sym] || {}).lot; if (!lot) { status[o.id] = 'rejected: lot size unknown'; return; }
  const qty = o.lots * lot, val = qty * px, nowNav = navAt(d);
  if (notional(d) + val > nowNav * 1.0001) { status[o.id] = 'rejected: would exceed 1× NAV (no leverage)'; return; }
  const c = val * COST; costs += c;
  const p = pos[o.sym];
  if (p) { p.avg = (p.avg * p.qty + px * qty) / (p.qty + qty); p.qty += qty; p.lots += o.lots; p.cost += c; if (o.stop) p.stop = o.stop; }
  else pos[o.sym] = { lots: o.lots, lot, qty, avg: px, stop: o.stop || null, opened: d, cost: c };
  fills.push({ date: d, id: o.id, sym: o.sym, side: 'Buy', lots: o.lots, qty, price: r2(px), how: why, reason: o.reason || '' });
  status[o.id] = 'filled ' + d + ' at ' + r2(px);
}
function sell(sym, lots, d, px, why, id, reason) {
  const p = pos[sym]; if (!p) { if (id) status[id] = 'cancelled: no position'; return; }
  const n = lots === 'all' || lots >= p.lots ? p.lots : lots, qty = n * p.lot;
  const pnl = (px - p.avg) * qty, c = qty * px * COST; realized += pnl; costs += c;
  const share = qty / p.qty, entryCost = p.cost * share;
  closed.push({ sym, opened: p.opened, closed: d, lots: n, qty, entry: r2(p.avg), exit: r2(px), pnl: Math.round(pnl - c - entryCost), retPct: r2((px / p.avg - 1) * 100), how: why, reason: reason || '' });
  fills.push({ date: d, id: id || null, sym, side: 'Sell', lots: n, qty, price: r2(px), how: why, reason: reason || '' });
  p.qty -= qty; p.lots -= n; p.cost -= entryCost; if (p.lots <= 0) delete pos[sym];
  if (id) status[id] = 'filled ' + d + ' at ' + r2(px);
}

for (const d of days) {
  const act = orders.filter(o => live(o, d));
  // 1) stop changes take effect at the start of the session
  act.filter(o => o.side === 'stop').forEach(o => { if (pos[o.sym]) { pos[o.sym].stop = o.stop; status[o.id] = 'applied ' + d; } else status[o.id] = 'cancelled: no position'; });
  // 2) market orders at the open: sells first, then buys
  act.filter(o => o.side === 'sell' && o.type !== 'limit').forEach(o => { const b = bar(o.sym, d); if (b) sell(o.sym, o.lots, d, b.o, 'market at open', o.id, o.reason); });
  act.filter(o => o.side === 'buy' && o.type !== 'limit').forEach(o => { const b = bar(o.sym, d); if (b) buy(o, d, b.o, 'market at open'); });
  const heldAtOpen = new Set(Object.keys(pos));
  // 3) limit orders during the session
  act.filter(o => o.side === 'buy' && o.type === 'limit' && !status[o.id]).forEach(o => { const b = bar(o.sym, d); if (b && b.l <= o.limit) buy(o, d, Math.min(b.o, o.limit), 'limit ₹' + o.limit); });
  act.filter(o => o.side === 'sell' && o.type === 'limit' && !status[o.id]).forEach(o => { const b = bar(o.sym, d); if (b && b.h >= o.limit) sell(o.sym, o.lots, d, Math.max(b.o, o.limit), 'limit ₹' + o.limit, o.id, o.reason); });
  // 4) protective stops on positions held from the open
  for (const s of [...heldAtOpen]) { const p = pos[s], b = bar(s, d); if (!p || !b || !p.stop) continue;
    if (b.l <= p.stop) sell(s, 'all', d, b.o < p.stop ? b.o : p.stop, b.o < p.stop ? 'stop (gapped below ₹' + p.stop + ')' : 'stop ₹' + p.stop, null, 'Protective stop hit'); }
  // 5) mark to market at the close
  for (const [s, p] of Object.entries(pos)) { const b = bar(s, d); if (b) p.last = b.c; }
  const v = navAt(d); peak = Math.max(peak, v); maxDD = Math.min(maxDD, v / peak - 1);
  const row = { date: d, nav: Math.round(v), exposure: Math.round(notional(d)) };
  for (const [k, [sym]] of Object.entries(BENCH)) { const b0 = bar(sym, baseDay), b = bar(sym, d); row[k] = b0 && b ? r2((b.c / b0.c - 1) * 100) : null; }
  row.ret = r2((v / CAP - 1) * 100); nav.push(row);
}
orders.forEach(o => { if (!status[o.id]) status[o.id] = o.expires && days.length && days[days.length - 1] >= o.expires ? 'expired' : 'pending'; });

const last = days[days.length - 1] || baseDay, L = nav[nav.length - 1];
const v = L ? L.nav : CAP;
const positions = Object.entries(pos).map(([s, p]) => { const px = p.last ?? p.avg; return { sym: s, lots: p.lots, lot: p.lot, qty: p.qty, avg: r2(p.avg), last: px, value: Math.round(p.qty * px), weightPct: r2(p.qty * px / v * 100), pnl: Math.round((px - p.avg) * p.qty), retPct: r2((px / p.avg - 1) * 100), stop: p.stop, riskToStop: p.stop ? Math.round(Math.max(0, px - p.stop) * p.qty) : null, opened: p.opened }; }).sort((a, b) => b.value - a.value);
const wins = closed.filter(t => t.pnl > 0);
const out = {
  generated: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), asOf: last, start: O.start, firstSession: days[0] || null, capital: CAP, costPct: O.costPct ?? 0.05,
  benchmarks: Object.fromEntries(Object.entries(BENCH).map(([k, [, name]]) => [k, name])),
  summary: { nav: v, retPct: L ? L.ret : 0, pnl: v - CAP, NIFTY: L ? L.NIFTY : 0, MIDCAP: L ? L.MIDCAP : 0, SMALLCAP: L ? L.SMALLCAP : 0,
    maxDrawdownPct: r2(maxDD * 100), exposure: L ? L.exposure : 0, exposurePct: L ? r2(L.exposure / v * 100) : 0, cash: v - (L ? L.exposure : 0),
    openRiskToStops: positions.reduce((a, p) => a + (p.riskToStop || 0), 0), sessions: days.length, realized: Math.round(realized), costs: Math.round(costs),
    closedTrades: closed.length, winRatePct: closed.length ? r2(wins.length / closed.length * 100) : null },
  nav, positions, closed: closed.reverse(), fills: fills.reverse(),
  orders: orders.map(o => ({ id: o.id, placed: o.placed, sym: o.sym, side: o.side, lots: o.lots, type: o.type || (o.side === 'stop' ? 'stop' : 'market'), limit: o.limit ?? null, stop: o.stop ?? null, expires: o.expires || null, reason: o.reason || '', status: status[o.id] })).reverse(),
  rules: O.rules || [], log: (O.log || []).slice().reverse(), changes: O.changes || [],
};
return out;
}
module.exports = { replay, readJSON };
if (require.main === module) {
const [mPath = 'data/market.json', oPath = 'site-data/paper-orders.json', outPath = 'site-data/paper.json'] = process.argv.slice(2);
const out = replay(readJSON(mPath), readJSON(oPath));
const { summary: S } = out, v = S.nav, days = { length: S.sessions }, last = out.asOf, positions = out.positions;
fs.writeFileSync(outPath, JSON.stringify(out, null, 1));
console.log(`paper: ${days.length} sessions to ${last} · NAV ₹${(v / 1e7).toFixed(3)} Cr (${out.summary.retPct}%) · NIFTY ${out.summary.NIFTY}% · Midcap ${out.summary.MIDCAP}% · Smallcap ${out.summary.SMALLCAP}% · ${positions.length} positions · ${out.orders.filter(o => o.status === 'pending').length} pending orders`);
}
