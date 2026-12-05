"""
Extra NSE data for DalalDesk, used by fetch_nse.py:
  * participant-wise open interest (archive file, one per day) -> who is long/short index futures
  * FII/DII cash-market flows (NSE API, latest day; history builds up day by day)
  * upcoming results, board meetings and corporate-action ex-dates for F&O stocks (NSE API)
  * trading holidays (NSE API)
  * scheduled macro events (config/macro_events.json in this repo)
Every part is optional: if a source fails, the rest of the data is still written.
"""
import csv, datetime as dt, io, json, os, sys, time

import requests

API_BASE = os.environ.get("NSE_API_BASE", "https://www.nseindia.com").rstrip("/")
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")
PARTICIPANTS = ("Client", "DII", "FII", "Pro")


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def _int(x):
    try:
        return int(float(str(x).replace(",", "").strip() or 0))
    except ValueError:
        return 0


def _date(s):
    s = (s or "").strip()
    for fmt in ("%d-%b-%Y", "%d %b %Y", "%Y-%m-%d", "%d-%m-%Y"):
        try:
            return dt.datetime.strptime(s, fmt).date().isoformat()
        except ValueError:
            pass
    return None


# ------------------------------------------------------------------ participant-wise OI
def parse_participant_oi(text):
    rows = list(csv.reader(io.StringIO(text)))
    head = next((i for i, r in enumerate(rows) if r and r[0].strip().lower().startswith("client type")), None)
    if head is None:
        return None
    cols = [c.strip().lower() for c in rows[head]]

    def col(*words):
        for i, c in enumerate(cols):
            if all(w in c for w in words):
                return i
        return None

    idx = {"fiL": col("future index long"), "fiS": col("future index short"),
           "fsL": col("future stock long"), "fsS": col("future stock short"),
           "ciL": col("option index call long"), "piL": col("option index put long"),
           "ciS": col("option index call short"), "piS": col("option index put short"),
           "totL": col("total long"), "totS": col("total short")}
    out = {}
    for r in rows[head + 1:]:
        if not r or not r[0].strip():
            continue
        name = r[0].strip()
        key = next((p for p in PARTICIPANTS if name.lower() == p.lower()), None)
        if not key:
            continue
        out[key] = {k: _int(r[i]) if i is not None and i < len(r) else 0 for k, i in idx.items()}
    return out or None


def participant_oi(nse, dates):
    """nse: the archive client from fetch_nse.py; dates: ISO dates to fetch. -> {date: {...}}"""
    got = {}
    for d in dates:
        dd = dt.date.fromisoformat(d)
        blob = nse.get(f"/content/nsccl/fao_participant_oi_{dd:%d%m%Y}.csv")
        if not blob:
            continue
        p = parse_participant_oi(blob.decode("utf-8", "replace"))
        if p:
            got[d] = p
    return got


# ------------------------------------------------------------------ NSE API (needs the site's cookies)
class NseApi:
    def __init__(self):
        self.s = requests.Session()
        self.s.headers.update({"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9"})
        self.ok = False      # becomes True once any API call returns data
        self.fails = 0
        for attempt in range(3):   # the home page sets the cookies the API needs; it sometimes refuses the first visit
            try:
                r = self.s.get(API_BASE + "/", timeout=25,
                               headers={"Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"})
                log("  NSE website visit: HTTP", r.status_code)
                if r.status_code == 200:
                    break
            except requests.RequestException as e:
                log("  NSE website visit failed:", e)
            time.sleep(3 + attempt * 4)

    def get(self, path):
        if self.fails >= 3 and not self.ok:
            return None          # the API is clearly refusing us today; stop asking
        for attempt in range(3):
            try:
                r = self.s.get(API_BASE + path, timeout=30,
                               headers={"Referer": API_BASE + "/", "Accept": "application/json,text/plain,*/*"})
                if r.status_code == 200 and r.text.strip()[:1] in "[{":
                    time.sleep(0.6)
                    self.ok = True
                    return r.json()
                log("  NSE API", path, "HTTP", r.status_code)
            except (requests.RequestException, ValueError) as e:
                log("  NSE API", path, "error", e)
            time.sleep(2 + attempt * 3)
        self.fails += 1
        return None


def fii_dii(api):
    rows = api.get("/api/fiidiiTradeReact") or []
    day, out = None, {}
    for r in rows:
        cat = (r.get("category") or "").upper()
        key = "FII" if "FII" in cat or "FPI" in cat else "DII" if "DII" in cat else None
        if not key:
            continue
        day = _date(r.get("date")) or day
        out[key] = {"buy": float(r.get("buyValue") or 0), "sell": float(r.get("sellValue") or 0), "net": float(r.get("netValue") or 0)}
    if not day or not out:
        return None
    return [day, out.get("FII", {}).get("net"), out.get("DII", {}).get("net"),
            out.get("FII", {}).get("buy"), out.get("FII", {}).get("sell"),
            out.get("DII", {}).get("buy"), out.get("DII", {}).get("sell")]


def corporate_events(api, fno, as_of, horizon_days=60):
    """Upcoming results / board meetings / ex-dates for F&O stocks."""
    end = (dt.date.fromisoformat(as_of) + dt.timedelta(days=horizon_days)).isoformat()
    ev = {}

    def add(sym, date, typ, desc):
        if sym not in fno or not date or date <= as_of or date > end:
            return
        lst = ev.setdefault(sym, [])
        if not any(e["date"] == date and e["type"] == typ for e in lst):
            lst.append({"date": date, "type": typ, "desc": (desc or "")[:160]})

    for r in api.get("/api/corporate-board-meetings?index=equities") or []:
        text = f"{r.get('bm_purpose', '')} {r.get('bm_desc', '')}".lower()
        typ = "Results" if "result" in text else "Board meeting"
        add(r.get("bm_symbol"), _date(r.get("bm_date")), typ, r.get("bm_purpose") or r.get("bm_desc"))
    for r in api.get("/api/event-calendar") or []:
        text = f"{r.get('purpose', '')} {r.get('bm_desc', '')}".lower()
        typ = "Results" if "result" in text else "Board meeting"
        add(r.get("symbol"), _date(r.get("date")), typ, r.get("purpose"))
    for r in api.get("/api/corporates-corporateActions?index=equities") or []:
        subj = r.get("subject") or ""
        low = subj.lower()
        kind = "Split" if "split" in low else "Bonus" if "bonus" in low else "Dividend" if "dividend" in low else "Rights" if "rights" in low else "Corporate action"
        add(r.get("symbol"), _date(r.get("exDate")), "Ex-date: " + kind, subj)
    for lst in ev.values():
        lst.sort(key=lambda e: e["date"])
    return ev


def holidays(api, as_of):
    data = api.get("/api/holiday-master?type=trading") or {}
    seen, out = set(), []
    for seg in ("FO", "CM"):
        for r in data.get(seg) or []:
            d = _date(r.get("tradingDate"))
            if d and d > as_of and d not in seen:
                seen.add(d)
                out.append({"date": d, "desc": r.get("description") or "Holiday"})
    return sorted(out, key=lambda x: x["date"])[:15]


def macro_events(repo_root, as_of):
    p = os.path.join(repo_root, "config", "macro_events.json")
    try:
        with open(p, encoding="utf-8") as fh:
            evs = json.load(fh).get("events", [])
    except (OSError, ValueError) as e:
        log("  macro events file not read:", e)
        return []
    return [e for e in evs if e.get("date", "") > as_of][:12]


# ------------------------------------------------------------------ combine
def build(nse, state, as_of, fo_dates, fno_symbols, repo_root):
    """Returns the extra fields for market.json, carrying history forward from the saved state."""
    state = state or {}
    extra = {}
    # participant OI: backfill whatever days we do not have yet (up to the F&O history we keep)
    pois = {d: v for d, v in (state.get("participantOI") or [])}
    want = [d for d in fo_dates if d not in pois]
    if want:
        log(f"  participant OI: fetching {len(want)} day(s)")
        pois.update(participant_oi(nse, want))
    extra["participantOI"] = [[d, pois[d]] for d in sorted(pois)][-90:]

    api = NseApi()
    flows = {r[0]: r for r in (state.get("flows") or [])}
    f = fii_dii(api)
    if f:
        flows[f[0]] = f
    try:
        ev = corporate_events(api, set(fno_symbols), as_of)
        extra["events"] = {"asOf": as_of, "bySymbol": ev} if (ev or api.ok) else state.get("events")
    except Exception as e:      # never let a format change break the daily data
        log("  corporate events failed:", e)
        extra["events"] = state.get("events")
    try:
        extra["holidays"] = holidays(api, as_of) or state.get("holidays")
    except Exception as e:
        log("  holidays failed:", e)
        extra["holidays"] = state.get("holidays")
    if not api.ok:
        log("  NSE API refused every request today; kept the last saved events and holidays")
    extra["flows"] = [flows[d] for d in sorted(flows)][-120:]
    extra["macro"] = macro_events(repo_root, as_of)
    n_ev = sum(len(v) for v in (extra.get("events") or {}).get("bySymbol", {}).values()) if extra.get("events") else 0
    log(f"  extras: participant OI {len(extra['participantOI'])} days, flows {len(extra['flows'])} days, "
        f"{n_ev} corporate events, {len(extra.get('holidays') or [])} holidays, {len(extra['macro'])} macro events")
    return extra
