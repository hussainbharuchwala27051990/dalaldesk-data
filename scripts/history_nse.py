#!/usr/bin/env python3
"""
Download several years of NSE end-of-day history for backtesting the Focus book.

Saves <out>/history.json.gz:
  dates   — every trading date
  index   — NIFTY 50, Nifty200 Momentum 30 and Nifty Midcap 100 closes per date (benchmarks)
  fno     — the F&O stock universe as it was each week (point in time, so no survivorship bias)
  stocks  — split/bonus-adjusted daily bars [date, o, h, l, c, volume] for every stock that was in F&O
            at any time in the period

Resumable: rerunning only downloads dates that are missing.
Usage: python scripts/history_nse.py --out hist --years 5
"""
import argparse, datetime as dt, gzip, json, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from fetch_nse import NSE, read_zip_csv, norm_rows, parse_cm, parse_fo, f, log  # noqa: E402

BENCH = {"nifty 50": "NIFTY", "nifty200 momentum 30": "MOM30", "nifty midcap 100": "MIDCAP100"}
MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]


def cash_day(nse, d):
    ymd = d.strftime("%Y%m%d")
    blob = nse.get(f"/content/cm/BhavCopy_NSE_CM_0_0_0_{ymd}_F_0000.csv.zip")
    if not blob:   # files before July 2024 use the older format
        blob = nse.get(f"/content/historical/EQUITIES/{d.year}/{MON[d.month-1]}/cm{d.strftime('%d')}{MON[d.month-1]}{d.year}bhav.csv.zip")
    return parse_cm(norm_rows(read_zip_csv(blob))) if blob else None


def fo_universe(nse, d):
    ymd = d.strftime("%Y%m%d")
    blob = nse.get(f"/content/fo/BhavCopy_NSE_FO_0_0_0_{ymd}_F_0000.csv.zip")
    if not blob:
        blob = nse.get(f"/content/historical/DERIVATIVES/{d.year}/{MON[d.month-1]}/fo{d.strftime('%d')}{MON[d.month-1]}{d.year}bhav.csv.zip")
    if not blob:
        return None
    futs, _opts, kinds = parse_fo(norm_rows(read_zip_csv(blob)), d.isoformat())
    return sorted(s for s, k in kinds.items() if k == "stock")


def bench_day(nse, d):
    blob = nse.get(f"/content/indices/ind_close_all_{d.strftime('%d%m%Y')}.csv")
    if not blob:
        return {}
    import csv, io
    out = {}
    for r in csv.DictReader(io.StringIO(blob.decode("utf-8", "replace"))):
        r = {(k or "").strip(): (v or "").strip() for k, v in r.items()}
        key = BENCH.get((r.get("Index Name") or "").strip().lower())
        c = f(r.get("Closing Index Value"))
        if key and c:
            out[key] = c
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="hist")
    ap.add_argument("--years", type=float, default=5)
    ap.add_argument("--no-download", action="store_true", help="only rebuild history.json.gz from raw.json.gz")
    ap.add_argument("--warmup-days", type=int, default=330, help="extra calendar days before the test for averages")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    raw_path = os.path.join(a.out, "raw.json.gz")
    raw = {"cash": {}, "bench": {}, "fno": {}, "tried": []}
    if os.path.exists(raw_path):
        with gzip.open(raw_path, "rt") as fh:
            raw = json.load(fh)
        log("Resuming:", len(raw["cash"]), "cash days saved")
    today = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=5, minutes=30)).date()
    start = today - dt.timedelta(days=int(a.years * 365.25) + a.warmup_days)
    tried = set(raw.get("tried", []))
    nse = NSE()
    def save():
        raw["tried"] = sorted(tried)
        with gzip.open(raw_path, "wt") as fh:
            json.dump(raw, fh)
    # ---- pass 1: the F&O stock list for every week (first trading day that has an F&O file)
    d = start - dt.timedelta(days=start.weekday())
    while d <= today and not a.no_download:
        wk = d.isocalendar()[:2]; key = f"{wk[0]}-W{wk[1]:02d}"
        if key not in raw["fno"]:
            for k in range(5):
                day = d + dt.timedelta(days=k)
                if day > today or day.isoformat() in tried:
                    continue
                u = fo_universe(nse, day)
                if u:
                    raw["fno"][key] = {"date": day.isoformat(), "stocks": u}
                    log("  F&O universe", key, day.isoformat(), len(u))
                    break
        d += dt.timedelta(days=7)
    save()
    ever = set()
    for w in raw["fno"].values():
        ever.update(w["stocks"])
    log("Stocks in F&O at some point:", len(ever))
    # ---- pass 2: daily cash bars (only those stocks) and benchmark index closes
    d, n_new = start, 0
    while d <= today and not a.no_download:
        iso = d.isoformat()
        if d.weekday() < 5 and iso not in raw["cash"] and iso not in tried:
            day = cash_day(nse, d)
            if day:
                raw["cash"][iso] = {s: [round(v, 2) if isinstance(v, float) else v for v in t] for s, t in day.items() if s in ever}
                b = bench_day(nse, d)
                if b:
                    raw["bench"][iso] = b
                n_new += 1
                log("  ", iso, "stocks", len(raw["cash"][iso]), "| benchmarks", len(b))
                if n_new % 100 == 0:
                    save()
            else:
                tried.add(iso)   # holiday
        d += dt.timedelta(days=1)
    raw["tried"] = sorted(tried)
    with gzip.open(raw_path, "wt") as fh:
        json.dump(raw, fh)
    if not raw["cash"]:
        raise SystemExit("No data downloaded: NSE may be blocking this machine.")

    # ---- build adjusted bars for every stock ever in F&O
    dates = sorted(raw["cash"])
    ever = set()
    for w in raw["fno"].values():
        ever.update(w["stocks"])
    bars = {s: [] for s in ever}
    factors = {s: [] for s in ever}   # (index in bars where the new basis starts, ratio)
    for iso in dates:
        day = raw["cash"][iso]
        # many disagreements with the stored close on one day mean a missing session, not corporate actions
        seen = jump = 0
        for s in ever:
            if s in day and bars[s] and day[s][5]:
                seen += 1
                if abs(day[s][5] / bars[s][-1][4] - 1) > 0.03:
                    jump += 1
        allow = not (seen and jump > max(8, 0.1 * seen))
        for s in ever:
            t = day.get(s)
            if not t:
                continue
            o, h, l, c, v, prev = t
            if allow and bars[s] and prev and bars[s][-1][4] and abs(prev / bars[s][-1][4] - 1) > 0.03:
                factors[s].append((len(bars[s]), prev / bars[s][-1][4]))
            bars[s].append([iso, o, h, l, c, v])
    stocks = {}
    for s in ever:
        b = bars[s]
        if len(b) < 60:
            continue
        mult, k, fs = 1.0, len(b) - 1, sorted(factors[s], reverse=True)
        j = 0
        for i in range(len(b) - 1, -1, -1):
            while j < len(fs) and fs[j][0] > i:
                mult *= fs[j][1]
                j += 1
            if mult != 1.0:
                b[i] = [b[i][0], round(b[i][1] * mult, 2), round(b[i][2] * mult, 2), round(b[i][3] * mult, 2),
                        round(b[i][4] * mult, 2), int(b[i][5] / mult)]
        stocks[s] = b
    index = {k: [[iso, raw["bench"][iso][k]] for iso in dates if iso in raw["bench"] and k in raw["bench"][iso]] for k in BENCH.values()}
    out = {"generated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "from": dates[0], "to": dates[-1],
           "dates": dates, "index": index, "fno": raw["fno"], "stocks": stocks,
           "adjustments": {s: len(v) for s, v in factors.items() if v}}
    with gzip.open(os.path.join(a.out, "history.json.gz"), "wt") as fh:
        json.dump(out, fh)
    log(f"history.json.gz: {len(dates)} days {dates[0]} → {dates[-1]}, {len(stocks)} stocks, "
        f"{len(raw['fno'])} weekly F&O lists, benchmarks {[k + ':' + str(len(v)) for k, v in index.items()]}")


if __name__ == "__main__":
    main()
