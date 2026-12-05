"""One-off check of which extra data sources this machine can reach. Prints status and a short sample."""
import requests, time, datetime as dt
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
s = requests.Session(); s.headers.update({"User-Agent": UA, "Accept": "*/*", "Accept-Language": "en-US,en;q=0.9"})
def show(name, url, **kw):
    try:
        r = s.get(url, timeout=25, **kw)
        body = r.text[:220].replace("\n", " ")
        print(f"{name}: HTTP {r.status_code}, {len(r.content)} bytes | {body}")
    except Exception as e:
        print(f"{name}: ERROR {type(e).__name__}: {str(e)[:120]}")
    time.sleep(0.7)
d = dt.date(2026, 12, 4)
show("nse participant OI (archive)", f"https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_{d:%d%m%Y}.csv")
show("nse participant vol (archive)", f"https://nsearchives.nseindia.com/content/nsccl/fao_participant_vol_{d:%d%m%Y}.csv")
show("nse fii derivatives stats (archive)", f"https://nsearchives.nseindia.com/content/fo/fii_stats_{d:%d-%b-%Y}.xls")
show("nse home (cookie)", "https://www.nseindia.com/")
nse_api = {"Referer": "https://www.nseindia.com/", "Accept": "application/json,text/plain,*/*"}
show("nse api fii/dii", "https://www.nseindia.com/api/fiidiiTradeReact", headers=nse_api)
show("nse api event calendar", "https://www.nseindia.com/api/event-calendar", headers=nse_api)
show("nse api corporate actions", "https://www.nseindia.com/api/corporates-corporateActions?index=equities", headers=nse_api)
show("nse api board meetings", "https://www.nseindia.com/api/corporate-board-meetings?index=equities", headers=nse_api)
show("nse api holidays", "https://www.nseindia.com/api/holiday-master?type=trading", headers=nse_api)
bse = {"Referer": "https://www.bseindia.com/", "Origin": "https://www.bseindia.com", "Accept": "application/json"}
show("bse forthcoming results", "https://api.bseindia.com/BseIndiaAPI/api/Corpforthresults/w", headers=bse)
for sym in ["%5EGSPC", "ES%3DF", "NQ%3DF", "%5EN225", "%5EHSI", "BZ%3DF", "USDINR%3DX", "DX-Y.NYB", "%5ENSEI", "%5EINDIAVIX"]:
    show("yahoo " + sym, f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}?range=5d&interval=1d")
show("nseix home", "https://www.nseix.com/")
show("giftcitynifty", "https://giftcitynifty.com/")
