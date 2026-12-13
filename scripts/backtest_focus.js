#!/usr/bin/env node
/*
 * Multi-year backtest of the Focus book's technical rules (the fundamental check cannot be backtested:
 * there is no point-in-time record of what results and news looked like on each past date).
 *
 * Point in time: each week only stocks that were in the F&O segment that week can be picked.
 * Rules (same as scripts/focus.js):
 *   shortlist = top 20 by 3-month return now and in >= `persist` of the previous 3 weekly checks,
 *               above the 20/50/200-day averages, within 10% of the 52-week high, liquid
 *   buy only while NIFTY is above its 50-day average, next day's open, at most `maxPos` positions
 *   exit at the next open after: two closes below the 50-day average, or rank > 50 on two weekly checks
 *   with the close below the 20-day average; protective stop min(50-day avg × 0.99, entry − 2.5 ATR)
 * Costs: 0.1% per side (brokerage, taxes, slippage); leverage above 1× pays 6.5% a year carry.
 *
 * Usage: node scripts/backtest_focus.js hist/history.json.gz out_dir
 */
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const DD = require(path.join(__dirname, 'engine.js'));
const I = DD.ind;
const src = process.argv[2] || 'hist/history.json.gz', outDir = process.argv[3] || 'backtest';
fs.mkdirSync(outDir, { recursive: true });
const H = JSON.parse(zlib.gunzipSync(fs.readFileSync(src)).toString());
const dates = H.dates, N = dates.length;
const dIx = new Map(dates.map((d, i) => [d, i]));
const nifty = new Array(N).fill(null); (H.index.NIFTY || []).forEach(([d, c]) => { if (dIx.has(d)) nifty[dIx.get(d)] = c; });
for (let i = 1; i < N; i++) if (nifty[i] == null) nifty[i] = nifty[i - 1];
const nE50 = I.ema(nifty.map(x => x || 0), 50), nE200 = I.ema(nifty.map(x => x || 0), 200);
const nHi = nifty.map((_, i) => Math.max(...nifty.slice(Math.max(0, i - 251), i + 1).map(x => x || 0)));
const weekKey = d => { const t = new Date(d + 'T00:00:00Z'); const day = (t.getUTCDay() + 6) % 7; t.setUTCDate(t.getUTCDate() - day + 3); const y = t.getUTCFullYear(); const w1 = new Date(Date.UTC(y, 0, 4)); return y + '-W' + String(1 + Math.round(((t - w1) / 864e5 - 3 + ((w1.getUTCDay() + 6) % 7)) / 7)).padStart(2, '0'); };
const fnoKeys = Object.keys(H.fno).sort();
// Before the first saved F&O list (NSE no longer serves its pre-2024 F&O files), use the earliest list as a proxy.
// This adds mild survivorship bias for those years: stocks dropped from F&O before 2024 are missing.
const universeAt = d => { const k = weekKey(d); let best = null; for (const key of fnoKeys) { if (key <= k) best = key; else break; } return new Set(H.fno[best || fnoKeys[0]].stocks); };
const proxyUntil = H.fno[fnoKeys[0]].date;

// ---- back-adjust splits and bonuses the history file missed: an overnight fall of more than 30% whose size
// matches a usual ratio (3:2, 1:2, 1:5, 1:10 …) divides all earlier prices by that ratio (same rule as focus.js)
const RATIOS = [1.5, 2, 2.5, 3, 4, 5, 10, 20]; const splitLog = [];
for (const [sym, b] of Object.entries(H.stocks)) {
  for (let i = b.length - 1; i >= 1; i--) {
    if (b[i][4] / b[i - 1][4] >= 0.7) continue;
    const raw = b[i - 1][4] / b[i][1], ratio = RATIOS.find(r => Math.abs(raw / r - 1) < 0.12); if (!ratio) continue;
    for (let j = 0; j < i; j++) b[j] = [b[j][0], b[j][1] / ratio, b[j][2] / ratio, b[j][3] / ratio, b[j][4] / ratio, b[j][5] * ratio];
    splitLog.push(sym + ' 1:' + ratio + ' ' + b[i][0]);
  }
}
console.error('Split/bonus adjustments applied in the backtest:', splitLog.length);
// ---- per-stock arrays aligned to the master calendar (null where not trading)
const S = {};
for (const [sym, bars] of Object.entries(H.stocks)) {
  const o = new Array(N).fill(null), h = o.slice(), l = o.slice(), c = o.slice(), v = o.slice();
  for (const b of bars) { const i = dIx.get(b[0]); if (i == null) continue; o[i] = b[1]; h[i] = b[2]; l[i] = b[3]; c[i] = b[4]; v[i] = b[5]; }
  // forward-fill closes for indicator continuity (suspensions); trading only on real bars
  const cf = c.slice(); let first = cf.findIndex(x => x != null); if (first < 0) continue;
  for (let i = first + 1; i < N; i++) if (cf[i] == null) cf[i] = cf[i - 1];
  const barsObj = []; for (let i = 0; i < N; i++) barsObj.push({ h: h[i] ?? cf[i] ?? 0, l: l[i] ?? cf[i] ?? 0, c: cf[i] ?? 0 });
  const cc = cf.map(x => x ?? 0);
  const turn = cc.map((x, i) => (v[i] || 0) * x);
  S[sym] = { sym, o, h, l, c, cf: cc, first, ema20: I.ema(cc, 20), ema50: I.ema(cc, 50), ema100: I.ema(cc, 100), ema200: I.ema(cc, 200), atr: I.atr(barsObj.slice(first), 14), hi252: [], turn20: I.sma(turn, 20) };
  const at = S[sym].atr; S[sym].atr = new Array(first).fill(null).concat(at);
  const hc = []; for (let i = 0; i < N; i++) { let m = 0; if (i >= first) for (let j = Math.max(first, i - 251); j <= i; j++) m = Math.max(m, cc[j]); hc.push(m); } S[sym].hi252 = hc;
}
const syms = Object.keys(S);
const START = Math.min(Math.max(230, 63 + 20), Number(process.env.BT_START || 1e9));  // warm-up for the 200-day average and ranks
const ranks = new Array(N).fill(null);
function rankAt(k) {
  if (ranks[k]) return ranks[k];
  const u = universeAt(dates[k]); const rows = [];
  for (const s of u) { const x = S[s]; if (!x || k - 63 < x.first || x.c[k] == null) continue; rows.push([s, x.cf[k] / x.cf[k - 63] - 1]); }
  rows.sort((a, b) => b[1] - a[1]); const m = new Map(rows.map((r, j) => [r[0], j + 1])); ranks[k] = { m, u }; return ranks[k];
}

// Market regime (point in time): NIFTY trend, drawdown from its 52-week high, and breadth of the F&O universe
const regimes = new Array(N).fill(null);
function regimeAt(k) {
  if (regimes[k]) return regimes[k];
  const u = rankAt(k).u; let n = 0, a = 0;
  for (const s of u) { const x = S[s]; if (!x || x.c[k] == null || k - x.first < 50) continue; n++; if (x.cf[k] > x.ema50[k]) a++; }
  const br = n ? a / n * 100 : 50, x = nifty[k], dd = x / nHi[k] - 1;
  const name = (x < nE50[k] && x < nE200[k] && (dd <= -0.10 || br < 25)) ? 'veryWeak' : (x < nE50[k] || x < nE200[k]) ? 'weak' : (nE50[k] > nE200[k] && br >= 50) ? 'strong' : 'neutral';
  return (regimes[k] = { name, breadth: Math.round(br), dd: +(dd * 100).toFixed(1) });
}

function sim(p) {
  p = Object.assign({ maxPos: 5, alloc: 1.0, persist: 2, riskPct: 0, mktFilter: true, exitMode: 'both', emaLen: 50, closesBelow: 2, trailAtr: 0, ratchetAt: 0, ratchetAtr: 4, timeStop: 0, trimAt: 0, regimeCaps: null, minTurnCr: 50, costSide: 0.001, carry: 0.065, cap0: 1e7 }, p);
  let cash = p.cap0; const pos = {}, trades = [], curve = []; const regimeLog = {};
  const equityAt = k => cash + Object.values(pos).reduce((a, q) => a + q.q * (S[q.sym].cf[k] - q.fill), 0);
  const closeAt = (sym, px, k, why) => { const q = pos[sym]; const pnl = q.q * (px - q.fill) - q.q * px * p.costSide; cash += pnl;
    trades.push({ sym, in: dates[q.k0], out: dates[k], days: k - q.k0, ret: px / q.fill - 1, pnl: pnl - q.cost, why }); delete pos[sym]; };
  const pending = {};   // exits to execute at the next open
  const trims = {};     // sell half at the next open
  for (let k = START; k < N; k++) {
    // 1) execute pending exits at today's open
    for (const sym of Object.keys(trims)) { const q = pos[sym], x = S[sym]; if (q && x.o[k] != null) { const h = Math.floor(q.q / 2); if (h > 0) { const pnl = h * (x.o[k] - q.fill) - h * x.o[k] * p.costSide; cash += pnl; trades.push({ sym, in: dates[q.k0], out: dates[k], days: k - q.k0, ret: x.o[k] / q.fill - 1, pnl, why: 'Trim half (stretched)' }); q.q -= h; } } delete trims[sym]; }
    for (const sym of Object.keys(pending)) { const x = S[sym]; if (pos[sym] && x.o[k] != null) { closeAt(sym, x.o[k], k, pending[sym]); delete pending[sym]; } }
    // 2) protective stops intraday, carry on leverage
    const eq0 = equityAt(k - 1); let gross = 0;
    for (const sym of Object.keys(pos)) { const q = pos[sym], x = S[sym]; if (x.l[k] == null) continue;
      if (k > q.k0 && x.l[k] <= q.stop) { closeAt(sym, Math.min(x.o[k], q.stop), k, 'Protective stop'); continue; }
      gross += q.q * x.cf[k]; }
    if (gross > eq0) cash -= (gross - eq0) * p.carry / 252;
    // 3) end-of-day exit signals → next open
    const weekly = (k - START) % 5 === 0; const R = weekly ? rankAt(k) : null;
    for (const sym of Object.keys(pos)) { const q = pos[sym], x = S[sym];
      const E = p.emaLen === 100 ? x.ema100 : x.ema50;
      let below = 0; for (let j = k; j > k - 4 && j >= 0; j--) { if (x.cf[j] < E[j]) below++; else break; }
      if ((p.exitMode === 'both' || p.exitMode === 'ema50') && below >= p.closesBelow) { pending[sym] = `${p.closesBelow} close(s) below ${p.emaLen}-day avg`; continue; }
      q.hc = Math.max(q.hc || q.fill, x.cf[k]); if (x.cf[k] >= q.hc) q.lastHigh = k;
      if (p.trailAtr && x.atr[k]) q.stop = Math.max(q.stop, q.hc - p.trailAtr * x.atr[k]);
      if (p.ratchetAt && x.atr[k] && q.hc / q.fill - 1 >= p.ratchetAt) q.stop = Math.max(q.stop, q.fill, q.hc - p.ratchetAtr * x.atr[k]);
      if (p.timeStop && k - (q.lastHigh ?? q.k0) >= p.timeStop && x.cf[k] / q.fill - 1 < 0.05) { pending[sym] = 'Time stop: no progress'; continue; }
      if (p.trimAt && !q.trimmed && x.cf[k] >= x.ema50[k] * (1 + p.trimAt)) { trims[sym] = 1; q.trimmed = true; }
      if (weekly && (p.exitMode === 'both' || p.exitMode === 'rank')) { const r = R.m.get(sym) || 999; q.bad = r > 50 ? (q.bad || 0) + 1 : 0;
        if (q.bad >= 2 && (p.exitMode === 'rank' || x.cf[k] < x.ema20[k])) pending[sym] = 'Momentum dried up (rank)'; } }
    curve.push([dates[k], equityAt(k)]);
    let capX = p.alloc;
    if (weekly && p.regimeCaps) {
      const rg = regimeAt(k); capX = p.regimeCaps[rg.name]; regimeLog[rg.name] = (regimeLog[rg.name] || 0) + 1;
      const eqNow = equityAt(k); const grossNow = Object.values(pos).reduce((a, q) => a + q.q * S[q.sym].cf[k], 0);
      if (grossNow > eqNow * capX * 1.1 && k + 1 < N) {   // cut leverage at the next open, every position in proportion
        const keep = eqNow * capX / grossNow;
        for (const q of Object.values(pos)) { const x = S[q.sym]; const px = x.o[k + 1]; if (px == null) continue; const sell = Math.floor(q.q * (1 - keep)); if (sell < 1) continue;
          const pnl = sell * (px - q.fill) - sell * px * p.costSide; cash += pnl; trades.push({ sym: q.sym, in: dates[q.k0], out: dates[k + 1], days: k + 1 - q.k0, ret: px / q.fill - 1, pnl, why: 'Cut leverage: market ' + rg.name }); q.q -= sell; }
      }
    }
    // 4) weekly entries
    if (!weekly || k + 1 >= N) continue;
    if (p.mktFilter && !(nifty[k] > nE50[k])) continue;
    const prev = [1, 2, 3].map(w => k - 5 * w >= START - 15 ? rankAt(k - 5 * w).m : null);
    const cands = [...R.m.entries()].filter(([s, r]) => r <= 20 && !pos[s] && !pending[s]).filter(([s]) => {
      const x = S[s]; if (prev.filter(m => m && (m.get(s) || 999) <= 20).length < p.persist) return false;
      return x.cf[k] > x.ema50[k] && x.ema20[k] > x.ema50[k] && (k - x.first < 200 || x.cf[k] > x.ema200[k]) && x.cf[k] >= x.hi252[k] * 0.9 && (x.turn20[k] || 0) >= p.minTurnCr * 1e7;
    }).sort((a, b) => a[1] - b[1]);
    const eq = equityAt(k);
    for (const [s] of cands) { if (Object.keys(pos).length >= p.maxPos) break; const x = S[s]; const fill = x.o[k + 1]; if (fill == null || !x.atr[k]) continue;
      const stop = Math.min(x.ema50[k] * 0.99, fill - 2.5 * x.atr[k]);
      const gross = Object.values(pos).reduce((a, q) => a + q.q * S[q.sym].cf[k], 0);
      const room = Math.max(0, eq * capX - gross);
      let q = p.riskPct ? Math.floor(eq * p.riskPct / 100 / (fill - stop)) : Math.floor(Math.min(eq * capX / p.maxPos, room) / fill); if (q < 1) continue;
      const cost = q * fill * p.costSide; cash -= cost; pos[s] = { sym: s, k0: k + 1, fill, q, stop, cost: 0 }; }
  }
  const L = N - 1; for (const sym of Object.keys(pos)) trades.push({ sym, in: dates[pos[sym].k0], out: null, days: L - pos[sym].k0, ret: S[sym].cf[L] / pos[sym].fill - 1, pnl: pos[sym].q * (S[sym].cf[L] - pos[sym].fill), why: 'Open' });
  return { p, curve, trades, regimeLog };
}

function stats(curve, trades) {
  const v = curve.map(c => c[1]), yrs = (Date.parse(curve[curve.length - 1][0]) - Date.parse(curve[0][0])) / 365.25 / 864e5;
  let pk = 0, dd = 0, ddAt = '', ddStart = '', curStart = curve[0][0], longest = 0, lastPk = curve[0][0];
  curve.forEach(([d, x]) => { if (x >= pk) { pk = x; const len = (Date.parse(d) - Date.parse(lastPk)) / 864e5; longest = Math.max(longest, len); lastPk = d; curStart = d; } if (x / pk - 1 < dd) { dd = x / pk - 1; ddAt = d; ddStart = curStart; } });
  longest = Math.max(longest, (Date.parse(curve[curve.length - 1][0]) - Date.parse(lastPk)) / 864e5);
  const r = v.slice(1).map((x, i) => x / v[i] - 1), m = r.reduce((a, b) => a + b, 0) / r.length, sd = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / r.length);
  const years = {}; curve.forEach(([d, x]) => { const y = d.slice(0, 4); if (!years[y]) years[y] = [x, x]; years[y][1] = x; });
  let prevEnd = null; const yearly = {}; for (const y of Object.keys(years).sort()) { const st = prevEnd ?? years[y][0]; yearly[y] = +((years[y][1] / st - 1) * 100).toFixed(1); prevEnd = years[y][1]; }
  const out = { start: curve[0][0], end: curve[curve.length - 1][0], years: +yrs.toFixed(2), totalPct: +((v[v.length - 1] / v[0] - 1) * 100).toFixed(1), cagrPct: +((Math.pow(v[v.length - 1] / v[0], 1 / yrs) - 1) * 100).toFixed(1),
    maxDDPct: +(dd * 100).toFixed(1), maxDDFrom: ddStart, maxDDAt: ddAt, longestUnderwaterDays: Math.round(longest), volPct: +(sd * Math.sqrt(252) * 100).toFixed(1), sharpe: +(((m - 0.065 / 252) / sd) * Math.sqrt(252)).toFixed(2), yearly };
  if (trades) { const cl = trades.filter(t => t.out), w = cl.filter(t => t.pnl > 0), l = cl.filter(t => t.pnl <= 0);
    Object.assign(out, { trades: cl.length, open: trades.length - cl.length, winRatePct: +(w.length / cl.length * 100).toFixed(1),
      avgWinPct: +(w.reduce((a, t) => a + t.ret, 0) / w.length * 100).toFixed(1), avgLossPct: +(l.reduce((a, t) => a + t.ret, 0) / l.length * 100).toFixed(1),
      profitFactor: +(w.reduce((a, t) => a + t.pnl, 0) / -l.reduce((a, t) => a + t.pnl, 0)).toFixed(2), avgDaysWin: Math.round(w.reduce((a, t) => a + t.days, 0) / w.length), avgDaysLoss: Math.round(l.reduce((a, t) => a + t.days, 0) / l.length),
      top10ShareOfProfitPct: +(cl.map(t => t.pnl).sort((a, b) => b - a).slice(0, 10).reduce((a, b) => a + b, 0) / cl.reduce((a, t) => a + t.pnl, 0) * 100).toFixed(0) }); }
  return out;
}
function benchCurve(key) { const s = (H.index[key] || []).filter(([d]) => d >= dates[START]); return s.length > 20 ? s.map(([d, c]) => [d, c]) : null; }

const VARIANTS = [
  ['Base: 5 positions, 1× capital, both exits', {}],
  ['3 positions', { maxPos: 3 }],
  ['8 positions', { maxPos: 8 }],
  ['1.5× leverage', { alloc: 1.5 }],
  ['No persistence (any top-20 stock)', { persist: 0 }],
  ['Exit only on 2 closes below 50-day avg', { exitMode: 'ema50' }],
  ['Exit only when rank drops (no price rule)', { exitMode: 'rank' }],
  ['Tighter: 1 close below 50-day avg', { closesBelow: 1 }],
  ['Wider: 2 closes below 100-day avg', { emaLen: 100 }],
  ['Add 3-ATR trailing stop', { trailAtr: 3 }],
  ['Add 5-ATR trailing stop', { trailAtr: 5 }],
  ['Profit lock: after +25%, stop to breakeven and trail 4 ATR', { ratchetAt: 0.25, ratchetAtr: 4 }],
  ['Profit lock: after +40%, trail 6 ATR', { ratchetAt: 0.40, ratchetAtr: 6 }],
  ['Time stop: exit if no new high for 40 sessions and gain < 5%', { timeStop: 40 }],
  ['Trim half when 30% above the 50-day avg', { trimAt: 0.30 }],
  ['Regime leverage: 1.5× strong, 1× neutral, 0.5× weak, 0.25× very weak', { alloc: 1.5, regimeCaps: { strong: 1.5, neutral: 1.0, weak: 0.5, veryWeak: 0.25 } }],
  ['Regime exposure, no leverage: 1× / 0.75× / 0.4× / 0.2×', { regimeCaps: { strong: 1.0, neutral: 0.75, weak: 0.4, veryWeak: 0.2 } }],
  ['No market filter', { mktFilter: false }],
  ['Sized by 2% risk instead of equal weight', { riskPct: 2 }],
  ['Double costs (0.2% per side)', { costSide: 0.002 }],
];
const results = [];
for (const [name, p] of VARIANTS) { const r = sim(p); results.push({ name, params: r.p, stats: stats(r.curve, r.trades), r }); console.error(name, JSON.stringify(results[results.length - 1].stats)); }
const base = results[0];
const benches = {}; for (const k of ['NIFTY', 'MOM30', 'MIDCAP100']) { const c = benchCurve(k); if (c) benches[k] = stats(c); }
const sample = (c, n = 260) => { const step = Math.max(1, Math.floor(c.length / n)); return c.filter((_, i) => i % step === 0 || i === c.length - 1); };
const out = { proxyUniverseUntil: proxyUntil, splitAdjusted: splitLog, generated: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), dataFrom: H.from, dataTo: H.to, testFrom: dates[START], universeWeeks: fnoKeys.length, stocks: syms.length,
  regimeWeeks: (() => { const c = {}; for (let k = START; k < N; k += 5) { const r = regimeAt(k).name; c[r] = (c[r] || 0) + 1; } return c; })(),
  regimeTimeline: (() => { const t = []; let last = null; for (let k = START; k < N; k += 5) { const r = regimeAt(k); if (r.name !== last) { t.push([dates[k], r.name, r.dd, r.breadth]); last = r.name; } } return t; })(),
  benchmarks: benches, variants: results.map(x => ({ name: x.name, stats: x.stats })),
  baseTrades: base.r.trades.map(t => ({ ...t, ret: +(t.ret * 100).toFixed(1), pnl: Math.round(t.pnl) })),
  curves: { base: sample(base.r.curve).map(([d, v]) => [d, Math.round(v)]), ...Object.fromEntries(Object.keys(benches).map(k => [k, sample(benchCurve(k))])) } };
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(out));
const f1 = x => x == null ? '—' : x;
let md = `# Focus book backtest\n\nTest ${out.testFrom} → ${out.dataTo} (${base.stats.years} years), ₹1 crore start, ${out.stocks} stocks that were in F&O at some point, universe point-in-time by week.\n\n`;
md += `| Strategy | CAGR | Total | Max drawdown | Sharpe | Trades | Win rate | Avg win | Avg loss | Profit factor |\n|---|---|---|---|---|---|---|---|---|---|\n`;
for (const x of results) { const s = x.stats; md += `| ${x.name} | ${s.cagrPct}% | ${s.totalPct}% | ${s.maxDDPct}% | ${s.sharpe} | ${s.trades} | ${s.winRatePct}% | ${s.avgWinPct}% | ${s.avgLossPct}% | ${s.profitFactor} |\n`; }
for (const [k, s] of Object.entries(benches)) md += `| ${k} (index, price only) | ${s.cagrPct}% | ${s.totalPct}% | ${s.maxDDPct}% | ${s.sharpe} | — | — | — | — | — |\n`;
md += `\n## Year by year (%)\n| Year | Base | ${Object.keys(benches).join(' | ')} |\n|---|---|${Object.keys(benches).map(() => '---|').join('')}\n`;
for (const y of Object.keys(base.stats.yearly)) md += `| ${y} | ${base.stats.yearly[y]} | ${Object.values(benches).map(b => f1(b.yearly[y])).join(' | ')} |\n`;
md += `\nBase: max drawdown ${base.stats.maxDDPct}% (${base.stats.maxDDFrom} → ${base.stats.maxDDAt}); longest time below a previous peak ${base.stats.longestUnderwaterDays} days; top 10 trades = ${base.stats.top10ShareOfProfitPct}% of net profit.\n`;
const ts = base.r.trades.filter(t => t.out).sort((a, b) => b.pnl - a.pnl);
md += `\nBest trades: ${ts.slice(0, 10).map(t => `${t.sym} ${t.in}→${t.out} ${(t.ret * 100).toFixed(0)}%`).join(', ')}\n\nWorst trades: ${ts.slice(-8).reverse().map(t => `${t.sym} ${(t.ret * 100).toFixed(0)}%`).join(', ')}\n`;
fs.writeFileSync(path.join(outDir, 'report.md'), md);
console.error('Wrote', path.join(outDir, 'results.json'), 'and report.md');
