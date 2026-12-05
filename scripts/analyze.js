#!/usr/bin/env node
/*
 * DalalDesk evening analysis.
 * Reads data/market.json (built by fetch_nse.py) and prints the candidates Claude uses to write
 * the evening F&O plan: regime, breadth, volatility, futures ideas, the options idea, OI leaders,
 * sector rotation and the strongest/weakest stocks.
 *
 * Usage: node scripts/analyze.js data/market.json [--capital 50000000] [--risk 2] > candidates.json
 */
const fs = require('fs');
const path = require('path');
const DD = require(path.join(__dirname, 'engine.js'));

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--')) || 'data/market.json';
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? Number(args[i + 1]) : def; };
const capital = opt('capital', 50000000), riskPct = opt('risk', 2);

const raw = fs.readFileSync(file, 'utf8');
const market = JSON.parse(file.endsWith('.gz') ? require('zlib').gunzipSync(fs.readFileSync(file)).toString() : raw);
const R = DD.fromMarket(market);
const trackFile = path.join(path.dirname(file), 'track.json');
const track = fs.existsSync(trackFile) ? JSON.parse(fs.readFileSync(trackFile, 'utf8')) : null;
const ctx = { indexSym: R.indexSym, futMeta: R.futMeta, chains: R.chains, ban: R.ban, events: R.events, capital, riskPct };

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
  futuresIdeas: fut.ideas, moreIdeas: fut.more, ideaRules: fut.rules,
  watchlist: fut.watchlist.map(w => ({ sym: w.sym, bias: w.bias, futScore: w.futScore, entry: w.entry, stop: w.stop, waitingFor: w.waitingFor })),
  skipped: fut.skipped, optionsIdea: options,
  institutions: DD.flowContext(R.flows, R.participantOI),
  upcomingEvents: DD.upcoming(R, 10),
  trackRecord: track ? { asOf: track.asOf, method: track.method.notes, all: track.summary.all, live: track.summary.live, simulated: track.summary.simulated,
    byBias: track.summary.byBias, recentLive: track.records.filter(r => r.live && !r.repeat).slice(0, 10).map(r => ({ date: r.date, sym: r.sym, bias: r.bias, status: r.status, r: r.r })) } : null,
  longBuildupLeaders: lead('LB'), shortBuildupLeaders: lead('SB'),
  sectors: DD.sectors(R.data, ctx), strongest: stocks.slice(0, 8).map(slim), weakest: stocks.slice(-8).reverse().map(slim),
  banList: R.ban, universe: { stocks: stocks.length, withFutures: oi.length }
};
process.stdout.write(JSON.stringify(out, null, 1));
