#!/usr/bin/env node
/*
 * DalalDesk Focus book.
 * Few, strong ideas held for weeks and rolled over, instead of many short trades.
 *
 * Writes data/focus.json:
 *   market    — is NIFTY above its 50-day average (new entries allowed only then)
 *   shortlist — sustained relative-strength leaders that pass every technical gate (max 10)
 *               → Claude's Saturday review checks their fundamentals and picks at most 5 Focus ideas
 *   emerging  — stocks that have just jumped into the leaders (watch, not yet sustained)
 *   stocks    — a health card for every F&O stock (trend, rank, OI, stops, rollover), so the page
 *               can monitor any position the user holds
 *
 * Usage: node scripts/focus.js data
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const DD = require(path.join(__dirname, 'engine.js'));

const dir = process.argv[2] || 'data';
const readJSON = p => { if (!fs.existsSync(p)) return null; const b = fs.readFileSync(p); return JSON.parse(p.endsWith('.gz') ? zlib.gunzipSync(b).toString() : b.toString()); };
const market = readJSON(path.join(dir, 'market.json')) || readJSON(path.join(dir, 'market.json.gz'));
if (!market) { console.error('market.json not found in ' + dir); process.exit(1); }
const R = DD.fromMarket(market);
const r2 = DD.r2;

const RULES = {
  rankLookback: 63,        // relative strength = 3-month return, ranked across all F&O stocks
  leaderRank: 20,          // shortlist: in the top 20 now…
  persistChecks: 2,        // …and in the top 20 in at least 2 of the previous 3 weekly checks
  nearHighPct: 10,         // within 10% of the 52-week high
  minTurnoverCr: 100,      // futures turnover per day (₹ crore)
  emergingFrom: 60,        // emerging: rank 60 or worse six weeks ago, top 30 now
  exitRank: 50,            // lost leadership: below rank 50 on two weekly checks in a row
  exitCloses: 2,           // trend break: two closes in a row below the 50-day average
  trailAtr: 3,             // trailing stop: 3 ATR below the highest close of the last 20 sessions
  rollDays: 7,             // rollover window: 7 calendar days or less to expiry
  // 5-year backtest (Dec 2021 – Dec 2026): leverage deepened the worst fall to −47% for less return, 8 positions beat 5 and 3,
  // and no-leverage regime caps cut the worst fall from −34% to −25%. See the backtest branch.
  maxPositions: 8, maxPerSector: 2, maxExposureX: 1.0,
  regimeCaps: { strong: 1.0, neutral: 0.75, weak: 0.4, veryWeak: 0.2 },   // maximum exposure × capital by market regime (never leveraged)
};

const idx = R.data[R.indexSym];
const dates = idx.bars.map(b => b.t);
const K = dates.length - 1;
const asOf = dates[K];
const stocks = Object.values(R.data).filter(s => s.kind === 'stock' && s.bars.length >= 70);
// Back-adjust unadjusted splits and bonuses: an overnight fall of more than 35% whose size matches a usual
// ratio (1:2, 1:5, 1:10, 1:1 bonus …) divides all earlier prices by that ratio.
const RATIOS = [1.5, 2, 2.5, 3, 4, 5, 10, 20];
const adjusted = [];
stocks.forEach(s => {
  for (let i = s.bars.length - 1; i >= 1; i--) {
    const prev = s.bars[i - 1], cur = s.bars[i];
    if (cur.c / prev.c >= 0.65) continue;
    const raw = prev.c / cur.o, ratio = RATIOS.find(r => Math.abs(raw / r - 1) < 0.12);
    if (!ratio) continue;
    for (let j = 0; j < i; j++) { const b = s.bars[j]; s.bars[j] = { t: b.t, o: b.o / ratio, h: b.h / ratio, l: b.l / ratio, c: b.c / ratio, v: b.v * ratio }; }
    adjusted.push(`${s.sym} 1:${ratio} on ${cur.t}`);
  }
});
stocks.forEach(s => { s.ind = DD.computeInd(s.bars); s.ix = new Map(s.bars.map((b, i) => [b.t, i])); });

// an overnight fall of more than 35% is almost always an unadjusted split or bonus: skip those windows
const splitIn = (s, i0, i1) => { for (let j = Math.max(1, i0); j <= i1; j++) if (s.bars[j].c / s.bars[j - 1].c < 0.65) return true; return false; };  // leftover unexplained jumps
const hiClose = (s, i) => { let h = 0; for (let j = Math.max(1, i - 251); j <= i; j++) { if (s.bars[j].c / s.bars[j - 1].c < 0.65) h = 0; h = Math.max(h, s.bars[j].c); } return h; };

function rankAt(k) {
  const t = dates[k]; if (k < RULES.rankLookback) return null;
  const rows = [];
  for (const s of stocks) { const i = s.ix.get(t); if (i == null || i < RULES.rankLookback || splitIn(s, i - RULES.rankLookback, i)) continue;
    rows.push({ sym: s.sym, m: s.ind.c[i] / s.ind.c[i - RULES.rankLookback] - 1 }); }
  rows.sort((a, b) => b.m - a.m);
  return { t, n: rows.length, map: new Map(rows.map((r, j) => [r.sym, { rank: j + 1, ret: r.m }])) };
}
// weekly checks: today and every 5 sessions back, 9 checks (~2 months)
const checks = []; for (let w = 0; w < 9; w++) { const r = rankAt(K - 5 * w); if (r) checks.push(r); }
const now = checks[0];

const niftyC = idx.bars.map(b => b.c), nE50 = DD.ind.ema(niftyC, 50), nE200 = DD.ind.ema(niftyC, 200);
const mkt = { nifty: niftyC[K], ema50: r2(nE50[K]), ema200: nE200[K] && r2(nE200[K]), aboveEma50: niftyC[K] > nE50[K] };
// Market regime: NIFTY trend, its fall from the 52-week high, and breadth (share of F&O stocks above their 50-day average).
// It sets the maximum exposure: leverage is cut when the broad market is weak (as in March 2025 and Sep–Oct 2026).
{ let n = 0, a = 0; for (const s of stocks) { const i = s.bars.length - 1; if (s.bars[i].t !== asOf || s.ind.ema50[i] == null) continue; n++; if (s.ind.c[i] > s.ind.ema50[i]) a++; }
  const hi = Math.max(...niftyC.slice(Math.max(0, K - 251)));
  mkt.breadth = n ? Math.round(a / n * 100) : null; mkt.drawdownPct = r2((niftyC[K] / hi - 1) * 100);
  const x = niftyC[K], b = mkt.breadth ?? 50, dd = mkt.drawdownPct / 100;
  mkt.regime = (x < nE50[K] && x < nE200[K] && (dd <= -0.10 || b < 25)) ? 'veryWeak' : (x < nE50[K] || x < nE200[K]) ? 'weak' : (nE50[K] > nE200[K] && b >= 50) ? 'strong' : 'neutral'; }
mkt.maxExposureX = RULES.regimeCaps[mkt.regime];
mkt.newEntriesAllowed = mkt.regime === 'strong' || mkt.regime === 'neutral';
mkt.label = { strong: 'Strong', neutral: 'Neutral', weak: 'Weak', veryWeak: 'Very weak' }[mkt.regime];
mkt.note = {
  strong: `Market strong: NIFTY above its 50- and 200-day averages, ${mkt.breadth}% of F&O stocks above their 50-day. New entries allowed; exposure up to ${mkt.maxExposureX}× capital (no leverage).`,
  neutral: `Market neutral: NIFTY above its averages but breadth only ${mkt.breadth}%. New entries allowed; keep exposure at or below ${mkt.maxExposureX}× capital.`,
  weak: `Market weak: NIFTY below a key average, ${mkt.drawdownPct}% off its high. No new entries; cut exposure to ${mkt.maxExposureX}× capital.`,
  veryWeak: `Market very weak: NIFTY below both averages, ${mkt.drawdownPct}% off its high, only ${mkt.breadth}% of stocks above their 50-day. Cut exposure hard: no more than ${mkt.maxExposureX}× capital, keep only green holdings.`,
}[mkt.regime];

const evs = (market.events && market.events.bySymbol) || {};
const dayDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

function card(s) {
  const b = s.bars, x = s.ind, i = b.length - 1; if (b[i].t !== asOf) return null;
  const c = x.c[i], atr = x.atr[i]; if (!atr) return null;
  const rk = checks.map(ch => (ch.map.get(s.sym) || {}).rank || null);   // [now, 1 wk ago, …]
  const ret3m = now.map.get(s.sym) ? r2(now.map.get(s.sym).ret * 100) : null;
  const hc20 = Math.max(...x.c.slice(Math.max(0, i - 19), i + 1));
  const hi = hiClose(s, i);
  let below50 = 0; for (let j = i; j >= 0 && x.ema50[j] != null && x.c[j] < x.ema50[j]; j--) below50++;
  const meta = R.futMeta[s.sym] || {};
  const fi = s.fut && s.fut.length > 2 ? DD.futInfo(s, meta) : null;
  const lot = meta.lot || (fi && fi.lot) || null;
  const turnoverCr = fi && lot ? Math.round(fi.avgVolume * lot * fi.close / 1e7) : null;
  const ev = (evs[s.sym] || []).filter(e => e.date > asOf && dayDiff(asOf, e.date) <= 21).sort((p, q) => (p.date < q.date ? -1 : 1));
  const o = {
    sym: s.sym, close: c, chg1d: r2((c / x.c[i - 1] - 1) * 100), chg1w: r2((c / x.c[Math.max(0, i - 5)] - 1) * 100),
    rank: rk[0], ranks: rk, of: now.n, ret3m,
    ema20: r2(x.ema20[i]), ema50: r2(x.ema50[i]), ema200: x.ema200[i] != null ? r2(x.ema200[i]) : null,
    atr: r2(atr), rsi: x.rsi[i] != null ? Math.round(x.rsi[i]) : null, adx: x.adx.adx[i] != null ? Math.round(x.adx.adx[i]) : null,
    ext20: r2((c - x.ema20[i]) / atr), fromHigh: r2((c / hi - 1) * 100), high52: hi,
    closesBelow50: below50, trailStop: DD.tick(hc20 - RULES.trailAtr * atr),
    fut: fi ? { close: fi.close, expiry: fi.expiry, dte: fi.dte, nextExpiry: fi.nextExpiry || meta.nextExpiry || null, lot, basisPct: fi.basisPct,
      rolloverPct: fi.rolloverPct, oiChg5Pct: fi.oiChg5Pct, buildup: fi.buildup, last5: fi.history.map(h => h.code), turnoverCr } : null,
    events: ev.slice(0, 3), banned: (R.ban || []).includes(s.sym),
  };
  // ---- health: red = exit signal, amber = caution, green = healthy
  const red = [], amber = [], good = [];
  if (below50 >= RULES.exitCloses) red.push(`${below50} closes below the 50-day average (₹${o.ema50}): trend broken`);
  else if (below50 === 1) amber.push(`Closed below the 50-day average (₹${o.ema50}) once; a second close is an exit`);
  const lostRank = rk[0] && rk[1] && rk[0] > RULES.exitRank && rk[1] > RULES.exitRank;
  if (lostRank && c < x.ema20[i]) red.push(`Momentum has dried up: rank ${rk[0]} and ${rk[1]} on the last two weekly checks and price below the 20-day average (₹${o.ema20})`);
  else if (lostRank) amber.push(`Relative momentum fading: rank ${rk[0]} and ${rk[1]} on the last two weekly checks (exit if price also breaks below the 20-day average, ₹${o.ema20})`);
  else if (rk[0] && rk[0] > 30) amber.push(`Rank slipped to ${rk[0]}`);
  if (rk[0] && rk[3] && rk[0] > rk[1] && rk[1] > rk[2] && rk[2] > rk[3] && rk[0] - rk[3] >= 15) amber.push(`Momentum slowing: rank ${rk[3]} → ${rk[2]} → ${rk[1]} → ${rk[0]} over three weeks`);
  if (c < x.ema20[i] && below50 === 0) amber.push(`Below the 20-day average (₹${o.ema20}): pullback under way`);
  if (fi) { const sb = fi.history.filter(h => h.code === 'SB' || h.code === 'LU').length; if (sb >= 3) amber.push(`Futures: ${sb} of the last 5 days short build-up or long unwinding: profit-taking or fresh shorts`);
    else if (fi.history.filter(h => h.code === 'LB').length >= 3) good.push('Futures: long build-up on most recent days'); }
  if (o.rsi >= 75 || o.ext20 >= 2.5) amber.push(`Stretched (RSI ${o.rsi}, ${o.ext20} ATR above the 20-day average): hold, don't add`);
  if (ev.length && dayDiff(asOf, ev[0].date) <= 7) amber.push(`${ev[0].type} on ${ev[0].date}`);
  if (o.banned) amber.push('In the F&O ban period: no fresh positions');
  if (rk[0] && rk[0] <= 20) good.push(`Leader: rank ${rk[0]} of ${now.n} by 3-month return`);
  if (c > x.ema50[i] && x.ema20[i] > x.ema50[i]) good.push('Uptrend: above the 20- and 50-day averages');
  o.health = red.length ? 'red' : amber.length ? 'amber' : 'green';
  o.reasons = { red, amber, good };
  // add-on signal: a healthy leader pulling back to its 20-day average
  o.addSignal = !red.length && rk[0] && rk[0] <= 30 && Math.abs(o.ext20) <= 0.5 && o.rsi >= 42 && o.rsi <= 60 && c > x.ema50[i];
  // entry guidance for a new position
  o.entry = o.ext20 > 1.5 || o.rsi >= 72 ? { ok: false, text: `Stretched: wait for a dip toward the 20-day average (~₹${o.ema20}) or start with half size` }
          : { ok: true, text: `Reasonable entry zone: ₹${DD.tick(Math.max(x.ema20[i], c - 0.5 * atr))}–${c}` };
  o.initialStop = DD.tick(Math.min(x.ema50[i] * 0.99, c - 2.5 * atr));
  // rollover
  if (fi) { const d = fi.dte; o.roll = d <= RULES.rollDays ? { due: true, text: `Expiry ${fi.expiry} in ${d} day${d === 1 ? '' : 's'}: roll to ${o.fut.nextExpiry || 'next month'} if the position is still green` }
                                             : { due: false, text: `Expiry ${fi.expiry} (${d} days)` }; }
  return o;
}

const cards = {}; for (const s of stocks) { const c = card(s); if (c) cards[s.sym] = c; }

const persisted = c => c.ranks.slice(1, 4).filter(r => r && r <= RULES.leaderRank).length >= RULES.persistChecks;
const gates = c => {
  const why = [];
  if (!(c.close > c.ema50 && c.ema20 > c.ema50)) why.push('not in an uptrend');
  if (c.ema200 != null && c.close < c.ema200) why.push('below the 200-day average');
  if (c.fromHigh < -RULES.nearHighPct) why.push(`${-c.fromHigh}% below its high`);
  if (c.fut && c.fut.turnoverCr != null && c.fut.turnoverCr < RULES.minTurnoverCr) why.push('thin futures market');
  if (c.banned) why.push('in F&O ban');
  if (c.health === 'red') why.push('exit signal active');
  return why;
};
const shortlist = Object.values(cards).filter(c => c.rank && c.rank <= RULES.leaderRank && persisted(c) && !gates(c).length)
  .sort((a, b) => a.rank - b.rank).slice(0, 10).map(c => c.sym);
const emerging = Object.values(cards).filter(c => c.rank && c.rank <= 30 && c.ranks[6] && c.ranks[6] >= RULES.emergingFrom && !gates(c).length && !shortlist.includes(c.sym))
  .sort((a, b) => a.rank - b.rank).slice(0, 8).map(c => c.sym);
const nearMiss = Object.values(cards).filter(c => c.rank && c.rank <= RULES.leaderRank && !shortlist.includes(c.sym) && !emerging.includes(c.sym))
  .sort((a, b) => a.rank - b.rank).slice(0, 10).map(c => ({ sym: c.sym, rank: c.rank, why: gates(c).concat(persisted(c) ? [] : ['not yet a leader for 3 weeks']) }));

const out = {
  v: 1, asOf, generated: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), market: mkt, rules: RULES,
  rulesText: [
    'Shortlist: top 20 of all F&O stocks by 3-month return now and in at least 2 of the last 3 weekly checks; above the 20-, 50- and 200-day averages; within 10% of the 52-week high; liquid futures; not in ban.',
    'Claude checks the fundamentals of every shortlisted name each Saturday and picks at most 5 Focus ideas, each with a written thesis and what would break it.',
    'Market regime sets the exposure, never leveraged: strong 1× capital, neutral 0.75×, weak 0.4× (no new entries), very weak 0.2× (keep only green holdings). Regime = NIFTY vs its 50- and 200-day averages, its fall from the 52-week high, and the share of F&O stocks above their 50-day average.',
    'New entries only in a strong or neutral market. Start with half a position; add the rest on a dip to the 20-day average while the stock stays green.',
    'Exits use technicals and fundamentals together: exit if momentum dries up (two closes below the 50-day average, or rank below 50 on two weekly checks with price under the 20-day average), and exit if the thesis breaks (fundamental verdict Avoid), whichever comes first. When both weaken at once (momentum fading and verdict Watch), cut the position in half. No fixed target: winners run.',
    'Roll the futures in the last 7 days before expiry while the position is green. Rolling costs roughly the interest rate (about 6–7% a year).',
    'Risk: up to 8 positions, 2 per sector; each position is the smaller of 2% risk at its stop and an equal share of the regime cap (cap ÷ 8). Never leveraged.',
    'Proof: the 5-year backtest showed the technical rules alone did not beat NIFTY (about 1% a year vs 8.8%), so the edge has to come from the fundamental selection. The book is tracked against NIFTY and Nifty Midcap 100; keep sizes modest until it beats them for 3–6 months.',
  ],
  benchmarks: Object.fromEntries([['NIFTY', 'NIFTY 50'], ['SECT:MIDCAP100', 'Nifty Midcap 100']].filter(([k]) => R.data[k]).map(([k, name]) => [k === 'NIFTY' ? 'NIFTY' : 'MIDCAP100', { name, closes: R.data[k].bars.map(b => [b.t, b.c]) }])),
  shortlist, emerging, nearMiss, splitAdjusted: adjusted, checks: checks.map(c => c.t), stocks: cards,
};
fs.writeFileSync(path.join(dir, 'focus.json'), JSON.stringify(out));
console.error(`focus.json: ${Object.keys(cards).length} stocks, shortlist ${shortlist.join(', ') || 'none'}; emerging ${emerging.join(', ') || 'none'}`);
