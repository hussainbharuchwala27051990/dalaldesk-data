#!/usr/bin/env node
/*
 * DalalDesk evening analysis.
 * Reads data/market.json (built by fetch_nse.py) and prints the candidates Claude uses to write
 * the evening F&O plan: regime, breadth, volatility, futures ideas, the options idea, OI leaders,
 * sector rotation and the strongest/weakest stocks.
 *
 * Usage: node scripts/analyze.js data/market.json [--capital 500000] [--risk 1] > candidates.json
 */
const fs = require('fs');
const path = require('path');
const DD = require(path.join(__dirname, 'engine.js'));

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--')) || 'data/market.json';
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? Number(args[i + 1]) : def; };
const capital = opt('capital', 500000), riskPct = opt('risk', 1);

const raw = fs.readFileSync(file, 'utf8');
const market = JSON.parse(file.endsWith('.gz') ? require('zlib').gunzipSync(fs.readFileSync(file)).toString() : raw);
const R = DD.fromMarket(market);
const ctx = { indexSym: R.indexSym, futMeta: R.futMeta, chains: R.chains, ban: R.ban, capital, riskPct, maxIdeas: 10 };

const fut = DD.futuresIdeas(R.data, ctx);
const options = DD.optionsIdea(R.data, ctx, fut.ideas);
const oi = DD.oiTable(R.data, ctx);
const lead = code => oi.filter(r => r.buildup === code && r.kind === 'stock').sort((a, b) => b.oiChgPct - a.oiChgPct).slice(0, 8)
  .map(r => ({ sym: r.sym, close: r.close, priceChgPct: r.priceChgPct, oiChgPct: r.oiChgPct, oiChg5Pct: r.oiChg5Pct, score: r.score }));
const stocks = Object.keys(R.data).filter(k => R.data[k].kind === 'stock' && R.data[k].bars.length > 60)
  .map(k => DD.score(k, R.data, R.indexSym)).sort((a, b) => b.score - a.score);
const slim = s => ({ sym: s.sym, score: s.score, label: s.label, close: s.snap.close, chgPct: s.snap.chg, rsi: s.snap.rsi, adx: s.snap.adx, rs3m: s.snap.rs3m, notes: s.notes.slice(0, 2) });
const indexInfo = ['NIFTY', 'BANKNIFTY', 'FINNIFTY'].filter(k => R.data[k] && R.data[k].bars.length > 60).map(k => {
  const s = DD.score(k, R.data, null); const fi = R.data[k].fut.length > 1 ? DD.futInfo(R.data[k], R.futMeta[k]) : null;
  return { sym: k, close: s.snap.close, chgPct: s.snap.chg, score: s.score, label: s.label, adx: s.snap.adx, rsi: s.snap.rsi,
    supertrend: s.snap.supertrend, support: s.levels.support, resistance: s.levels.resistance, pivots: s.levels.pivots,
    futures: fi && { close: fi.close, expiry: fi.expiry, dte: fi.dte, buildup: DD.BUILDUP[fi.buildup], oiChgPct: fi.oiChgPct, basisPct: fi.basisPct },
    options: R.data[k].opt || null };
});

const out = {
  asOf: R.asOf, generated: R.generated, settings: { capital, riskPct, riskBudget: capital * riskPct / 100 },
  regime: fut.regime, breadth: fut.breadth, volatility: DD.volContext(R.data, ctx), indices: indexInfo,
  futuresIdeas: fut.ideas, moreIdeas: fut.more, skipped: fut.skipped, optionsIdea: options,
  longBuildupLeaders: lead('LB'), shortBuildupLeaders: lead('SB'),
  sectors: DD.sectors(R.data, ctx), strongest: stocks.slice(0, 8).map(slim), weakest: stocks.slice(-8).reverse().map(slim),
  banList: R.ban, universe: { stocks: stocks.length, withFutures: oi.length }
};
process.stdout.write(JSON.stringify(out, null, 1));
