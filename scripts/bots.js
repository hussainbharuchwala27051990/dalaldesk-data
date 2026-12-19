#!/usr/bin/env node
/*
 * DalalDesk strategy bots: one ₹10 crore paper portfolio per strategy, run with no human or AI judgment.
 *
 * Each evening, after market.json and focus.json are built, every bot looks only at data up to that
 * session's close and writes its orders for the next session into site-data/bot-<id>-orders.json (results: bot-<id>.json, bots.json).
 * scripts/paper.js then replays all orders against real NSE prices (next-session fills, stops, 0.05% costs
 * per side, never leveraged), exactly as for Claude's own test portfolio, so every portfolio is scored
 * the same way against NIFTY 50, Nifty Midcap 100 and Nifty Smallcap 100.
 *
 * Re-running on the same session does nothing new (orders are keyed to the session date).
 * Usage: node scripts/bots.js <data dir with market.json and focus.json> <site-data dir>
 */
const fs = require('fs');
const path = require('path');
const DD = require(path.join(__dirname, 'engine.js'));
const { replay, readJSON } = require(path.join(__dirname, 'paper.js'));

const [dataDir = 'data', siteDir = 'site-data'] = process.argv.slice(2);
const M = fs.existsSync(path.join(dataDir, 'market.json')) ? readJSON(path.join(dataDir, 'market.json')) : readJSON(path.join(dataDir, 'market.json.gz'));
const F = readJSON(path.join(dataDir, 'focus.json'));
const R = DD.fromMarket(M);
const asOf = F.asOf;
const START = process.env.BOT_START || '2026-12-18', CAPITAL = 1e8;
const outDir = siteDir;   // flat files (site-data/bot-<id>.json) so the phone app build copies them
const r2 = DD.r2, tick = DD.tick;

// Universe: liquid F&O stocks with a health card for this session and a known lot size.
const universe = Object.keys(F.stocks).filter(s => { const c = F.stocks[s]; const d = R.data[s];
  return c && c.fut && c.fut.lot && (c.fut.turnoverCr ?? 0) >= 100 && !c.banned && d && d.bars.length >= 200 && d.bars[d.bars.length - 1].t === asOf; });
const indOf = s => R.data[s].ind || (R.data[s].ind = DD.computeInd(R.data[s].bars));
const scoreOf = (() => { const m = new Map(); return s => { if (!m.has(s)) m.set(s, DD.score(s, R.data, R.indexSym).score); return m.get(s); }; })();
const lastI = s => R.data[s].bars.length - 1;
const closeOf = s => R.data[s].bars[lastI(s)].c;

function lotsFor(sym, nav, riskPct, stop, maxPct) {
  const c = closeOf(sym), lot = F.stocks[sym].fut.lot; if (!(c > stop)) return 0;
  const qty = Math.min(nav * riskPct / (c - stop), nav * maxPct / c);
  return Math.max(0, Math.floor(qty / lot));
}

// ---------- strategy definitions ----------
const INDICATOR_RULES = (k) => [
  `Entry: ${DD.STRATS[k].desc}`,
  'Universe: liquid F&O stocks (futures turnover ≥ ₹100 Cr a day), not in the ban list. When several signal on the same day, the strongest composite score goes first.',
  'Size: each position risks 1% of the portfolio to a stop 2 ATR below the signal close, and no position exceeds 10% of the portfolio. At most 10 positions; never leveraged.',
  'Exit: the strategy’s exit rule (sold at the next open) or the stop. No market-regime filter: this tests the indicator as originally built.',
  'Fills, costs and benchmarks are identical to Claude’s test portfolio.',
];
const BOTS = [
  { id: 'focus-rules', name: 'Focus rules (technicals only)', group: 'Focus',
    desc: 'The Focus book’s technical rules with no fundamental check: buys shortlisted leaders, exits when the health card turns red.',
    rules: ['Entry: names on the Focus shortlist (sustained momentum leaders near their highs, liquid futures), best rank first, not red, only when the market regime allows new entries.',
      'Size: each position risks 1.5% of the portfolio to its initial stop, max 15% in one name, at most 8 positions. Total exposure stays within the regime cap (strong 1×, neutral 0.75×, weak 0.4×, very weak 0.2×).',
      'Exit: health card red (momentum dried up or trend broken), or the stop. The stop is raised each evening to the trailing stop (3 ATR below the 20-day high close) and never lowered.',
      'This is the control group for Claude’s portfolio: same rules, minus the fundamental review. No sector limit (the data has no sector map).'],
    decide: focusRules },
  { id: 'momentum-top10', name: 'Momentum top 10 (weekly)', group: 'Momentum',
    desc: 'Pure relative strength: holds the 10 F&O stocks with the best 3-month return, rebalanced weekly.',
    rules: ['Every 5 sessions: rank all liquid F&O stocks by 3-month return. Sell holdings that fall out of the top 20; buy the best-ranked names until 10 are held.',
      'Size: equal weight, 10% of the portfolio each, scaled down by the regime cap (strong 1×, neutral 0.75×, weak 0.4×, very weak 0.2×). No stop-losses: the weekly rank does the exiting.',
      'A classic momentum portfolio, close to how momentum index funds work.'],
    decide: momentumTop },
  ...Object.keys(DD.STRATS).map(k => ({ id: 'ind-' + k, name: DD.STRATS[k].name, group: DD.STRATS[k].kind, desc: DD.STRATS[k].desc, rules: INDICATOR_RULES(k), decide: (st, add) => indicator(k, st, add) })),
];

// ---------- decision functions: st = replay state, add(order) ----------
function heldAndPending(st) {
  const held = new Map(st.positions.map(p => [p.sym, p]));
  const pend = st.orders.filter(o => o.status === 'pending');
  const pendBuy = pend.filter(o => o.side === 'buy');
  const pendingBuyValue = pendBuy.reduce((a, o) => a + (o.lots * (o.lot || F.stocks[o.sym]?.fut.lot || 0)) * (o.limit || (R.data[o.sym] ? closeOf(o.sym) : 0)), 0);
  return { held, pend, pendBuy, pendingBuyValue };
}

function indicator(k, st, add) {
  const S = DD.STRATS[k], nav = st.summary.nav; const { held, pendBuy, pendingBuyValue } = heldAndPending(st);
  let exposure = st.summary.exposure + pendingBuyValue;
  for (const [sym] of held) { if (!R.data[sym]) continue; const i = lastI(sym); if (R.data[sym].bars[i].t === asOf && S.exit(indOf(sym), i)) add({ sym, side: 'sell', lots: 'all', type: 'market', reason: 'Exit rule triggered at the ' + asOf + ' close.' }); }
  const sells = new Set(); // positions being sold free a slot next session
  let slots = 10 - held.size - pendBuy.length;
  const cands = universe.filter(s => !held.has(s) && !pendBuy.some(o => o.sym === s)).filter(s => { const i = lastI(s); return i > 200 && S.entry(indOf(s), i); }).sort((a, b) => scoreOf(b) - scoreOf(a));
  for (const s of cands) { if (slots <= 0) break;
    const i = lastI(s), atr = indOf(s).atr[i]; if (!atr) continue; const stop = tick(closeOf(s) - 2 * atr);
    const lots = lotsFor(s, nav, 0.01, stop, 0.10); if (!lots) continue; const val = lots * F.stocks[s].fut.lot * closeOf(s);
    if (exposure + val > nav) continue; exposure += val; slots--;
    add({ sym: s, side: 'buy', lots, lot: F.stocks[s].fut.lot, type: 'market', stop, reason: `Signal at the ${asOf} close (score ${scoreOf(s)}); stop 2 ATR below at ₹${stop}.` }); }
  return sells;
}

function focusRules(st, add) {
  const nav = st.summary.nav, cap = F.market.maxExposureX ?? 1; const { held, pendBuy, pendingBuyValue } = heldAndPending(st);
  let exposure = st.summary.exposure;
  const leaving = new Set();
  for (const [sym, p] of held) { const c = F.stocks[sym];
    if (!c) { add({ sym, side: 'sell', lots: 'all', type: 'market', reason: 'No longer in the F&O data.' }); leaving.add(sym); continue; }
    if (c.health === 'red') { add({ sym, side: 'sell', lots: 'all', type: 'market', reason: 'Health turned red: ' + ((c.reasons.red || [])[0] || 'trend broken') }); leaving.add(sym); exposure -= p.value; continue; }
    if (c.trailStop && (!p.stop || c.trailStop > p.stop) && c.trailStop < c.close) add({ sym, side: 'stop', stop: c.trailStop, reason: 'Raise the stop to the trailing stop.' }); }
  // regime trim: weakest rank first
  const keep = [...held.values()].filter(p => !leaving.has(p.sym)).sort((a, b) => (F.stocks[b.sym]?.rank ?? 999) - (F.stocks[a.sym]?.rank ?? 999));
  while (exposure > cap * nav * 1.02 && keep.length) { const p = keep.shift(); add({ sym: p.sym, side: 'sell', lots: 'all', type: 'market', reason: `Market regime ${F.market.label}: cut exposure to ${cap}× capital, weakest rank first.` }); exposure -= p.value; leaving.add(p.sym); }
  if (!F.market.newEntriesAllowed) return;
  exposure += pendingBuyValue;
  let slots = 8 - (held.size - leaving.size) - pendBuy.length;
  for (const s of F.shortlist) { if (slots <= 0) break; const c = F.stocks[s];
    if (!c || c.health === 'red' || held.has(s) || pendBuy.some(o => o.sym === s) || !universe.includes(s)) continue;
    const lots = lotsFor(s, nav, 0.015, c.initialStop, 0.15); if (!lots) continue; const val = lots * c.fut.lot * c.close;
    if (exposure + val > cap * nav) continue; exposure += val; slots--;
    add({ sym: s, side: 'buy', lots, lot: c.fut.lot, type: 'market', stop: c.initialStop, reason: `Shortlist rank ${c.rank}, health ${c.health}; stop ₹${c.initialStop}.` }); }
}

function momentumTop(st, add, O) {
  const nav = st.summary.nav, cap = F.market.maxExposureX ?? 1; const { held, pendBuy } = heldAndPending(st);
  const lastReb = (O.log || []).filter(l => /^Rebalance/.test(l.title || '')).map(l => l.date).pop();
  const sessionsSince = lastReb ? M.series.NIFTY.bars.filter(b => b[0] > lastReb && b[0] <= asOf).length : Infinity;
  if (sessionsSince < 5) return false;
  const ranked = universe.filter(s => F.stocks[s].rank).sort((a, b) => F.stocks[a].rank - F.stocks[b].rank);
  const rankOf = s => F.stocks[s]?.rank ?? 999;
  let count = held.size + pendBuy.length;
  for (const [sym] of held) if (rankOf(sym) > 20) { add({ sym, side: 'sell', lots: 'all', type: 'market', reason: `Rank ${rankOf(sym)}: out of the top 20.` }); count--; }
  for (const s of ranked) { if (count >= 10) break; if (held.has(s) || pendBuy.some(o => o.sym === s)) continue;
    const c = F.stocks[s], lots = Math.floor(0.10 * cap * nav / (c.close * c.fut.lot)); if (!lots) continue;
    add({ sym: s, side: 'buy', lots, lot: c.fut.lot, type: 'market', reason: `Rank ${c.rank} by 3-month return (${c.ret3m}%).` }); count++; }
  return true;
}

// ---------- run every bot ----------
const index = { generated: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), asOf, start: START, capital: CAPITAL, strategies: [] };
const slim = o => ({ ...o, nav: o.nav, fills: o.fills.slice(0, 80), orders: o.orders.slice(0, 80), closed: o.closed.slice(0, 80) });
for (const b of BOTS) {
  const oPath = path.join(outDir, 'bot-' + b.id + '-orders.json');
  const O = fs.existsSync(oPath) ? JSON.parse(fs.readFileSync(oPath, 'utf8')) : { capital: CAPITAL, start: START, costPct: 0.05, orders: [], log: [] };
  O.name = b.name; O.rules = b.rules; O.changes = O.changes || [];
  const already = O.orders.some(o => o.placed === asOf) || (O.log || []).some(l => l.date === asOf);
  if (!already && asOf >= START) {
    const st = replay(M, O); let n = 0; const made = [];
    const add = o => { n++; const ord = Object.assign({ id: `${asOf}-${String(n).padStart(2, '0')}`, placed: asOf }, o); O.orders.push(ord); made.push(ord); };
    const reb = b.decide(st, add, O);
    if (made.length || reb === true) { O.log = O.log || [];
      O.log.push({ date: asOf, title: b.id === 'momentum-top10' ? 'Rebalance' : 'Orders', text: made.length ? made.map(o => `${o.side === 'stop' ? 'Stop' : o.side === 'buy' ? 'Buy' : 'Sell'} ${o.sym}${o.lots ? ' ' + o.lots + (o.lots === 'all' ? '' : ' lots') : ''}${o.stop && o.side !== 'stop' ? ', stop ₹' + o.stop : o.side === 'stop' ? ' to ₹' + o.stop : ''}`).join('; ') + '.' : 'No changes.' }); }
    fs.writeFileSync(oPath, JSON.stringify(O, null, 1));
  }
  const out = replay(M, O); out.id = b.id; out.name = b.name; out.desc = b.desc; out.group = b.group;
  fs.writeFileSync(path.join(outDir, 'bot-' + b.id + '.json'), JSON.stringify(slim(out)));
  index.strategies.push({ id: b.id, name: b.name, group: b.group, desc: b.desc, summary: out.summary, positions: out.positions.length, pending: out.orders.filter(o => o.status === 'pending').length, nav: out.nav.map(r => [r.date, r.ret]) });
  console.log(`${b.id.padEnd(18)} ${String(out.summary.retPct).padStart(7)}%  ${out.positions.length} pos  ${out.orders.filter(o => o.status === 'pending').length} pending`);
}
// Claude's discretionary portfolio and the benchmarks, for the comparison table
const cPath = path.join(siteDir, 'paper.json');
if (fs.existsSync(cPath)) { const c = JSON.parse(fs.readFileSync(cPath, 'utf8'));
  index.strategies.unshift({ id: 'claude', name: 'Claude (judgment + fundamentals)', group: 'Claude', desc: 'Claude decides every order, using the Focus shortlist plus its own fundamental review.', summary: c.summary, positions: c.positions.length, pending: c.orders.filter(o => o.status === 'pending').length, nav: c.nav.map(r => [r.date, r.ret]) });
  index.benchmarks = c.nav.map(r => [r.date, r.NIFTY, r.MIDCAP, r.SMALLCAP]); }
fs.writeFileSync(path.join(outDir, 'bots.json'), JSON.stringify(index));
console.log('index:', index.strategies.length, 'portfolios');
