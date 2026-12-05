#!/usr/bin/env node
/*
 * DalalDesk track record.
 * Keeps data/track.json: every futures idea the engine produced, scored on what happened next
 * (triggered or not, target, stop or time exit, result in R).
 *
 * - First run (or after the idea rules change): replays the engine over every past session that has
 *   F&O history, using only the data available on that day, so the record starts with a few months of
 *   simulated ideas instead of being empty.
 * - Every evening: adds that day's ideas as live ideas and re-scores all open ones.
 *
 * Usage: node scripts/track.js data [--capital 50000000] [--risk 2]
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const DD = require(path.join(__dirname, 'engine.js'));

const args = process.argv.slice(2);
const dir = args.find(a => !a.startsWith('--')) || 'data';
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? Number(args[i + 1]) : def; };
const capital = opt('capital', 50000000), riskPct = opt('risk', 2);
const KEEP_DAYS = 400;

const readJSON = p => {
  if (!fs.existsSync(p)) return null;
  const buf = fs.readFileSync(p);
  return JSON.parse(p.endsWith('.gz') ? zlib.gunzipSync(buf).toString() : buf.toString());
};
const market = readJSON(path.join(dir, 'market.json')) || readJSON(path.join(dir, 'market.json.gz'));
if (!market) { console.error('market.json not found in ' + dir); process.exit(1); }
const R = DD.fromMarket(market);
const ctx = { indexSym: R.indexSym, futMeta: R.futMeta, chains: R.chains, ban: R.ban, events: market.events || null, capital, riskPct };

let track = readJSON(path.join(dir, 'track.json'));
let records = track && Array.isArray(track.records) ? track.records : [];
const rebuild = !track || track.engine !== DD.ENGINE_VERSION;

if (rebuild) {
  // keep live ideas (they really were shown); re-simulate everything else with the current rules
  const live = records.filter(r => r.live);
  const liveIds = new Set(live.map(r => r.id));
  const idx = R.data[R.indexSym];
  const futDates = (idx && idx.fut.length ? idx.fut : Object.values(R.data).find(s => s.fut && s.fut.length > 20).fut).map(r => r[0]);
  const dates = futDates.slice(5, -1).filter(d => d < R.asOf);   // need a few days of OI history; today is added as live below
  console.error(`Replaying the idea engine over ${dates.length} past sessions (${dates[0]} to ${dates[dates.length - 1]})…`);
  const t0 = Date.now();
  const sim = DD.replayIdeas(R.data, ctx, dates).filter(r => !liveIds.has(r.id));
  console.error(`  ${sim.length} simulated ideas in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  records = live.concat(sim);
}

// today's live ideas
const today = DD.futuresIdeas(R.data, ctx);
const have = new Set(records.map(r => r.id));
let added = 0;
for (const x of today.ideas) {
  if (x.asOf !== R.asOf) continue;
  const rec = DD.ideaRecord(x, true);
  if (have.has(rec.id)) { const old = records.find(r => r.id === rec.id); old.live = true; continue; }
  records.push(rec); added++;
}

// re-score everything against the latest prices, drop very old records
const cutoff = new Date(Date.parse(R.asOf) - KEEP_DAYS * 864e5).toISOString().slice(0, 10);
records = records.filter(r => r.date >= cutoff && R.data[r.sym] && R.data[r.sym].bars.length)
  .map(r => DD.evaluateIdea(r, R.data[r.sym].bars))
  .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.sym.localeCompare(b.sym)));

// The engine often repeats a setup on consecutive days. A trader would not open the same trade twice,
// so a repeat counts only once the earlier idea has expired untriggered or closed.
const busyUntil = {};
records.forEach(r => {
  const key = r.sym + ':' + r.bias, prev = busyUntil[key];
  r.repeat = !!(prev && r.date <= prev);
  if (!r.repeat) {
    const bars = R.data[r.sym].bars, k0 = bars.findIndex(b => b.t > r.date);
    const lastTrigger = k0 >= 0 ? (bars[Math.min(bars.length - 1, k0 + DD.TRACK.triggerDays - 1)] || {}).t : '9999';
    busyUntil[key] = r.exitDate || (r.fill != null ? '9999' : (r.status === 'Not triggered' ? lastTrigger : '9999'));
  }
});
records.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.sym.localeCompare(b.sym)));
const counted = records.filter(r => !r.repeat);

const out = {
  engine: DD.ENGINE_VERSION, generated: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), asOf: R.asOf,
  method: {
    triggerDays: DD.TRACK.triggerDays, maxHoldDays: DD.TRACK.maxHoldDays,
    notes: 'An idea counts as triggered if price trades through the entry within ' + DD.TRACK.triggerDays +
      ' sessions. It then exits at the stop, at target 1 (2R), or at the close after ' + DD.TRACK.maxHoldDays +
      ' sessions. If the stop and target are both hit on the same day, the stop is assumed (conservative). ' +
      'Results are in R (multiples of the risk per trade), before costs. A setup repeated while the same trade is still pending or open is listed but not counted. Simulated ideas replay the engine on past data with today’s rules.'
  },
  summary: DD.trackSummary(counted),
  repeats: records.length - counted.length,
  records
};
fs.writeFileSync(path.join(dir, 'track.json'), JSON.stringify(out));
const s = out.summary.all;
console.error(`track.json: ${counted.length} ideas counted (${records.length - counted.length} repeats skipped, ${added} new today), ${s.closed} closed, win rate ${s.winRatePct}%, avg ${s.avgR} R, profit factor ${s.profitFactor}`);
