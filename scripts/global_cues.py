#!/usr/bin/env python3
"""
Morning global cues for DalalDesk: the latest close and change of the markets that move Indian
stocks overnight. Runs before the Indian open and writes global.json.

Usage: python scripts/global_cues.py --out morning
"""
import argparse, datetime as dt, json, os, sys, time

import requests

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
TICKERS = [
    ("^GSPC", "S&P 500", "US"), ("^IXIC", "Nasdaq Composite", "US"), ("^DJI", "Dow Jones", "US"),
    ("ES=F", "S&P 500 futures", "US futures"), ("NQ=F", "Nasdaq 100 futures", "US futures"),
    ("^N225", "Nikkei 225", "Asia"), ("^HSI", "Hang Seng", "Asia"), ("^KS11", "KOSPI", "Asia"),
    ("000001.SS", "Shanghai Composite", "Asia"), ("^STOXX50E", "Euro Stoxx 50", "Europe"), ("^FTSE", "FTSE 100", "Europe"),
    ("BZ=F", "Brent crude", "Commodities"), ("GC=F", "Gold", "Commodities"),
    ("USDINR=X", "USD/INR", "Currency"), ("DX-Y.NYB", "US dollar index", "Currency"), ("^TNX", "US 10-year yield", "Rates"),
    ("^NSEI", "NIFTY 50 (last close)", "India"), ("^NSEBANK", "NIFTY Bank (last close)", "India"), ("^INDIAVIX", "India VIX (last close)", "India"),
]


def quote(s, sym):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{requests.utils.quote(sym)}?range=10d&interval=1d"
    for attempt in range(3):
        try:
            r = s.get(url, timeout=20)
            if r.status_code == 200:
                res = r.json()["chart"]["result"][0]
                ts = res.get("timestamp") or []
                closes = res["indicators"]["quote"][0].get("close") or []
                pts = [(t, c) for t, c in zip(ts, closes) if c is not None]
                meta = res.get("meta", {})
                if len(pts) < 2:
                    return None
                # the last daily bar is the latest session (Yahoo updates its close while a market is open)
                last_t, last_c = pts[-1]
                prev_c = pts[-2][1]
                when = dt.datetime.fromtimestamp(meta.get("regularMarketTime") or last_t, dt.timezone.utc)
                return {"close": round(last_c, 4), "prevClose": round(prev_c, 4),
                        "chgPct": round((last_c / prev_c - 1) * 100, 2) if prev_c else None,
                        "asOf": when.replace(microsecond=0, tzinfo=None).isoformat() + "Z"}
        except (requests.RequestException, KeyError, IndexError, TypeError, ValueError) as e:
            print("  ", sym, "error", e, file=sys.stderr)
        time.sleep(1 + attempt * 2)
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="morning")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    s = requests.Session()
    s.headers.update({"User-Agent": UA, "Accept": "application/json"})
    rows = []
    for sym, name, group in TICKERS:
        q = quote(s, sym)
        if q:
            rows.append({"sym": sym, "name": name, "group": group, **q})
        time.sleep(0.4)
    out = {"generated": dt.datetime.now(dt.timezone.utc).replace(microsecond=0, tzinfo=None).isoformat() + "Z",
           "source": "Yahoo Finance daily chart data", "quotes": rows}
    with open(os.path.join(a.out, "global.json"), "w") as fh:
        json.dump(out, fh, indent=1)
    print(f"global.json: {len(rows)} of {len(TICKERS)} markets", file=sys.stderr)
    if len(rows) < len(TICKERS) // 2:
        sys.exit("Too few markets fetched")


if __name__ == "__main__":
    main()
