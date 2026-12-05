#!/usr/bin/env python3
"""
DalalDesk NSE fetcher.

Downloads NSE end-of-day files and builds data/market.json for the DalalDesk page:
  * Cash-market bhavcopy (UDiFF)      -> daily OHLCV for every F&O stock
  * F&O bhavcopy (UDiFF)              -> futures OHLC, open interest, lot sizes, option chains
  * Index closing values              -> NIFTY, BANKNIFTY, sector indices, India VIX
  * F&O ban list                      -> securities in the ban period

It keeps its own rolling history: on the first run it backfills about a year of cash data
and three months of F&O data; after that it only fetches the days it is missing.

Usage:  python scripts/fetch_nse.py --out data            (normal daily run)
        python scripts/fetch_nse.py --out data --rebuild  (ignore saved history, backfill again)
Env:    NSE_ARCHIVE_BASE  override the archive host (used for offline tests)
"""
import argparse, csv, datetime as dt, gzip, io, json, math, os, sys, time, zipfile
from collections import defaultdict

import requests

BASE = os.environ.get("NSE_ARCHIVE_BASE", "https://nsearchives.nseindia.com").rstrip("/")
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")
SPOT_DAYS_CAL = 470      # ~320 trading days of cash history on first run
FO_DAYS_CAL = 130        # ~90 trading days of F&O history on first run
KEEP_SPOT = 320
KEEP_FUT = 90
KEEP_IV = 260
RISK_FREE = 0.065

# NSE index name (lower-case) -> DalalDesk key. Keys that match an F&O index symbol get futures attached.
INDEX_MAP = {
    "nifty 50": "NIFTY", "nifty bank": "BANKNIFTY", "nifty financial services": "FINNIFTY",
    "nifty midcap select": "MIDCPNIFTY", "nifty next 50": "NIFTYNXT50",
    "nifty it": "SECT:IT", "nifty auto": "SECT:AUTO", "nifty pharma": "SECT:PHARMA",
    "nifty metal": "SECT:METAL", "nifty fmcg": "SECT:FMCG", "nifty realty": "SECT:REALTY",
    "nifty psu bank": "SECT:PSUBANK", "nifty energy": "SECT:ENERGY", "nifty media": "SECT:MEDIA",
    "nifty private bank": "SECT:PVTBANK", "nifty oil & gas": "SECT:OILGAS",
    "nifty healthcare index": "SECT:HEALTH", "nifty consumer durables": "SECT:CONSDUR",
    "nifty midcap 100": "SECT:MIDCAP100", "nifty smallcap 100": "SECT:SMALLCAP100",
    "india vix": "VIX",
}
CHAIN_FOR = ("NIFTY", "BANKNIFTY")


# ------------------------------------------------------------------ helpers
def log(*a):
    print(*a, file=sys.stderr, flush=True)


def f(x, default=None):
    try:
        if x is None:
            return default
        s = str(x).strip().replace(",", "")
        if s in ("", "-", "NA", "nan"):
            return default
        return float(s)
    except ValueError:
        return default


def r2(x):
    return None if x is None else round(x, 2)


class NSE:
    def __init__(self):
        self.s = requests.Session()
        self.s.headers.update({"User-Agent": UA, "Accept": "*/*", "Accept-Language": "en-US,en;q=0.9",
                               "Referer": "https://www.nseindia.com/"})
        self.blocked = 0

    def get(self, path):
        url = BASE + path
        for attempt in range(4):
            try:
                r = self.s.get(url, timeout=40)
            except requests.RequestException as e:
                log("  network error", e, "retrying")
                time.sleep(2 + attempt * 3)
                continue
            if r.status_code == 200 and r.content:
                time.sleep(0.25)
                return r.content
            if r.status_code == 404:
                return None
            if r.status_code in (401, 403):
                self.blocked += 1
                log("  access denied", r.status_code, url)
                if self.blocked >= 6:
                    raise SystemExit("NSE is refusing requests from this machine (HTTP %s). "
                                     "See README: try again later or run the fetcher from an Indian IP." % r.status_code)
                time.sleep(5 + attempt * 5)
                continue
            log("  HTTP", r.status_code, url, "retrying")
            time.sleep(3 + attempt * 4)
        return None


def read_zip_csv(blob):
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        name = [n for n in z.namelist() if n.lower().endswith(".csv")][0]
        text = z.read(name).decode("utf-8", "replace")
    return list(csv.DictReader(io.StringIO(text)))


def norm_rows(rows):
    """Strip header/space noise so both UDiFF variants read the same."""
    out = []
    for r in rows:
        out.append({(k or "").strip(): (v or "").strip() for k, v in r.items()})
    return out


# ------------------------------------------------------------------ Black-Scholes IV
def _ncdf(x):
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


def bs_price(cp, S, K, T, v, r=RISK_FREE):
    if T <= 0 or v <= 0:
        return max(0.0, (S - K) if cp == "CE" else (K - S))
    d1 = (math.log(S / K) + (r + v * v / 2) * T) / (v * math.sqrt(T))
    d2 = d1 - v * math.sqrt(T)
    if cp == "CE":
        return S * _ncdf(d1) - K * math.exp(-r * T) * _ncdf(d2)
    return K * math.exp(-r * T) * _ncdf(-d2) - S * _ncdf(-d1)


def implied_vol(cp, S, K, T, price):
    if not (S and K and T and price) or price <= 0 or T <= 0:
        return None
    intrinsic = max(0.0, (S - K) if cp == "CE" else (K - S))
    if price <= intrinsic + 0.01:
        return None
    lo, hi = 0.005, 3.0
    for _ in range(70):
        mid = (lo + hi) / 2
        if bs_price(cp, S, K, T, mid) > price:
            hi = mid
        else:
            lo = mid
    v = (lo + hi) / 2
    return None if v > 2.95 or v < 0.01 else v


# ------------------------------------------------------------------ parsing one day
def parse_cm(rows):
    """-> {symbol: (o,h,l,c,v,prevclose)} for EQ/BE/BZ series."""
    out = {}
    for r in rows:
        series = r.get("SctySrs") or r.get("SERIES")
        if series not in ("EQ", "BE", "BZ", "SM", "ST"):
            continue
        sym = r.get("TckrSymb") or r.get("SYMBOL")
        c = f(r.get("ClsPric") or r.get("CLOSE"))
        if not sym or c is None:
            continue
        if sym in out and series != "EQ":
            continue
        out[sym] = (f(r.get("OpnPric") or r.get("OPEN"), c), f(r.get("HghPric") or r.get("HIGH"), c),
                    f(r.get("LwPric") or r.get("LOW"), c), c,
                    f(r.get("TtlTradgVol") or r.get("TOTTRDQTY"), 0) or 0,
                    f(r.get("PrvsClsgPric") or r.get("PREVCLOSE")))
    return out


def parse_fo(rows, tdate):
    """Split the F&O bhavcopy into futures and options records."""
    futs = defaultdict(list)    # sym -> [(expiry, o,h,l,c,settle,oi,chg,vol,lot,und)]
    opts = defaultdict(list)    # sym -> [(expiry, K, CE/PE, close, settle, oi, chg, vol, und)]
    kinds = {}
    for r in rows:
        tp = r.get("FinInstrmTp") or r.get("INSTRUMENT")
        sym = r.get("TckrSymb") or r.get("SYMBOL")
        exp = (r.get("XpryDt") or r.get("EXPIRY_DT") or "")[:10]
        if not sym or not exp:
            continue
        try:
            exp = dt.date.fromisoformat(exp).isoformat()
        except ValueError:
            try:
                exp = dt.datetime.strptime(exp, "%d-%b-%Y").date().isoformat()
            except ValueError:
                continue
        c = f(r.get("ClsPric") or r.get("CLOSE"))
        settle = f(r.get("SttlmPric") or r.get("SETTLE_PR"), c)
        oi = f(r.get("OpnIntrst") or r.get("OPEN_INT"), 0) or 0
        chg = f(r.get("ChngInOpnIntrst") or r.get("CHG_IN_OI"), 0) or 0
        vol = f(r.get("TtlTradgVol") or r.get("CONTRACTS"), 0) or 0
        und = f(r.get("UndrlygPric"))
        lot = f(r.get("NewBrdLotQty"))
        if tp in ("STF", "IDF", "FUTSTK", "FUTIDX"):
            kinds[sym] = "index" if tp in ("IDF", "FUTIDX") else "stock"
            futs[sym].append((exp, f(r.get("OpnPric") or r.get("OPEN"), c), f(r.get("HghPric") or r.get("HIGH"), c),
                              f(r.get("LwPric") or r.get("LOW"), c), c, settle, oi, chg, vol, lot, und))
        elif tp in ("STO", "IDO", "OPTSTK", "OPTIDX"):
            cp = (r.get("OptnTp") or r.get("OPTION_TYP") or "").upper()
            k = f(r.get("StrkPric") or r.get("STRIKE_PR"))
            if cp in ("CE", "PE") and k:
                opts[sym].append((exp, k, cp, c, settle, oi, chg, vol, und))
    return futs, opts, kinds


def fut_record(tdate, contracts):
    contracts = sorted(c for c in contracts if c[0] >= tdate)
    if not contracts:
        return None, None
    near = contracts[0]
    total_oi = sum(c[6] for c in contracts)
    total_chg = sum(c[7] for c in contracts)
    exp, o, h, l, c, settle, oi, chg, vol, lot, und = near
    rec = [tdate, r2(o), r2(h), r2(l), r2(c), r2(settle), int(oi), int(chg), int(vol), exp,
           int(total_oi), int(total_chg), r2(und)]
    nxt = contracts[1][0] if len(contracts) > 1 else None
    return rec, {"lot": int(lot) if lot else None, "expiry": exp, "nextExpiry": nxt}


def option_summary(tdate, recs, spot_hint=None):
    """ATM straddle, IV, PCR and max pain for the nearest usable expiry."""
    if not recs:
        return None
    by_exp = defaultdict(list)
    for x in recs:
        if x[0] >= tdate:
            by_exp[x[0]].append(x)
    if not by_exp:
        return None
    t0 = dt.date.fromisoformat(tdate)
    exps = sorted(by_exp)
    exp = exps[0]
    if (dt.date.fromisoformat(exp) - t0).days < 2 and len(exps) > 1:
        exp = exps[1]          # skip an expiry that is too close to price meaningfully
    rows = by_exp[exp]
    und = next((x[8] for x in rows if x[8]), None) or spot_hint
    if not und:
        return None
    strikes = sorted({x[1] for x in rows})
    atm = min(strikes, key=lambda k: abs(k - und))
    ce = next((x for x in rows if x[1] == atm and x[2] == "CE"), None)
    pe = next((x for x in rows if x[1] == atm and x[2] == "PE"), None)
    dte = max((dt.date.fromisoformat(exp) - t0).days, 0)
    T = max(dte, 0.5) / 365
    ivs = []
    for leg, cp in ((ce, "CE"), (pe, "PE")):
        if leg:
            px = leg[4] or leg[3]
            v = implied_vol(cp, und, atm, T, px)
            if v:
                ivs.append(v)
    iv = sum(ivs) / len(ivs) * 100 if ivs else None
    ce_oi = sum(x[5] for x in rows if x[2] == "CE")
    pe_oi = sum(x[5] for x in rows if x[2] == "PE")
    # max pain: strike where option writers pay the least at expiry
    oi_ce = defaultdict(float); oi_pe = defaultdict(float)
    for x in rows:
        (oi_ce if x[2] == "CE" else oi_pe)[x[1]] += x[5]
    best, pain = None, None
    for k in strikes:
        p = sum(o * max(0, k - s) for s, o in oi_ce.items()) + sum(o * max(0, s - k) for s, o in oi_pe.items())
        if pain is None or p < pain:
            best, pain = k, p
    # strongest call / put OI walls
    ce_wall = max(oi_ce.items(), key=lambda kv: kv[1])[0] if oi_ce else None
    pe_wall = max(oi_pe.items(), key=lambda kv: kv[1])[0] if oi_pe else None
    return {"date": tdate, "expiry": exp, "dte": dte, "und": r2(und), "atm": atm,
            "ce": r2(ce[4] or ce[3]) if ce else None, "pe": r2(pe[4] or pe[3]) if pe else None,
            "iv": r2(iv), "pcr": r2(pe_oi / ce_oi) if ce_oi else None, "maxPain": best,
            "callWall": ce_wall, "putWall": pe_wall, "strikeStep": r2(min((b - a for a, b in zip(strikes, strikes[1:])), default=0))}


def chain_table(tdate, recs, n_exp=2, band=0.08):
    by_exp = defaultdict(list)
    for x in recs:
        if x[0] >= tdate:
            by_exp[x[0]].append(x)
    out = []
    for exp in sorted(by_exp)[:n_exp]:
        rows = by_exp[exp]
        und = next((x[8] for x in rows if x[8]), None)
        if not und:
            continue
        table = defaultdict(lambda: [None] * 9)
        for e, k, cp, c, settle, oi, chg, vol, u in rows:
            if abs(k / und - 1) > band:
                continue
            t = table[k]
            t[0] = k
            j = 1 if cp == "CE" else 5
            t[j], t[j + 1], t[j + 2], t[j + 3] = r2(settle or c), int(oi), int(chg), int(vol)
        out.append({"expiry": exp, "und": r2(und), "rows": [table[k] for k in sorted(table)]})
    return out


def parse_indices(text):
    out = {}
    for r in csv.DictReader(io.StringIO(text)):
        r = {(k or "").strip(): (v or "").strip() for k, v in r.items()}
        name = (r.get("Index Name") or "").strip().lower()
        key = INDEX_MAP.get(name)
        if not key:
            continue
        c = f(r.get("Closing Index Value"))
        if c is None:
            continue
        out[key] = (f(r.get("Open Index Value"), c) or c, f(r.get("High Index Value"), c) or c,
                    f(r.get("Low Index Value"), c) or c, c, f(r.get("Volume"), 0) or 0)
    return out


# ------------------------------------------------------------------ main build
def trading_days(start, end):
    """Every calendar day: NSE holds special weekend sessions (Budget day, Muhurat trading).
    Days without a bhavcopy simply return 404 and are skipped."""
    d = start
    while d <= end:
        yield d
        d += dt.timedelta(days=1)


def load_state(out):
    for name in ("market.json.gz", "market.json"):
        p = os.path.join(out, name)
        if os.path.exists(p):
            op = gzip.open if name.endswith(".gz") else open
            with op(p, "rt", encoding="utf-8") as fh:
                return json.load(fh)
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data")
    ap.add_argument("--rebuild", action="store_true")
    ap.add_argument("--today", help="YYYY-MM-DD (testing)")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    today = dt.date.fromisoformat(a.today) if a.today else (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=5, minutes=30)).date()
    state = None if a.rebuild else load_state(a.out)
    nse = NSE()

    series = {}                     # key -> dict
    last_date = None
    if state:
        series = state.get("series", {})
        last_date = state.get("asOf")
        log("Loaded saved history to", last_date, "-", len(series), "series")

    spot_start = dt.date.fromisoformat(last_date) + dt.timedelta(days=1) if last_date else today - dt.timedelta(days=SPOT_DAYS_CAL)
    fo_start = dt.date.fromisoformat(last_date) + dt.timedelta(days=1) if last_date else today - dt.timedelta(days=FO_DAYS_CAL)
    days = list(trading_days(spot_start, today))
    if not days:
        log("Already up to date.")
    log("Fetching", len(days), "weekdays from", spot_start, "to", today)

    cm_by_day, idx_by_day, fo_by_day = {}, {}, {}
    for d in days:
        ymd, dmy = d.strftime("%Y%m%d"), d.strftime("%d%m%Y")
        blob = nse.get(f"/content/cm/BhavCopy_NSE_CM_0_0_0_{ymd}_F_0000.csv.zip")
        if not blob:
            continue                 # holiday / weekend / not yet published
        cm_by_day[d.isoformat()] = parse_cm(norm_rows(read_zip_csv(blob)))
        it = nse.get(f"/content/indices/ind_close_all_{dmy}.csv")
        if it:
            idx_by_day[d.isoformat()] = parse_indices(it.decode("utf-8", "replace"))
        if d >= fo_start:
            fb = nse.get(f"/content/fo/BhavCopy_NSE_FO_0_0_0_{ymd}_F_0000.csv.zip")
            if fb:
                fo_by_day[d.isoformat()] = norm_rows(read_zip_csv(fb))
        log("  ", d.isoformat(), "cash", len(cm_by_day[d.isoformat()]), "| index", len(idx_by_day.get(d.isoformat(), {})),
            "| F&O", "yes" if d.isoformat() in fo_by_day else "-")

    if not cm_by_day and not state:
        raise SystemExit("No data downloaded. NSE may be blocking this machine or the dates are holidays.")

    # ---- F&O universe from the latest F&O file we have
    latest_fo = None
    meta_fut = state.get("futMeta", {}) if state else {}
    universe_kind = {k: v["kind"] for k, v in series.items()}
    parsed_fo = {}
    for d in sorted(fo_by_day):
        futs, opts, kinds = parse_fo(fo_by_day[d], d)
        parsed_fo[d] = (futs, opts, kinds)
        latest_fo = d
    if latest_fo:
        kinds = parsed_fo[latest_fo][2]
        # drop stocks that have left the F&O segment
        for k in list(series):
            if series[k]["kind"] == "stock" and k not in kinds:
                del series[k]
        for sym, kind in kinds.items():
            universe_kind[sym] = kind

    def ensure(key, kind):
        if key not in series:
            series[key] = {"kind": kind, "bars": [], "fut": [], "ivHist": []}
        return series[key]

    # ---- cash bars with corporate-action adjustment
    stock_syms = {k for k, v in universe_kind.items() if v == "stock"}
    for d in sorted(cm_by_day):
        day = cm_by_day[d]
        # A corporate action affects a handful of stocks on a day. If many stocks disagree with the
        # stored previous close, a trading session is missing from our history, not a split.
        n_seen = n_jump = 0
        for sym in stock_syms:
            if sym in day and sym in series and series[sym]["bars"] and day[sym][5] and series[sym]["bars"][-1][4]:
                n_seen += 1
                if abs(day[sym][5] / series[sym]["bars"][-1][4] - 1) > 0.03:
                    n_jump += 1
        allow_adjust = not (n_seen and n_jump > max(8, 0.1 * n_seen))
        if not allow_adjust:
            log(f"  {d}: {n_jump} of {n_seen} stocks differ from the stored previous close; "
                "treating it as a missed session, not corporate actions")
        for sym in stock_syms:
            if sym not in day:
                continue
            o, h, l, c, v, prev = day[sym]
            s = ensure(sym, "stock")
            bars = s["bars"]
            if allow_adjust and bars and prev and bars[-1][4]:
                factor = prev / bars[-1][4]
                if abs(factor - 1) > 0.03:          # split/bonus/rights: NSE adjusts prev close on ex-date
                    log("  adjusting", sym, "history by", round(factor, 4), "on", d)
                    for b in bars:
                        b[1], b[2], b[3], b[4] = r2(b[1] * factor), r2(b[2] * factor), r2(b[3] * factor), r2(b[4] * factor)
                        b[5] = int(b[5] / factor) if factor else b[5]
            if bars and bars[-1][0] == d:
                bars.pop()
            bars.append([d, r2(o), r2(h), r2(l), r2(c), int(v)])

    # ---- indices
    for d in sorted(idx_by_day):
        for key, (o, h, l, c, v) in idx_by_day[d].items():
            s = ensure(key, "vix" if key == "VIX" else ("sector" if key.startswith("SECT:") else "index"))
            if s["bars"] and s["bars"][-1][0] == d:
                s["bars"].pop()
            s["bars"].append([d, r2(o), r2(h), r2(l), r2(c), int(v)])

    # ---- futures, option summaries, IV history, index chains
    chains = state.get("chains", {}) if state else {}
    for d in sorted(parsed_fo):
        futs, opts, kinds = parsed_fo[d]
        for sym, contracts in futs.items():
            if sym not in universe_kind:
                continue
            s = ensure(sym, universe_kind[sym])
            rec, m = fut_record(d, contracts)
            if not rec:
                continue
            if s["fut"] and s["fut"][-1][0] == d:
                s["fut"].pop()
            s["fut"].append(rec)
            meta_fut[sym] = m
        for sym, recs in opts.items():
            if sym not in series:
                continue
            spot = series[sym]["bars"][-1][4] if series[sym]["bars"] else None
            summ = option_summary(d, recs, spot)
            if summ:
                series[sym]["opt"] = summ
                if summ.get("iv"):
                    ih = series[sym]["ivHist"]
                    if ih and ih[-1][0] == d:
                        ih.pop()
                    ih.append([d, summ["iv"]])
        if d == latest_fo:
            chains = {sym: chain_table(d, opts.get(sym, [])) for sym in CHAIN_FOR if opts.get(sym)}

    # ---- trim
    for s in series.values():
        s["bars"] = s["bars"][-KEEP_SPOT:]
        s["fut"] = s["fut"][-KEEP_FUT:]
        s["ivHist"] = s["ivHist"][-KEEP_IV:]
    series = {k: v for k, v in series.items() if v["bars"] or v["fut"]}

    # ---- ban list (applies to the next trading session)
    ban = []
    bl = nse.get("/content/fo/fo_secban.csv")
    if bl:
        for line in bl.decode("utf-8", "replace").splitlines()[1:]:
            parts = [p.strip() for p in line.split(",")]
            if len(parts) >= 2 and parts[-1]:
                ban.append(parts[-1])

    as_of = max([s["bars"][-1][0] for s in series.values() if s["bars"]] or [last_date])

    # ---- participant OI, FII/DII flows, corporate events, holidays, macro events (all optional)
    extra = {}
    try:
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import nse_extras
        ref = series.get("NIFTY") or next((v for v in series.values() if v["fut"]), {"fut": []})
        fo_dates = [r[0] for r in ref["fut"]][-90:]
        extra = nse_extras.build(nse, state, as_of, fo_dates, [k for k, v in series.items() if v["kind"] == "stock"],
                                 os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    except Exception as e:
        log("Extras failed (prices are unaffected):", repr(e))
        extra = {k: state.get(k) for k in ("participantOI", "flows", "events", "holidays", "macro")} if state else {}
    out = {
        "v": 2,
        "source": "NSE end-of-day bhavcopy (cash, F&O) and index closing values",
        "asOf": as_of,
        "generated": dt.datetime.now(dt.timezone.utc).replace(microsecond=0, tzinfo=None).isoformat() + "Z",
        "benchmark": "NIFTY",
        "ban": sorted(set(ban)),
        "futMeta": meta_fut,
        "chains": chains,
        "series": series,
    }
    out.update({k: v for k, v in extra.items() if v is not None})
    with open(os.path.join(a.out, "market.json"), "w", encoding="utf-8") as fh:
        json.dump(out, fh, separators=(",", ":"))
    with gzip.open(os.path.join(a.out, "market.json.gz"), "wt", encoding="utf-8") as fh:
        json.dump(out, fh, separators=(",", ":"))
    n_st = sum(1 for s in series.values() if s["kind"] == "stock")
    n_fut = sum(1 for s in series.values() if s["fut"])
    log(f"Wrote market.json: as of {as_of}, {n_st} F&O stocks, {n_fut} with futures, ban list {len(ban)}")
    with open(os.path.join(a.out, "status.json"), "w") as fh:
        json.dump({"asOf": as_of, "generated": out["generated"], "stocks": n_st, "futures": n_fut,
                   "ban": out["ban"]}, fh, indent=1)


if __name__ == "__main__":
    main()
