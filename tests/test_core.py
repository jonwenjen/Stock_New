"""Unit tests for the pure parts of the pipeline (no network)."""
import datetime as dt
import math

import numpy as np
import pandas as pd
import pytest

from pipeline import build, market, media, prices, scoring, twse, us_data
from pipeline import indicators as ind


def make_df(prices):
    c = pd.Series(prices, index=pd.bdate_range("2023-01-02", periods=len(prices)), dtype=float)
    return pd.DataFrame({"open": c, "high": c * 1.01, "low": c * 0.99, "close": c, "volume": 1e6})


def trend(n=400, drift=0.002, seed=1):
    rng = np.random.default_rng(seed)
    return 100 * np.exp(np.cumsum(drift + rng.normal(0, 0.012, n)))


# ---------------- indicators ----------------
def test_rsi_bounds_and_direction():
    up = ind.rsi(pd.Series(np.linspace(100, 200, 60)))
    down = ind.rsi(pd.Series(np.linspace(200, 100, 60)))
    assert up.iloc[-1] == 100 and down.iloc[-1] < 1
    noisy = ind.rsi(pd.Series(trend(300, 0)))
    assert noisy.dropna().between(0, 100).all()


def test_sma_and_range_position():
    s = pd.Series(range(1, 11), dtype=float)
    assert ind.sma(s, 5).iloc[-1] == 8
    assert math.isnan(ind.sma(s, 5).iloc[3])
    pos = ind.range_position(pd.Series(np.linspace(1, 2, 100)), 60)
    assert pos.iloc[-1] == pytest.approx(1.0)


def test_streak():
    assert twse.streak([1, -2, 3, 4, 5]) == 3
    assert twse.streak([5, -1, -1]) == -2
    assert twse.streak([1, 2, 0]) == 0
    assert twse.streak([]) == 0


# ---------------- scoring ----------------
def test_uptrend_scores_above_downtrend():
    up = scoring.tech_frame(make_df(trend(drift=0.003))).iloc[-1]
    dn = scoring.tech_frame(make_df(trend(drift=-0.003))).iloc[-1]
    for h in scoring.HORIZONS:
        assert up[f"t_{h}"] > 0 > dn[f"t_{h}"]
        assert -1 <= dn[f"t_{h}"] <= up[f"t_{h}"] <= 1


def test_tech_frame_has_no_lookahead():
    """Score at day t must not change when later bars are appended."""
    p = trend(400)
    full = scoring.tech_frame(make_df(p))
    part = scoring.tech_frame(make_df(p[:300]))
    assert full["t_1m"].iloc[299] == pytest.approx(part["t_1m"].iloc[-1])


def test_blend_renormalises_missing_groups():
    assert scoring.blend("1m", {"tech": 0.5, "chips": None, "fund": None, "buzz": None}) == pytest.approx(0.5)
    mixed = scoring.blend("1m", {"tech": 1.0, "chips": -1.0, "fund": None, "buzz": None})
    assert mixed == pytest.approx((0.60 - 0.25) / 0.85)


def test_labels():
    assert [scoring.label(x) for x in (0.6, 0.2, 0, -0.2, -0.6)] == ["強勢偏多", "偏多", "中性", "偏空", "強勢偏空"]


def test_chips_tw_direction_and_margin_warning():
    buy, _ = scoring.chips_tw({"f5": 0.8, "f20": 2.0, "t5": 0.2, "streak": 6})
    sell, notes = scoring.chips_tw({"f5": -0.8, "f20": -2.0, "t5": -0.2, "streak": -6,
                                    "margin_chg5": 0.08, "r5": -0.05})
    assert buy > 0.5 and sell < -0.5
    assert any("融資 5 日 +8.0%" in t for t, _ in notes)
    assert scoring.chips_tw({})[0] is None


def test_chips_us_and_fundamentals():
    assert scoring.chips_us({"congress_net": 4, "guru_net": 2})[0] > 0.4
    assert scoring.chips_us({"congress_net": None, "guru_net": None})[0] is None
    assert scoring.chips_us({"congress_net": 0, "guru_net": 0})[0] == 0
    good, _ = scoring.fund_tw({"rev_yoy": 40, "rev_cum_yoy": 30, "pe": 11, "yield": 5.5, "eps": 3})
    bad, notes = scoring.fund_tw({"rev_yoy": -35, "rev_cum_yoy": -30, "pe": 80, "eps": -1})
    assert good > 0.5 and bad < -0.4
    assert any("虧損" in t for t, _ in notes)
    assert scoring.fund_tw({})[0] is None
    assert scoring.fund_us({"eps_yoy": 60, "rev_yoy": 30, "pe": 22})[0] > 0.4


def test_score_stock_and_trade_plan():
    tf = scoring.tech_frame(make_df(trend(drift=0.003)))
    sc = scoring.score_stock(tf, 0.5, 0.5, 0.1)
    assert sc["overall"] > 0.3 and set(sc["horizons"]) == {"1w", "1m", "1q"}
    plan = scoring.trade_plan(tf.iloc[-1], sc["horizons"]["1m"], sc["overall"])
    close = tf["close"].iloc[-1]
    assert plan["stop"] < plan["support"] <= close < plan["target"]


def test_backtest_runs_and_detects_persistent_trends():
    frames = {f"S{i}": scoring.tech_frame(make_df(trend(900, drift=(i - 15) * 0.0002, seed=i)))
              for i in range(30)}
    bt = scoring.backtest(frames, lookback_days=500)
    assert bt["1m"]["samples"] > 20
    assert bt["1q"]["ic"] > 0  # drifts persist by construction, so the score must rank them


# ---------------- parsers ----------------
def test_twse_number_and_date_parsing():
    assert twse.num("1,234.5") == 1234.5 and twse.num("-34,116,689,906") == -34116689906
    assert twse.num("") is None and twse.num("--") is None and twse.num("2.99%") == 2.99
    assert twse.roc_to_iso("1151109") == "2026-11-09" and twse.roc_to_iso("115/11/02") == "2026-11-02"
    assert twse.roc_to_iso("bad") is None
    assert twse.COMMON_STOCK.match("2330") and not twse.COMMON_STOCK.match("0050")
    assert not twse.COMMON_STOCK.match("00632R")


def test_parse_quiver_and_summary():
    html = ("<script>let recentTradesData = [['NVDA', 'NVIDIA CORP', 'ST', 'Purchase', '$1,001 - $15,000', "
            "'Jane Doe', 'House', 'D', '2026-11-06 00:00:00', '2026-10-20 00:00:00', '-', 'x', 1.5, 'Jane Doe', "
            "'u', 'D1'], ['BRK.B', 'BERKSHIRE', 'ST', 'Sale (Partial)', '$15,001 - $50,000', 'John Roe', "
            "'Senate', 'R', '2026-11-01 00:00:00', '2026-10-01 00:00:00', '-', 'y', null, 'John Roe', 'u', 'R1'], "
            "['NVDA', 'NVIDIA CORP', 'ST', 'Purchase', '$1,001 - $15,000', 'Old Trade', 'House', 'D', "
            "'2026-01-06 00:00:00', '2026-01-02 00:00:00', '-', 'z', 0, 'Old Trade', 'u', 'O1']];</script>")
    trades = us_data.parse_quiver(html)
    assert [t["type"] for t in trades] == ["buy", "sell", "buy"]
    assert trades[1]["ticker"] == "BRK-B"
    s = us_data.congress_summary(trades, dt.date(2026, 11, 10))
    assert s["NVDA"] == {"buys": 1, "sells": 0, "net": 1, "members": ["Jane Doe"]}  # old trade excluded
    assert s["BRK-B"]["net"] == -1
    with pytest.raises(RuntimeError):
        us_data.parse_quiver("<html></html>")


XML_13F = """<informationTable xmlns="http://www.sec.gov/edgar/document/thirteenf/informationtable">
<infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><cusip>037833100</cusip><value>{a}</value>
<shrsOrPrnAmt><sshPrnamt>{ash}</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>
<infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><cusip>037833100</cusip><value>100</value>
<shrsOrPrnAmt><sshPrnamt>10</sshPrnamt></shrsOrPrnAmt><putCall>Put</putCall></infoTable>
{extra}</informationTable>"""
ROW = ("<infoTable><nameOfIssuer>{n}</nameOfIssuer><cusip>{c}</cusip><value>{v}</value>"
       "<shrsOrPrnAmt><sshPrnamt>{s}</sshPrnamt></shrsOrPrnAmt></infoTable>")


def test_13f_parse_and_diff():
    cur = us_data.parse_13f(XML_13F.format(a=900, ash=90, extra=ROW.format(n="NEWCO", c="111111111", v=100, s=5)))
    prev = us_data.parse_13f(XML_13F.format(a=1000, ash=100, extra=ROW.format(n="GONE", c="222222222", v=500, s=9)))
    assert cur["037833100"] == {"name": "APPLE INC", "value": 900.0, "shares": 90.0}  # put option ignored
    d = us_data.diff_13f(cur, prev)
    top = {r["name"]: r for r in d["top"]}
    assert top["APPLE INC"]["action"] == "cut" and top["APPLE INC"]["chg"] == pytest.approx(-0.1)
    assert top["APPLE INC"]["weight"] == pytest.approx(0.9)
    assert top["NEWCO"]["action"] == "new"
    assert d["exits"][0]["name"] == "GONE" and d["actions"]["222222222"] == "exit"


def q(start, end, val, filed="2026-01-01"):
    return {"start": start, "end": end, "val": val, "filed": filed}


def test_ttm_derives_fiscal_q4_and_yoy():
    units = [q("2024-01-01", "2024-03-31", 1.0), q("2024-04-01", "2024-06-30", 1.1),
             q("2024-07-01", "2024-09-30", 1.2), q("2024-01-01", "2024-12-31", 4.6),  # Q4 = 1.3 derived
             q("2025-01-01", "2025-03-31", 1.5), q("2025-04-01", "2025-06-30", 1.65),
             q("2025-01-01", "2025-06-30", 3.15)]  # 6-month YTD fact must be ignored
    r = us_data.ttm_and_yoy(units)
    assert r["period"] == "2025-06-30" and r["latest"] == 1.65
    assert r["ttm"] == pytest.approx(1.2 + 1.3 + 1.5 + 1.65)
    assert r["yoy"] == pytest.approx(50.0)
    assert us_data.ttm_and_yoy([]) == {}


def test_ttm_uses_restated_value_from_latest_filing():
    units = [q("2025-01-01", "2025-03-31", 9.9, filed="2025-05-01"),
             q("2025-01-01", "2025-03-31", 1.0, filed="2026-05-01")]
    assert us_data.ttm_and_yoy(units)["latest"] == 1.0


# ---------------- media ----------------
RSS = """<?xml version="1.0" encoding="UTF-8"?><rss><channel>
<item><title>EP1 聊台積電與 NVDA 財報</title><pubDate>Mon, 09 Nov 2026 10:00:00 +0800</pubDate>
<link>https://example.com/1</link><description><![CDATA[<p>本集談輝達&amp;AMD，https://x.co/abc 以及 MU。</p>]]></description></item>
<item><title>Old</title><pubDate>Mon, 05 Jan 2026 10:00:00 +0800</pubDate><description>台積電</description></item>
</channel></rss>"""


def test_feed_parsing_and_mentions():
    since = dt.datetime(2026, 11, 1, tzinfo=dt.timezone.utc)
    eps = media.parse_feed(RSS, since)
    assert len(eps) == 1 and eps[0]["date"] == "2026-11-09"
    summ = media.summary_text(eps[0], "text", set(eps[0]["_chunks"]))
    assert "<p>" not in summ and "https://" not in summ and "x.co" not in summ
    m = media.build_matchers({"2330.TW": ["台積電"], "NVDA": ["NVDA", "輝達"], "AMD": ["AMD"],
                              "MU": ["MU"], "MA": ["MA"], "ARM": ["ARM"]})
    found = media.find_mentions(media.episode_texts(eps)[0], m)
    assert set(found) == {"2330.TW", "NVDA", "AMD", "MU"}
    assert media.find_mentions("the MUSEUM and ARMY are MAD", m) == []  # word boundaries


def test_repeated_sponsor_blocks_are_not_mentions():
    def ep(title, notes):
        return {"title": title, "_chunks": media.chunks(notes)}
    footer = "<p>贊助：AI 財報摘要： Microsoft： Google： Amazon：</p><p>追蹤我們的 IG</p>"
    eps = [ep("EP1 聊 Google 財報", "<p>本集談搜尋廣告。</p>" + footer),
           ep("EP2 航運展望", "<p>長榮與貨櫃運價。</p>" + footer),
           ep("EP3 雲端資本支出", "<p>Amazon 的 AWS 成長加速。</p>" + footer)]
    m = media.build_matchers({"GOOGL": ["Google"], "AMZN": ["Amazon"], "MSFT": ["Microsoft"], "2603": ["長榮"]})
    got = [set(media.find_mentions(t, m)) for t in media.episode_texts(eps)]
    assert got == [{"GOOGL"}, {"2603"}, {"AMZN"}]


def test_ttm_derives_q4_for_consecutive_fiscal_years():
    units = []
    for year, vals, fy in ((2024, (1.0, 1.1, 1.2), 4.6), (2025, (1.5, 1.6, 1.7), 6.6)):
        for (s, e), v in zip((("01-01", "03-31"), ("04-01", "06-30"), ("07-01", "09-30")), vals):
            units.append(q(f"{year}-{s}", f"{year}-{e}", v))
        units.append(q(f"{year}-01-01", f"{year}-12-31", fy))
    r = us_data.ttm_and_yoy(units)
    assert r["period"] == "2025-12-31" and r["latest"] == pytest.approx(1.8)   # 6.6 - 4.8
    assert r["ttm"] == pytest.approx(6.6)
    assert r["yoy"] == pytest.approx((1.8 - 1.3) / 1.3 * 100)                   # vs derived 2024 Q4


# ---------------- price store ----------------
def test_compact_splits_on_week_boundary_and_stays_ordered():
    from pipeline import prices
    idx = pd.bdate_range("2015-01-01", "2026-11-10")
    c = pd.Series(np.linspace(10, 100, len(idx)), index=idx)
    df = pd.DataFrame({"open": c, "high": c + 1, "low": c - 1, "close": c, "volume": 100.0})
    out = prices.compact(df, daily_years=5)
    dates = [r[0] for r in out["w"]] + [r[0] for r in out["d"]]
    assert dates == sorted(set(dates))                     # strictly increasing across the w/d seam
    assert pd.Timestamp(out["d"][0][0]).weekday() == 0     # daily part starts on a Monday
    assert out["w"][0][5] == 200 and out["w"][1][5] == 500  # 2 bars in the first week, then full weeks
    # carrying older weekly bars forward keeps them, without duplicating the overlap
    again = prices.compact(prices.rows_to_frame(out["d"]), 5, out["w"])
    assert again["w"] == out["w"] and again["d"] == out["d"]


def test_merge_prefers_new_rows_and_append_session():
    from pipeline import prices
    old = prices.rows_to_frame([["2026-11-05", 1, 2, 1, 2, 10], ["2026-11-06", 2, 3, 2, 3, 10]])
    new = prices.rows_to_frame([["2026-11-06", 2, 4, 2, 4, 20], ["2026-11-09", 4, 5, 4, 5, 30]])
    m = prices.merge(old, new)
    assert list(m["close"]) == [2, 4, 5] and m.index.is_monotonic_increasing
    raw = [{"datetime": "2026-11-10T09:31:00", "price": {"open": 5, "high": 6, "low": 5, "close": 6},
            "volume": {"stock_volume": 7}},
           {"datetime": "2026-11-10T09:32:00", "price": {"open": 6, "high": 8, "low": 6, "close": 7},
            "volume": {"stock_volume": 3}}]
    import datetime
    assert not prices.session_complete(raw, now=datetime.datetime(2026, 11, 10, 9, 40))   # still trading
    assert prices.session_complete(raw, now=datetime.datetime(2026, 11, 11, 8, 0))        # next morning
    closing = [{**raw[1], "datetime": "2026-11-10T15:59:00"}]
    assert prices.session_complete(closing, now=datetime.datetime(2026, 11, 10, 16, 5))
    after = datetime.datetime(2026, 11, 11, 8, 0)
    assert len(prices.append_session(m, raw, now=datetime.datetime(2026, 11, 10, 9, 40))) == len(m)  # unfinished
    out = prices.append_session(m, raw, now=after)
    assert out.index[-1] == pd.Timestamp("2026-11-10")
    assert list(out.iloc[-1]) == [5, 8, 5, 7, 10]
    assert len(prices.append_session(out, raw, now=after)) == len(out)  # already present -> unchanged
    assert prices.intraday_5m(raw)[0][1:] == [5, 8, 5, 7, 10]


def test_yahoo_only_fills_older_history():
    from pipeline import build, prices
    official = prices.rows_to_frame([["2026-11-09", 10, 11, 9, 10, 5], ["2026-11-10", 10, 12, 10, 12, 6]])
    yahoo = prices.rows_to_frame([["2026-11-01", 1, 1, 1, 1, 1],   # a Sunday: bogus row
                                  ["2026-11-06", 8, 9, 8, 9, 4], ["2026-11-09", 99, 99, 99, 99, 9],
                                  ["2026-11-11", 50, 50, 50, 50, 1]])
    out = build.with_older_history(official, yahoo)
    assert list(out.index.strftime("%m-%d")) == ["11-01", "11-06", "11-09", "11-10"]
    assert out.loc["2026-11-09", "close"] == 10           # official bar wins, later Yahoo rows ignored
    seeded = build.with_older_history(None, yahoo)
    assert "2026-11-01" not in seeded.index.strftime("%Y-%m-%d")  # weekend row dropped when seeding


def test_13f_values_reported_in_thousands_are_rescaled():
    rows = "".join(ROW.format(n=f"CO{i}", c=f"{i:09d}", v=50 * (i + 1), s=1000 * (i + 1)) for i in range(5))
    table = us_data.parse_13f(f"<informationTable>{rows}</informationTable>")   # $0.05 a share -> thousands
    assert table["000000000"]["value"] == 50_000
    rows = "".join(ROW.format(n=f"CO{i}", c=f"{i:09d}", v=50_000 * (i + 1), s=1000 * (i + 1)) for i in range(5))
    assert us_data.parse_13f(f"<informationTable>{rows}</informationTable>")["000000000"]["value"] == 50_000


def test_monthly_bars_are_not_accepted_as_daily_history():
    from pipeline import prices
    daily = make_df(trend(300))
    monthly = daily.resample("MS").first().dropna()
    assert prices.is_daily(daily) and not prices.is_daily(monthly)
    assert not prices.is_daily(pd.concat([monthly.iloc[:40], daily.iloc[-40:]]).sort_index())


def test_fetch_days_backs_off_and_stops_when_throttled(monkeypatch):
    monkeypatch.setattr(twse.time, "sleep", lambda s: None)
    monkeypatch.setattr(twse, "THROTTLED", False)
    calls = []

    def flaky(d):
        calls.append(d)
        if d == "d2":
            raise twse.NoData("holiday")
        if d == "d3" and calls.count("d3") == 1:
            raise RuntimeError("HTTP 307")
        return d.upper()

    assert twse.fetch_days(["d1", "d2", "d3"], flaky, log=lambda m: None) == {"d1": "D1", "d3": "D3"}
    assert calls == ["d1", "d2", "d3", "d3"] and twse.THROTTLED is False

    def blocked(d):
        calls.append(d)
        raise RuntimeError("HTTP 307")

    calls.clear()
    assert twse.fetch_days([f"x{i}" for i in range(10)], blocked, log=lambda m: None) == {}
    assert len(calls) == 6 and twse.THROTTLED is True      # 3 refusals per pass, then give up
    calls.clear()
    assert twse.fetch_days(["y1"], blocked, log=lambda m: None) == {} and calls == []  # no more requests


# ---------------- ETFs, podcast-hot, weekly AI file ----------------
def test_etf_category_and_record():
    from pipeline import build
    assert build.etf_category("00631L", "元大台灣50正2") == "槓桿型"
    assert build.etf_category("00632R", "元大台灣50反1") == "反向型"
    assert build.etf_category("00878", "國泰永續高股息") == "高股息"
    assert build.etf_category("00891", "中信關鍵半導體") == "產業主題"
    assert build.etf_category("00981A", "主動統一台股增長") == "主動式"
    assert build.etf_category("0050", "元大台灣50") == "市值型"
    assert build.etf_category("009816", "凱基台灣TOP50") == "市值型"
    assert build.etf_category("00406A", "主動中信台灣收益") == "主動式"   # active beats the income keyword
    df = make_df(trend(drift=0.003))
    meta = {"code": "00631L", "name": "元大台灣50正2", "market": "TW", "industry": "槓桿型"}
    flows = {"00631L": [(2e6, 1e5)] * 20}
    rec = build.etf_record("00631L.TW", df, scoring.tech_frame(df), meta, flows, 2)
    assert rec["kind"] == "etf" and rec["overall"] > 0.3 and rec["factors"]["fund"] is None
    assert rec["foreign5"] == pytest.approx(10000) and rec["factors"]["chips"] > 0
    assert any("槓桿" in t for t in rec["risks"]) and -1 <= rec["mdd"] <= 0
    us = build.etf_record("SPY", df, scoring.tech_frame(df), {**meta, "market": "US", "industry": "市值型"}, flows, 0)
    assert us["factors"]["chips"] is None and "foreign5" not in us


def test_hot_facts_no_direction_words():
    from pipeline import build, check_ai
    rows = [{"r20": r20, "rsi": rsi, "close": 100, "ma60": ma, "market": mk, "f5_adv": f5, "margin_chg5": mc}
            for r20 in (-0.2, 0.0, 0.3) for rsi in (25, 50, 85) for ma in (90, 110) for mk, f5, mc in
            (("TW", 0.4, -0.05), ("TW", -0.5, 0.12), ("US", None, None))]
    for r in rows:
        txt = build.hot_facts(r)
        assert txt and not any(w in txt for w in check_ai.BANNED)
    tsmc = build.hot_facts({"r20": -0.056, "rsi": 49, "close": 100, "ma60": 110, "market": "TW",
                            "f5_adv": -0.44, "margin_chg5": -0.077})
    assert tsmc == "近一月 -5.6%・RSI 49・季線下・外資 5 日 -0.44 日均量・融資 5 日 -7.7%"


def test_check_ai_validation():
    from pipeline import check_ai
    good = {"data_date": "2026-11-10",
            "market": "".join(f"### 段落{i}\n" + "內容" * 40 + "\n" for i in range(4)),
            "podcast": {"overview": "概況" * 40, "stocks": {"NVDA": "分析" * 30, "2330.TW": "分析" * 30}},
            "etf": "ETF" * 60}
    hot = ["NVDA", "2330.TW"]
    assert check_ai.validate(good, "2026-11-10", hot) == []
    assert any("data_date" in e for e in check_ai.validate(good, "2026-11-17", hot))          # stale commentary
    assert any("lacks" in e for e in check_ai.validate(good, "2026-11-10", hot + ["AMD"]))    # hot name skipped
    bad = {**good, "podcast": {"overview": good["podcast"]["overview"],
                               "stocks": {**good["podcast"]["stocks"], "TSLA": "分析" * 30}}}
    assert any("not in this week" in e for e in check_ai.validate(bad, "2026-11-10", hot))
    assert any("sections" in e for e in check_ai.validate({**good, "market": "短" * 300}, "2026-11-10", hot))
    assert any("placeholder" in e for e in check_ai.validate({**good, "etf": "TODO " * 40}, "2026-11-10", hot))
    assert check_ai.validate({**good, "podcast": {}}, "2026-11-10", []) == []                  # quiet week
    assert any("fund" in e for e in check_ai.validate(good, "2026-11-10", hot, need_fund=True))  # funds built, no text
    assert check_ai.validate({**good, "fund": "基金" * 80}, "2026-11-10", hot, need_fund=True) == []


# ---------------- mutual funds ----------------
def nav_from(prices, start="2021-01-04"):
    return pd.Series(prices, index=pd.bdate_range(start, periods=len(prices)), dtype=float)


def test_fund_frac_and_nav_series():
    from pipeline import funds
    assert funds.frac(12.5) == 0.125 and funds.frac("-3") == -0.03
    assert funds.frac(None) is None and funds.frac("n/a") is None and funds.frac(999999.99) is None
    s = funds.nav_series({"nav": [10.5, 10.4, 0, 10.0], "tradeDate": [1794240000, 1794153600, 1794067200, 1793894400]})
    assert list(s) == [10.0, 10.4, 10.5] and s.index.is_monotonic_increasing     # ascending, zero dropped
    assert funds.annualise(0.331, 3) == pytest.approx(0.1, abs=1e-3) and funds.annualise(None, 3) is None


def test_fund_risk_metrics():
    from pipeline import funds
    steady = nav_from(100 * np.exp(np.cumsum(np.full(900, 0.0004))))
    m = funds.risk_metrics(steady, None, 0.015)
    assert m["vol_3y"] < 0.001 and m["mdd_3y"] == pytest.approx(0, abs=1e-9) and m["win_months"] == 1.0
    crash = nav_from(list(np.linspace(100, 150, 500)) + list(np.linspace(150, 90, 100)) + list(np.linspace(90, 120, 300)))
    c = funds.risk_metrics(crash, 0.08, 0.015)
    assert c["mdd_3y"] == pytest.approx(-0.4, abs=0.01) and c["mdd_1y"] <= 0
    assert c["sharpe"] == pytest.approx((0.08 - 0.015) / c["vol_3y"])
    assert 2.9 < c["span_years"] <= 3.01
    assert funds.risk_metrics(nav_from([10] * 20), None, 0) == {}                     # too short


def test_fund_performance_score_and_grades():
    from pipeline import funds
    top = funds.performance_score({"1y": 90, "3y": 95, "5y": 85}, 0.06, 1.4, -0.12)
    bottom = funds.performance_score({"1y": 10, "3y": 5}, -0.07, -0.2, -0.45)
    assert top[0] > 75 and top[1] == "優異" and bottom[0] < 30 and bottom[1] == "落後"
    assert top[2]["peer"] == pytest.approx(0.3 * 90 + 0.45 * 95 + 0.25 * 85)
    assert funds.performance_score({"3y": 50}, 0.0, 0.5, -0.25)[0] == pytest.approx(50.0)   # all midpoints
    # missing pieces are dropped and the rest re-weighted; a single number is not an evaluation
    partial = funds.performance_score({}, None, 0.5, -0.25)
    assert partial[0] == pytest.approx(50.0) and partial[2]["peer"] is None
    assert funds.performance_score({"1y": 99}, None, None, None)[:2] == (None, None)


def test_fund_build_record_and_verdict():
    from pipeline import funds
    idx = pd.bdate_range("2022-01-03", periods=1000)
    navs = 10 * np.exp(np.cumsum(np.random.default_rng(3).normal(0.0006, 0.01, 1000)))
    items = {"nav": list(navs[::-1]), "tradeDate": [int(t.timestamp()) for t in idx[::-1]],
             "displayNameLocal": "測試台灣科技基金", "categoryLocal": "台灣大型股票", "classCurrencyLocal": "新台幣",
             "riskLevel": 4, "starRating": 5, "managementFee": 1.6, "dividendDistributionFrequency": "",
             "inceptionDate": 946684800, "totalNetAsset": 5e10, "netAssetCurrency": "TWD",
             "netAssetDate": 1790697600, "primaryProspectusIndexName": "TAIEX", "return1YearLocal": 42.0}
    perf = {"returns": {"return1Month": -5.0, "return1Year": 40.0, "accReturn3Year": 120.0},
            "indexReturns": {"return1Year": 30.0, "accReturn3Year": 90.0},
            "categoryAverages": {"return1Year": 25.0},
            "categoryRankings": {"return1Year": {"ranking": 5, "total": 100, "surpassRate": 95},
                                 "accReturn3Year": {"ranking": 10, "total": 90, "surpassRate": 89},
                                 "accReturn5Year": {"ranking": None, "total": 0, "surpassRate": None}}}
    rec, nav = funds.build_record("A00001", "台股", items, perf, {"新台幣": 1.5, "default": 2.0})
    assert rec["symbol"] == "F-A00001" and rec["kind"] == "fund" and len(nav) == 1000
    assert rec["ret"]["1y"] == 0.40 and rec["ret"]["3y"] == 1.20 and rec["ret"]["5y"] is None
    assert rec["beat"] == {"1y": 95, "3y": 89} and "5y" not in rec["rank"]
    assert rec["excess_basis"] == "3y"
    assert rec["excess_ann"] == pytest.approx(2.2 ** (1 / 3) - 1.9 ** (1 / 3))
    assert rec["sharpe"] == pytest.approx((2.2 ** (1 / 3) - 1 - 0.015) / rec["vol_3y"])
    assert rec["grade"] in ("優異", "良好") and rec["aum"] == 5e10 and rec["ret_1y_twd"] == 0.42
    assert "贏過 89% 的同類基金" in rec["verdict"] and "高於對比指數" in rec["verdict"]
    young, _ = funds.build_record("A2", "台股", {**items, "nav": items["nav"][:150], "tradeDate": items["tradeDate"][:150]},
                                  perf, {"default": 2.0})
    assert young["score"] is None and young["grade"] is None            # under a year of history: no grade
    assert "配息級別" in funds.verdict({"beat": {"1y": 20}, "dist": "Monthly", "mdd_3y": -0.3})
    assert funds.verdict({}) == "成立時間或資料不足，暫無法評估。"


# ---------------- margin maintenance ----------------
def test_maintenance_ratio_estimate():
    margin = {"2330": {"margin": 1000}, "2317": {"margin": 2000}, "0050": {"margin": 500}}
    closes = {"2330": 1000.0, "2317": 200.0, "0050": 100.0}
    # collateral = 1000*1000*1000 + 2000*1000*200 + 500*1000*100 = 1.45e9 against 1e9 lent
    m = twse.maintenance_ratio(margin, closes, 1e9)
    assert m["maint"] == pytest.approx(1.45) and m["collateral"] == pytest.approx(14.5) and m["coverage"] == 1
    # a small unpriced position is tolerated, a large one makes the estimate untrustworthy
    assert twse.maintenance_ratio({**margin, "9999": {"margin": 100}}, closes, 1e9)["maint"] == pytest.approx(1.45)
    assert twse.maintenance_ratio({**margin, "9999": {"margin": 5000}}, closes, 1e9) is None
    assert twse.maintenance_ratio(margin, closes, 0) is None and twse.maintenance_ratio({}, closes, 1e9) is None


def test_maintenance_status_and_cushion():
    assert [twse.maint_status(x) for x in (1.70, 1.55, 1.45, 1.35, None)] == ["充裕", "正常", "偏低", "斷頭壓力大", "無資料"]
    assert twse.MAINT_INITIAL == pytest.approx(1.6667, abs=1e-4)
    assert 1 - twse.MAINT_CALL / 1.625 == pytest.approx(0.20)   # at 162.5% a 20% fall reaches the call line


def test_margin_extra_gauges():
    from pipeline import build
    assert build.margin_extra({"margin": 500, "limit": 2000, "short": 50}) == {"usage": 0.25, "short_ratio": 0.1}
    assert build.margin_extra({"margin": 0, "limit": None, "short": 5}) == {"usage": None, "short_ratio": None}


# ---------------- leading indicators ----------------
def test_retail_futures_position():
    from pipeline import leading
    inst = [{"ContractCode": "小型臺指期貨", "OpenInterest(Net)": "-8933"}, {"ContractCode": "小型臺指期貨", "OpenInterest(Net)": "-39"},
            {"ContractCode": "小型臺指期貨", "OpenInterest(Net)": "3256"}, {"ContractCode": "臺股期貨", "OpenInterest(Net)": "-99999"}]
    fut = [{"Contract": "MTX", "TradingSession": "一般", "OpenInterest": "30000"},
           {"Contract": "MTX", "TradingSession": "一般", "OpenInterest": "10000"},
           {"Contract": "MTX", "TradingSession": "盤後", "OpenInterest": "-"},      # after-hours rows carry no OI
           {"Contract": "TX", "TradingSession": "一般", "OpenInterest": "122272"}]
    r = leading.retail_position(inst, fut, "小型臺指期貨", "MTX")
    assert r["net"] == 5716 and r["oi"] == 40000 and r["ratio"] == pytest.approx(0.1429, abs=1e-4)   # retail net long
    assert leading.retail_position(inst, fut, "微型臺指期貨", "TMF") is None


def test_adr_premium_percentile_and_term_structure():
    from pipeline import leading
    idx = pd.bdate_range("2026-01-05", periods=40)
    adr = pd.Series(110.0, index=idx)
    tw = pd.Series(600.0, index=idx.delete(3))            # Taiwan closed one day
    fx = pd.Series(30.0, index=idx[:30])                  # FX series lags: carried forward
    prem = leading.adr_premium(adr, tw, fx)
    assert len(prem) == 39 and prem.iloc[-1] == pytest.approx(110 * 30 / (5 * 600) - 1)   # +10%
    assert leading.percentile(pd.Series(range(100))) == 1.0 and leading.percentile(pd.Series([1.0] * 5)) is None
    ts = leading.term_structure(pd.Series([30.0, 15.0], index=idx[:2]), pd.Series([25.0, 20.0], index=idx[:2]))
    assert list(ts) == [1.2, 0.75]


def test_breadth_counts_only_stocks_with_an_average():
    from pipeline import leading
    idx = pd.bdate_range("2026-01-05", periods=3)
    def f(close, ma20, ma60):
        return pd.DataFrame({"close": close, "ma20": ma20, "ma60": ma60}, index=idx)
    frames = {f"U{i}": f(10.0, 9.0, 9.0) for i in range(8)}                     # above both
    frames.update({f"D{i}": f(10.0, 11.0, 9.0) for i in range(4)})              # below 20MA only
    frames["N"] = f(10.0, float("nan"), float("nan"))                            # too new: not counted
    b = leading.breadth(frames)
    assert b["above20"].iloc[-1] == pytest.approx(8 / 12) and b["above60"].iloc[-1] == 1.0


def test_revenue_momentum_crossover():
    from pipeline import leading
    months = {f"2025-{m:02d}": 100.0 for m in range(1, 13)}
    flat = leading.revenue_momentum({**months, "2026-01": 100.0})
    assert flat["ratio"] == 1 and not flat["cross_up"] and not flat["cross_down"]
    up = leading.revenue_momentum({**months, "2026-01": 160.0})
    assert up["ratio"] > 1 and up["cross_up"] and up["rising"] and up["month"] == "2026-01"
    down = leading.revenue_momentum({**months, "2026-01": 40.0})
    assert down["cross_down"] and not down["rising"]
    assert leading.revenue_momentum({"2026-01": 1.0}) is None
    assert leading.revenue_momentum({**months, "2025-06": 0.0}) is None            # a zero month is not usable
    good, notes = scoring.fund_tw({"rev_yoy": 5, "pe": 18, "rev_ratio": 1.2, "rev_cross_up": True})
    base, _ = scoring.fund_tw({"rev_yoy": 5, "pe": 18})
    assert good == pytest.approx(base + 0.10) and any("站上 12 月均線" in t for t, _ in notes)


def test_parse_mops_revenue_table():
    from pipeline import leading
    html = ("<table><tr><th>公司代號</th><th>公司名稱</th><th>當月營收</th></tr>"
            "<tr><td>1101</td><td>台泥</td><td align=right> 14,321,556</td><td>1</td></tr>"
            "<tr><td>合計</td><td></td><td>99</td></tr><tr><td>2330</td><td>台積電</td><td>&nbsp;511,857,399</td></tr></table>")
    assert leading.parse_mops_revenue(html) == {"1101": 14321556.0, "2330": 511857399.0}


def test_cohort_results_against_benchmark():
    from pipeline import leading
    idx = pd.bdate_range("2026-11-02", periods=8)
    mk = lambda vals: pd.DataFrame({"close": vals}, index=idx)   # noqa: E731
    frames = {"A": mk([100, 100, 100, 100, 110, 110, 110, 121]), "B": mk([50] * 7 + [45]),
              "TWII": mk([1000] * 7 + [1050])}
    cohorts = [{"date": "2026-11-05", "picks": [{"symbol": "A", "market": "TW", "close": 100},
                                                {"symbol": "B", "market": "TW", "close": 50},
                                                {"symbol": "GONE", "market": "TW", "close": 9}]}]
    r = leading.cohort_results(cohorts, frames, {"TW": "TWII"})[0]["TW"]
    assert r["n"] == 2 and r["ret"] == pytest.approx((0.21 - 0.10) / 2) and r["bench"] == pytest.approx(0.05)
    assert r["excess"] == pytest.approx(0.005) and r["win"] == 0.5 and r["days"] == 4
    assert leading.cohort_results([{"date": "2026-11-11", "picks": cohorts[0]["picks"]}], frames, {"TW": "TWII"}) == []


def test_attention_signal_and_sbl_moves():
    from pipeline import leading
    assert leading.attention_signal(1, 1, 0.4, -0.01) == "話題第 1 週・外資 5 日買超・融資未增"
    assert leading.attention_signal(4, 3, -0.5, 0.12) == "話題第 3 週・融資 5 日增・外資 5 日賣超"
    assert leading.attention_signal(1, 1, 0.0, 0.0) is None and leading.attention_signal(2, 1, None, 0.2) is None
    assert leading.attention_signal(1, 1, 0.3, None) is None   # OTC: no margin data is not a margin change of 0
    now = {"2330": {"name": "台積電", "sbl": 2_000_000, "short": 100_000}, "0050": {"name": "ETF", "sbl": 9e9, "short": 1},
           "1101": {"name": "台泥", "sbl": 1000, "short": 0}}
    ref = {"2330": {"name": "台積電", "sbl": 1_000_000, "short": 100_000}, "0050": {"name": "ETF", "sbl": 1e9, "short": 1},
           "1101": {"name": "台泥", "sbl": 500, "short": 0}}
    rows = leading.sbl_moves(now, ref, {"2330": 2000.0, "0050": 100.0, "1101": 30.0})
    assert [r["code"] for r in rows] == ["2330"]                 # ETF code and tiny positions are left out
    assert rows[0]["chg"] == 1.0 and rows[0]["short_chg"] == 0 and rows[0]["value"] == pytest.approx(40.0)


def test_leading_card_accepts_series_and_lists():
    from pipeline import build
    c = build._card("k", "名稱", "1.0", "+0.1", "說明", 1, pd.Series([1.23456, 2.0]))
    assert c["spark"] == [1.2346, 2.0] and build._card("k", "n", "v", "c", "r")["spark"] == []


# ---------------- second batch of indicators ----------------
def test_option_expiry_dates_and_max_pain():
    from pipeline import leading
    assert leading.expiry_date("202611") == dt.date(2026, 11, 18)        # third Wednesday
    assert leading.expiry_date("202611W2") == dt.date(2026, 11, 11)
    assert leading.expiry_date("202611F2") == dt.date(2026, 11, 13)
    assert leading.expiry_date("bad") is None and leading.expiry_date("202613") is None
    # holders of 100 calls struck at 90 and 100 puts struck at 110 collect least at 100
    assert leading.max_pain({90.0: (100, 0), 100.0: (10, 10), 110.0: (0, 100)}) == 100.0
    assert leading.max_pain({}) is None


def test_option_walls_pick_live_wednesday_expiry():
    from pipeline import leading
    def row(code, strike, cp, oi, session="一般", contract="TXO"):
        return {"Contract": contract, "ContractMonth(Week)": code, "StrikePrice": str(strike), "CallPut": cp,
                "OpenInterest": str(oi), "TradingSession": session}
    rows = [row("202611W2", 100, "買權", 999),                                   # expires on the build day: skipped
            row("202611F2", 100, "買權", 999),                                   # Friday weekly: skipped
            row("202611", 90, "賣權", 500), row("202611", 95, "賣權", 300), row("202611", 100, "買權", 50),
            row("202611", 105, "買權", 400), row("202611", 110, "買權", 700), row("202611", 80, "買權", 900),
            row("202611", 110, "買權", 5000, session="盤後"), row("202611", 110, "買權", 5000, contract="TEO")]
    walls = leading.option_walls(rows, dt.date(2026, 11, 11), spot=100.0)
    assert len(walls) == 1 and walls[0]["code"] == "202611" and walls[0]["monthly"]
    w = walls[0]
    assert w["call_wall"] == 110.0      # the deep in-the-money 80 call is below the index and does not count
    assert w["put_wall"] == 90.0 and w["call_oi"] == 2050 and w["put_oi"] == 800
    assert leading.trim_ladder(w["ladder"], 2) == [[80.0, 900.0, 0.0], [110.0, 700.0, 0.0]]
    assert leading.option_walls(rows, dt.date(2026, 12, 1), spot=100.0) == []


def test_large_traders_and_futures_basis():
    from pipeline import leading
    rows = [{"Date": "20261110", "Contract": "TX", "SettlementMonth": "202611", "TypeOfTraders": "0",
             "Top10Buy": "10", "Top10Sell": "5", "OIOfMarket": "100"},
            {"Date": "20261110", "Contract": "TX", "SettlementMonth": "999999", "TypeOfTraders": "0",
             "Top10Buy": "300", "Top10Sell": "500", "OIOfMarket": "1000"},
            {"Date": "20261110", "Contract": "TX", "SettlementMonth": "999999", "TypeOfTraders": "1",
             "Top10Buy": "900", "Top10Sell": "0", "OIOfMarket": "1000"}]
    lt = leading.large_traders(rows)
    assert lt == {"date": "2026-11-10", "net": -200.0, "oi": 1000.0, "ratio": -0.2}
    assert leading.large_traders(rows[:1])["net"] == 5.0 and leading.large_traders([]) is None
    fut = [{"Date": "20261110", "Contract": "TX", "ContractMonth(Week)": "202612", "SettlementPrice": "43000", "TradingSession": "一般"},
           {"Date": "20261110", "Contract": "TX", "ContractMonth(Week)": "202611", "SettlementPrice": "42646", "TradingSession": "一般"},
           {"Date": "20261110", "Contract": "TX", "ContractMonth(Week)": "202611", "SettlementPrice": "NULL", "TradingSession": "盤後"},
           {"Date": "20261110", "Contract": "TX", "ContractMonth(Week)": "202611/202612", "SettlementPrice": "350", "TradingSession": "一般"}]
    assert leading.futures_basis(fut) == {"date": "2026-11-10", "month": "202611", "settle": 42646.0}
    assert leading.futures_basis([]) is None


def test_trust_first_buys_need_a_quiet_spell_then_a_streak():
    from pipeline import leading
    quiet = [(0, 0)] * 12
    flows = {"1111": quiet + [(5000, 300_000), (-1000, 400_000)],                 # 2-day streak after 12 quiet days
             "2222": [(0, 100_000)] + quiet + [(0, 300_000), (0, 400_000)],       # bought earlier in the window
             "3333": quiet + [(0, 300_000)],                                      # one day is not a streak
             "4444": quiet + [(0, 1000), (0, 1000)],                              # too small
             "5555": [(0, -50_000)] * 12 + [(0, 300_000), (0, 400_000)]}          # selling before counts as quiet
    hits = leading.trust_first_buys(flows, {c: 100.0 for c in flows})
    assert [h["code"] for h in hits] == ["1111", "5555"]
    assert hits[0]["streak"] == 2 and hits[0]["quiet"] == 12 and hits[0]["value"] == pytest.approx(0.7)
    assert hits[0]["foreign_value"] == pytest.approx(0.004)
    assert leading.trust_first_buys(flows, {}) == []


def test_margin_cost_rolls_forward_and_gives_a_maintenance_ratio():
    from pipeline import leading
    assert leading.roll_margin_cost(None, 0, 100, 50.0) == 50.0                   # first sight: seeded at the close
    assert leading.roll_margin_cost(50.0, 100, 200, 60.0) == pytest.approx(55.0)  # 100 new lots at 60
    assert leading.roll_margin_cost(55.0, 200, 120, 40.0) == pytest.approx(55.0)  # lots leaving keep the average
    assert leading.roll_margin_cost(55.0, 200, 0, 40.0) == 55.0
    assert leading.stock_maintenance(100.0, 100.0) == pytest.approx(1 / 0.6)      # bought today: the initial 166.7%
    assert leading.stock_maintenance(100.0, 78.0) == pytest.approx(1.30)          # a 22% fall reaches the call line
    assert leading.stock_maintenance(None, 78.0) is None


def test_expected_quarter_and_liability_growth():
    from pipeline import leading
    assert leading.expected_quarter(dt.date(2026, 11, 11)) == "2026-06-30"       # Q3 is due on 11/14
    assert leading.expected_quarter(dt.date(2026, 11, 20)) == "2026-09-30"
    assert leading.expected_quarter(dt.date(2026, 2, 1)) == "2025-09-30"         # the annual report has until end of March
    assert leading.expected_quarter(dt.date(2026, 4, 5)) == "2025-12-31"
    q = {"2025-06-30": {"value": 80.0}, "2025-09-30": {"value": 100.0}, "2025-12-31": {"value": 90.0},
         "2026-03-31": {"value": 100.0}, "2026-06-30": {"value": 130.0, "share": 35.0}, "2026-09-30": {}}
    g = leading.liability_growth(q)
    assert g["quarter"] == "2026-06-30" and g["qoq"] == pytest.approx(0.3) and g["yoy"] == pytest.approx(0.625)
    assert g["share"] == 35.0
    assert leading.liability_growth({"2026-06-30": {"value": 1.0}}) is None


def test_risk_regime_states():
    from pipeline import leading
    idx = pd.bdate_range("2026-01-01", periods=80)
    flat, rising, falling = pd.Series(1.0, index=idx), pd.Series(np.linspace(1, 2, 80), index=idx), pd.Series(np.linspace(2, 1, 80), index=idx)
    tight, wide = pd.Series(3.0, index=idx), pd.Series(4.5, index=idx)
    jump = pd.Series([3.0] * 70 + [3.7] * 10, index=idx)
    assert leading.risk_regime(tight, rising)["state"] == "risk_on"
    assert leading.risk_regime(wide, falling)["state"] == "risk_off"
    assert leading.risk_regime(jump, falling)["state"] == "risk_off"             # tight level, but widening fast
    assert leading.risk_regime(tight, falling)["state"] == "mixed"               # rotation, not a credit problem
    assert leading.risk_regime(wide, rising)["state"] == "mixed"
    assert leading.risk_regime(tight.head(5), flat) is None


def test_advance_decline_counts_common_stocks_only():
    from pipeline import leading
    before = {f"{1000 + i}": 10.0 for i in range(300)}
    now = {c: (11.0 if i < 180 else 9.0 if i < 280 else 10.0) for i, c in enumerate(before)}
    assert leading.advance_decline({**now, "0050": 99.0}, {**before, "0050": 1.0}) == (180, 100)
    assert leading.advance_decline({"1101": 2.0}, {"1101": 1.0}) is None         # too few names to mean anything


def test_trade_plan_sizes_positions_by_volatility():
    calm, wild = make_df(trend(300, 0.001, seed=3)), make_df(trend(300, 0.001, seed=3))
    wild["high"], wild["low"] = wild["close"] * 1.05, wild["close"] * 0.95
    plans = []
    for df in (calm, wild):
        tf = scoring.tech_frame(df)
        sc = scoring.score_stock(tf, None, None, None)
        plans.append(scoring.trade_plan(tf.iloc[-1], sc["horizons"]["1m"], sc["overall"]))
    a, b = plans
    assert b["atr_pct"] > a["atr_pct"] and b["stop_pct"] > a["stop_pct"] and b["size"] < a["size"]
    for p in plans:
        assert p["size"] == pytest.approx(min(0.25, 0.01 / p["stop_pct"]), abs=1e-3)
        assert p["stop"] < p["support"] <= p["zone_high"]


def test_calibrate_costs_matches_market_ratio_then_respects_call_line():
    from pipeline import leading
    book = {"1111": [100.0, 1000], "2222": [50.0, 1000], "3333": [200.0, 10]}
    closes = {"1111": 100.0, "2222": 60.0, "3333": 100.0}
    leading.calibrate_costs(book, closes, market_maint=1.60)
    value = sum(v[1] * closes[c] for c, v in book.items())
    loan = sum(v[1] * v[0] * 0.6 for v in book.values())
    # 3333 was far under water: it is pulled up to the call line, which lifts the total a little above 160%
    assert leading.stock_maintenance(book["3333"][0], 100.0) == pytest.approx(1.30)
    assert 1.60 <= value / loan < 1.62
    assert book["2222"][0] < book["1111"][0]                                      # relative order is kept
    untouched = {"1111": [100.0, 1000]}
    leading.calibrate_costs(untouched, {"1111": 100.0}, None)                     # no market figure: only the floor applies
    assert untouched["1111"][0] == 100.0


# ---------------- market safety ----------------
def test_lin_maps_safe_to_zero_and_danger_to_hundred_either_direction():
    assert market.lin(14, 14, 32) == 0 and market.lin(32, 14, 32) == 100 and market.lin(50, 14, 32) == 100
    assert market.lin(1.70, 1.70, 1.40) == 0 and market.lin(1.55, 1.70, 1.40) == pytest.approx(50)


def test_parse_futures_csv_keeps_tx_rows_by_institution():
    text = ("日期,商品名稱,身份別,a,b,c,d,多空交易口數淨額,e,f,g,h,i,多空未平倉口數淨額,j\n"
            "2026/10/01,臺股期貨,投信,1,1,1,1,776,1,1,1,1,1,74615,1\n"
            "2026/10/01,臺股期貨,外資及陸資,1,1,1,1,-1389,1,1,1,1,1,-79554,1\n"
            "2026/10/01,小型臺指期貨,外資及陸資,1,1,1,1,5,1,1,1,1,1,9,1\n")
    assert market.parse_futures_csv(text) == {"2026-10-01": {"net_oi": -79554.0, "net_trade": -1389.0, "trust_oi": 74615.0}}


def test_breadth_index_and_breakout_check():
    idx = pd.bdate_range("2024-01-01", periods=40)
    b = pd.DataFrame({"above20": 0.8, "above60": 0.6}, index=idx)
    bi = market.breadth_index(b)
    assert bi.iloc[0] == 70 and market.breadth_index(b, ad_ratio=0.6).iloc[-1] == pytest.approx(56)
    rising = pd.Series(np.linspace(100, 140, 40), index=idx)
    assert market.breakout_check(rising, bi)["kind"] == "confirmed"
    thin = pd.Series(np.linspace(80, 35, 40), index=idx)  # breadth falling while the index makes highs
    assert market.breakout_check(rising, thin)["kind"] == "false_risk"
    falling = pd.Series(np.linspace(140, 100, 40), index=idx)
    assert market.breakout_check(falling, pd.Series(15.0, index=idx))["kind"] == "washout"
    assert market.breakout_check(falling, pd.Series(np.linspace(30, 45, 40), index=idx))["kind"] == "divergence_up"


def test_regime_states_follow_the_averages_and_need_confirmation():
    up = pd.Series(np.linspace(100, 300, 400), index=pd.bdate_range("2022-01-03", periods=400))
    st = market.regime_states(up)
    assert st.iloc[-1] == "bull" and len(st) == 400 - 199
    crash = pd.concat([up, pd.Series(np.linspace(295, 120, 80), index=pd.bdate_range(up.index[-1] + pd.Timedelta(days=1), periods=80))])
    st = market.regime_states(crash)
    assert st.iloc[-1] == "bear" and "pullback" in set(st)
    now = market.regime_now(st)
    assert now["state"] == "bear" and now["prev"] == "pullback" and now["days"] >= 1
    blip = up.copy()
    blip.iloc[-1] = float(up.rolling(60).mean().iloc[-1]) * 0.99  # one close under the 60-day average
    assert market.regime_states(blip).iloc[-1] == "bull"
    stats = market.forward_stats(market.regime_states(up), up)
    assert stats["bull"]["1w"]["up"] == 1.0 and stats["bull"]["share"] == 1.0


def test_align_uses_the_prior_close_for_overnight_markets():
    us = pd.Series([1.0, 2.0, 3.0], index=pd.to_datetime(["2024-01-02", "2024-01-03", "2024-01-04"]))
    tw = pd.to_datetime(["2024-01-03", "2024-01-04", "2024-01-05"])
    assert list(market.align(us, tw, prior=True)) == [1.0, 2.0, 3.0]
    assert list(market.align(us, tw, prior=False)) == [2.0, 3.0, 3.0]


def test_linkage_recovers_beta_and_pending_move():
    rng = np.random.default_rng(3)
    days = pd.bdate_range("2023-01-02", periods=200)
    us_ret = rng.normal(0, 0.01, 200)
    us = pd.Series(100 * np.exp(np.cumsum(us_ret)), index=days)
    tw_ret = np.concatenate([[0.0], 0.5 * us_ret[:-1]]) + rng.normal(0, 0.001, 200)  # follows last night's US move
    tw = pd.Series(100 * np.exp(np.cumsum(tw_ret)), index=days)
    res = market.linkage(tw, [("US", "us", us, True)])
    d = res["drivers"][0]
    assert d["beta"] == pytest.approx(0.5, abs=0.05) and d["corr"] > 0.9 and res["r2"] > 0.8
    assert res["has_pending"] and res["implied_next"] == pytest.approx(0.5 * us_ret[-1], abs=0.002)


def test_risk_parts_total_and_levels():
    calm = {"regime": "bull", "drawdown": 0.0, "breadth": 80.0, "foreign20_ratio": 0.03, "foreign_streak": 4,
            "fut_pct": 0.9, "maint": 1.75, "vix": 13.0, "vix_term": 0.85, "oas": 2.8, "oas_chg10": 0.0,
            "soxx_r20": 0.1, "ndq_r20": 0.06, "fx_r20": -0.03, "fsi": 3.0, "liq_chg13": 0.04}
    parts = market.risk_parts(calm)
    assert len(parts) == 8 and "futures" not in {p["key"] for p in parts} and market.risk_total(parts) < 10 and market.risk_level(market.risk_total(parts))["name"] == "低"
    panic = {"regime": "bear", "drawdown": -0.3, "breadth": 5.0, "foreign20_ratio": -0.08, "foreign_streak": -12,
             "fut_pct": 0.0, "maint": 1.35, "vix": 40.0, "vix_term": 1.2, "oas": 7.0, "oas_chg10": 1.5,
             "soxx_r20": -0.2, "ndq_r20": -0.1, "fx_r20": 0.04, "fsi": -3.0, "liq_chg13": -0.06}
    total = market.risk_total(market.risk_parts(panic))
    assert total > 90 and market.risk_level(total)["name"] == "高"
    some = market.risk_parts({"vix": 23.0, "maint": None})  # missing inputs are dropped, weights renormalise
    assert [p["key"] for p in some] == ["vol"] and market.risk_total(some) == pytest.approx(50)
    # the stress index overlaps the volatility and credit components, so it is not a component itself
    assert "stress" not in [p["key"] for p in parts] and "liquidity" in [p["key"] for p in parts]


def test_risk_history_and_bucket_stats():
    idx = pd.bdate_range("2023-01-02", periods=300)
    comps = {"trend": pd.Series(10.0, index=idx), "vol": pd.Series(20.0, index=idx), "credit": pd.Series(80.0, index=idx[100:])}
    hist = market.risk_history(comps, idx)
    assert len(hist) == 200 and hist.iloc[0] == pytest.approx((20 * 10 + 10 * 20 + 10 * 80) / 40, abs=0.1)
    close = pd.Series(np.linspace(100, 200, 300), index=idx)
    rows = market.bucket_stats(hist, close)
    assert rows[0]["level"] == "中等" and rows[0]["1w"]["up"] == 1.0


def test_evaluate_logs_only_count_matured_forecasts():
    idx = pd.bdate_range("2026-11-02", periods=70)
    frames = {f"S{i}": pd.DataFrame({"close": 100 * (1 + 0.002 * i) ** np.arange(70)}, index=idx) for i in range(12)}
    d0 = idx[9].strftime("%Y-%m-%d")                            # 2026-11-13, the first live snapshot
    old = idx[2].strftime("%Y-%m-%d")                           # an earlier model: skipped
    snap = {s: [100, i / 11, i / 11, i / 11] for i, s in enumerate(frames)}   # better score, faster riser
    res = market.evaluate_log({old: snap, d0: snap}, frames, scoring.HORIZONS)
    assert res["1w"]["snapshots"] == 1 and res["1w"]["n"] == 12 and res["1w"]["hit"] == 1.0
    assert res["1w"]["bull_ret"] > 0 > res["1w"]["bear_ret"]
    assert res["1q"] == {"n": 0, "snapshots": 0}  # 63 sessions have not passed
    f = frames["S0"]
    ilog = {d0: {"S0": {"close": 100, "h": {"1w": [0.6, 0.0, 1.0], "1m": [0.4, 0.0, 1e9]}}}, old: {"S0": {"h": {"1w": [0.6, 0, 1e9]}}}}
    rows = market.evaluate_index_log(ilog, {"S0": f}, scoring.HORIZONS)
    assert [(r["h"], r["dir_ok"], r["in_range"]) for r in rows] == [("1w", None, False), ("1m", None, True)]
    dd = market.drawdown_odds(pd.Series("x", index=idx), pd.Series(np.r_[np.full(35, 100.0), np.full(35, 90.0)], index=idx))
    assert dd["x"]["n_eff"] <= 4 and 0 <= dd["x"]["ci"][0] <= dd["x"]["dd"] <= dd["x"]["ci"][1] <= 1


def test_review_1115_fixes():
    from pipeline import build, funds, leading, prices, research
    # VIX +65% in a day that is undone within a week is real: kept with the index threshold
    idx = pd.bdate_range("2024-07-01", periods=30)
    v = pd.Series(16.0, index=idx); v.iloc[10] = 26.4; v.iloc[11] = 17.0
    df = pd.DataFrame({"open": v, "high": v, "low": v, "close": v, "volume": 0.0})
    kept, *_ = prices.sanitize(df, market="US", spike_limit=build.SPIKE["VIX"])
    gone, *_ = prices.sanitize(df, market="US")
    assert idx[10] in kept.index and idx[10] not in gone.index   # the stock rule would have deleted it
    # evidence: no carrying a value across a long gap
    close = pd.Series(np.linspace(100, 120, 400), index=pd.bdate_range("2023-01-02", periods=400))
    x = pd.Series(np.arange(400.0), index=close.index).drop(close.index[200:230])
    assert research.evidence(x, close, 1)["n"] < 390
    # max pain stays in the trimmed ladder
    ladder = [[k, 100 - i, 100 - i] for i, k in enumerate(range(40000, 41600, 100))] + [[45000, 1, 1]]
    assert 45000 in [r[0] for r in leading.trim_ladder(ladder, 14, keep=(45000,))]
    # rounding like the page
    assert build.half_up(68.5) == 69 and build.half_up(7886.5) == 7887
    # fund: a category average that contradicts the peer rank is not used
    recs = [{"group": "債", "span_years": 5, "ret": {"3y": 0.18, "1y": 0.06}, "cat": {"3y": 0.445}, "beat": {"3y": 75, "1y": 70},
             "excess_ann": 0.01, "sharpe": 1.0, "mdd_3y": -0.05, "fee": 1.0}]
    funds.rescore(recs)
    assert recs[0]["excess_cat"] == 0.01
    assert leading.revenue_momentum({"2025-01": 1.0, **{f"2025-{m:02d}": 1.0 for m in range(3, 13)}, "2026-01": 1.0}) is None


def test_momentum_lists_and_alerts():
    base = {"code": "1", "market": "TW", "ma20": 100.0, "ma60": 95.0, "horizons": {"1w": {"p_up": 0.6}}, "factors": {"trend": 0.5, "momentum": 0.5}}
    strong = {**base, "symbol": "A", "name": "a", "close": 105.0, "tactical": 0.4, "r20": 0.05, "rsi": 55, "foreign_streak": 4, "structural": 0.3}
    fading = {**base, "symbol": "B", "name": "b", "close": 98.0, "tactical": 0.1, "r20": -0.02, "rsi": 50, "foreign_streak": -5,
              "factors": {"trend": 0.6, "momentum": 0.1}, "overall": 0.1}
    acc, weak = market.momentum_lists([strong, fading], {"A": 0.2, "B": 0.4})
    assert [r["symbol"] for r in acc] == ["A"] and "籌碼分數上升" in acc[0]["tags"]
    assert [r["symbol"] for r in weak] == ["B"] and {"籌碼分數下滑", "跌破月線", "外資連賣"} <= set(weak[0]["tags"])
    al = market.alerts({"risk": 75.0, "risk_prev": 60.0, "regime": "bear", "regime_prev_run": "pullback", "foreign_streak": -10,
                        "maint": 1.38, "vix_term": 1.1, "fut_pct": 0.0, "fut_net": -100000.0, "soxx_r20": -0.2})
    titles = [a["title"] for a in al]
    assert al[0]["level"] == 2 and "市場週期轉變" in titles and "融資維持率偏低" in titles and "VIX 期限結構倒掛" in titles
    assert market.alerts({"risk": 20.0, "regime": "bull", "foreign_streak": 6}) == [
        {"level": 0, "title": "外資連續買超", "text": "外資已連續 6 日買超。"}]


# ---------------- third batch: calibration, residual momentum, liquidity, pick changes ----------------
def _noise_frames(n_stocks=30, n=500, edge=0.0):
    """Synthetic technical frames: each stock has a fixed score, and `edge` sets how much daily drift it earns."""
    rng = np.random.default_rng(7)
    idx = pd.bdate_range("2023-01-02", periods=n)
    frames = {}
    for i in range(n_stocks):
        lvl = float(rng.uniform(-1, 1))
        score = pd.Series(lvl, index=idx)
        close = pd.Series(100 * np.exp(np.cumsum(rng.normal(0, 0.01, n) + edge * lvl * 0.004)), index=idx)
        frames[f"S{i}"] = pd.DataFrame({"close": close, "t_1w": score, "t_1m": score, "t_1q": score})
    return frames


def test_residual_momentum_ignores_what_the_market_explains():
    rng = np.random.default_rng(3)
    idx = pd.bdate_range("2024-01-01", periods=320)
    mkt_r = rng.normal(0.001, 0.01, 320)
    bench = pd.Series(100 * np.exp(np.cumsum(mkt_r)), index=idx)
    noise = rng.normal(0, 0.004, 320)
    passenger = pd.Series(50 * np.exp(np.cumsum(1.5 * mkt_r + noise)), index=idx)            # only beta
    own = pd.Series(50 * np.exp(np.cumsum(1.5 * mkt_r + noise + 0.002)), index=idx)          # beta plus its own drift
    a, b = scoring.residual_momentum(passenger, bench), scoring.residual_momentum(own, bench)
    assert abs(a.iloc[-1]) < 1.0 and b.iloc[-1] > a.iloc[-1] + 1.5
    assert scoring.residual_momentum(passenger.head(100), bench).empty
    ic = scoring.factor_ic({"A": a}, {"A": passenger})
    assert set(ic) == {"1w", "1m", "1q"} and ic["1w"] is None                                # one stock is no cross-section


def test_net_liquidity_units_and_alignment():
    from pipeline import leading
    w = pd.date_range("2026-01-07", periods=3, freq="W-WED")
    walcl = pd.Series([6_700_000.0, 6_750_000.0, 6_760_000.0], index=w)
    tga = pd.Series([900_000.0, 950_000.0, 910_000.0], index=w)
    rrp = pd.Series([100.0, 50.0], index=[w[0] - pd.Timedelta(days=1), w[1] + pd.Timedelta(days=2)])  # daily, billions
    nl = leading.net_liquidity(walcl, tga, rrp)
    assert nl.iloc[0] == pytest.approx(6.7 - 0.9 - 0.1) and nl.iloc[1] == pytest.approx(6.75 - 0.95 - 0.1)
    assert nl.iloc[2] == pytest.approx(6.76 - 0.91 - 0.05)
    assert float(market.liquidity_risk(0.03)) == 0 and float(market.liquidity_risk(-0.05)) == 100


def test_pick_changes_compare_with_the_previous_week():
    from pipeline import leading
    mk = lambda d, syms: {"date": d, "picks": [{"symbol": x} for x in syms]}  # noqa: E731
    earlier = [mk("2026-10-28", ["A", "B", "C"]), mk("2026-11-04", ["B", "A", "D"]), mk("2026-11-10", ["Z", "A"])]
    ch = leading.pick_changes(["A", "E", "B"], earlier, "2026-11-11")   # 11/10 is the same week: not the reference
    assert ch["ref_date"] == "2026-11-04" and ch["dropped"] == ["D"]
    assert ch["by_symbol"]["A"] == {"new": False, "prev_rank": 2, "move": 1, "weeks": 3}
    assert ch["by_symbol"]["B"]["move"] == -2 and ch["by_symbol"]["E"] == {"new": True, "prev_rank": None, "move": None, "weeks": 1}
    only = leading.pick_changes(["A"], [mk("2026-11-10", ["Z", "A"])], "2026-11-11")       # nothing older: use what there is
    assert only["ref_date"] == "2026-11-10" and only["by_symbol"]["A"]["prev_rank"] == 2
    assert only["by_symbol"]["A"]["weeks"] == 1                                             # same week: still the first
    assert leading.pick_changes(["A"], [], "2026-11-11")["ref_date"] is None


# ---------------- 2026-11 review: one slow score, relative strength, price integrity, flags ----------------
def test_forecast_is_a_range_around_todays_price():
    for sc in (-1, 0, 1):
        f = scoring.forecast(100, 0.02, sc, 21, p_up=0.57)
        assert f["exp_ret"] == 0 and f["low"] < 100 < f["high"] and f["p_up"] == 0.57
    assert scoring.forecast(100, 0.02, 1, 21)["p_up"] is None
    assert scoring.forecast(100, float("nan"), 0.2, 5)["sigma"] > 0  # NaN vol falls back


def test_one_slow_score_and_the_auxiliary_reads():
    tf = scoring.tech_frame(make_df(trend(400, 0.003)))
    assert tf["t_1w"].equals(tf["t_slow"]) and tf["t_1q"].equals(tf["t_slow"])
    assert tf["hi52"].dropna().le(1.0 + 1e-9).all()
    tw = scoring.score_stock(tf, 0.8, -0.5, 0.0, tech=0.4)
    us = scoring.score_stock(tf, 0.8, -0.5, 0.0, slow_chips=True, tech=0.4)
    assert {f["score"] for f in tw["horizons"].values()} == {round(0.60 * 0.4 + 0.25 * 0.8 + 0.15 * -0.5, 3)}
    assert us["horizons"]["1w"]["score"] == pytest.approx(0.80 * 0.4 + 0.05 * 0.8 + 0.15 * -0.5, abs=2e-3)
    assert tw["tactical"] == 0.8 and tw["structural"] == pytest.approx(-0.5)   # chips, fundamentals
    assert us["tactical"] is None and us["structural"] == pytest.approx(0.7 * -0.5 + 0.3 * 0.8)
    assert scoring.score_stock(tf, 0.8, -0.5, 0.3, tech=0.4)["overall"] == tw["overall"]  # buzz weighs nothing
    assert scoring.setup_tag(0.3, 0.4) == "基本面與籌碼分數同為正"
    assert scoring.setup_tag(0.3, 0.4, tactical_prev=0.0) == "基本面分數為正，籌碼分數本週轉正"
    assert scoring.setup_tag(-0.3, 0.4) == "基本面分數為正、籌碼分數為負"
    assert not any(w in (scoring.setup_tag(a, b) or "") for a in (-0.5, 0.5) for b in (-0.5, 0.5) for w in ("偏多", "偏空"))


def test_tech_panel_ranks_within_the_market():
    idx = pd.bdate_range("2025-01-01", periods=3)
    mk = lambda slow, hi: pd.DataFrame({"t_slow": slow, "hi52": hi}, index=idx)  # noqa: E731
    frames = {"A": mk([0.9] * 3, [0.5] * 3), "B": mk([0.1] * 3, [1.0] * 3), "C": mk([-0.5] * 3, [0.7] * 3)}
    us = scoring.tech_panel(frames, "US").iloc[-1]
    assert us["A"] == pytest.approx(1.0) and us["C"] == pytest.approx(2 / 3 * 0.5 * 2 - 1)
    tw = scoring.tech_panel(frames, "TW").iloc[-1]
    assert tw["B"] > us["B"] and tw["A"] < us["A"]                              # the 52-week high moves B up


def _rel_world(edge, n_stocks=40, n=500):
    rng = np.random.default_rng(11)
    idx = pd.bdate_range("2023-01-02", periods=n)
    lv = pd.Series(np.linspace(-1, 1, n_stocks), index=[f"S{i}" for i in range(n_stocks)])
    panel = pd.DataFrame({s: [v] * n for s, v in lv.items()}, index=idx)
    market = np.cumsum(rng.normal(0.001, 0.01, n))                             # a rising market for everyone
    closes = pd.DataFrame({s: 100 * np.exp(market + np.cumsum(rng.normal(0, 0.01, n) + edge * v * 0.002))
                           for s, v in lv.items()}, index=idx)
    return panel, closes


def test_fit_relative_finds_skill_only_where_it_exists():
    none = market.fit_relative(*_rel_world(0.0), {"1m": 21})["1m"]
    assert none["k"] < 0.05 and not none["edge"] and none["base_up"] > 0.5      # the market rose; no skill
    real = market.fit_relative(*_rel_world(1.0), {"1m": 21})["1m"]
    assert real["k"] > 0.1 and real["edge"] and real["brier"] < real["brier_coin"]
    assert sum(b["n"] for b in real["bins"]) == real["n"]
    assert market.p_beat(1.0, 0.1) == pytest.approx(0.6) and market.p_beat(-1.0, 0.5) == 0.3


def test_sanitize_removes_bad_bars_and_adjusts_actions():
    from pipeline import prices
    idx = pd.bdate_range("2026-08-03", periods=40)
    c = pd.Series(100.0, index=idx)
    c.iloc[20:] = 34.0                                       # 1-for-3 split on idx[20]
    c.iloc[10] = 300.0                                       # one bad bar, undone the next day
    df = pd.DataFrame({"open": c, "high": c, "low": c, "close": c, "volume": 1.0})
    sunday = pd.DataFrame({"open": [1.0], "high": [1.0], "low": [1.0], "close": [1.0], "volume": [1.0]},
                          index=[pd.Timestamp("2026-08-09")])
    df = pd.concat([df, sunday]).sort_index()
    ev = {idx[20].strftime("%Y-%m-%d"): 0.34}
    out, applied, notes, total = prices.sanitize(df, market="TW", code="6669", calendar=idx, events=ev)
    r = out["close"].pct_change().dropna()
    assert r.abs().max() < 0.105 and len(out) == 39 and applied and total == pytest.approx(0.34)
    again, applied2, _, total2 = prices.sanitize(out, market="TW", code="6669", calendar=idx, events=ev, applied=applied)
    assert total2 == 1.0 and applied2 == applied                              # never applied twice
    gap = c.copy(); gap.iloc[25:] = 50.0                                       # an unannounced seam
    seam = pd.DataFrame({"open": gap, "high": gap, "low": gap, "close": gap, "volume": 1.0})
    fixed, *_ = prices.sanitize(seam.drop(idx[10]), market="TW", code="2330", calendar=idx)
    assert fixed["close"].pct_change().abs().max() < 0.105
    rally = pd.Series([100.0, 100.0, 118.0], index=pd.DatetimeIndex(["2026-11-26", "2026-11-27", "2026-12-01"]))
    two = pd.DataFrame({"open": rally, "high": rally, "low": rally, "close": rally, "volume": 1.0})
    kept, _, notes2, total3 = prices.sanitize(two, market="TW", code="2330")   # 11/30 missing: two limit-ups
    assert total3 == 1.0 and not notes2 and list(kept["close"]) == [100.0, 100.0, 118.0]
    us = pd.DataFrame({"open": 1.0, "high": 1.0, "low": 1.0, "close": 1.0, "volume": 1.0},
                      index=pd.DatetimeIndex(["2025-05-23", "2025-05-26", "2025-05-27"]))
    assert list(prices.sanitize(us, market="US")[0].index.day) == [23, 27]    # Memorial Day
    assert pd.Timestamp("2026-04-03").date() in prices.nyse_holidays(2026)      # Good Friday


def test_trading_flags_and_insider_parsing():
    fl = twse.parse_trading_flags(
        [{"Code": "3189", "DispositionPeriod": "115/11/10～115/11/16", "DispositionMeasures": "第一次處置", "ReasonsOfDisposition": "連續三次"}],
        [{"Code": "", "NumberOfAnnouncement": "0"}, {"Code": "2455", "NumberOfAnnouncement": "2", "TradingInfoForAttention": "x", "Date": "1151113"}],
        [{"Code": "6108", "RecentlyMetAttentionSecuritiesCriteria": "連續二次"}],
        [{"Code": "00878", "Date": "1151117", "Exdividend": "息", "CashDividend": "1.250000"}])
    assert fl["3189"]["punish"] == {"from": "2026-11-10", "to": "2026-11-16", "measure": "第一次處置", "reason": "連續三次"}
    assert fl["2455"]["notice"]["count"] == 2 and "" not in fl and fl["6108"]["near_punish"] == "連續二次"
    assert fl["00878"]["exdiv"] == {"date": "2026-11-17", "kind": "息", "cash": 1.25}


def test_previous_week_picks_ignore_the_same_week():
    from pipeline import leading
    c = [{"date": "2026-11-04", "picks": [{"symbol": "A"}]}, {"date": "2026-11-11", "picks": [{"symbol": "B"}]},
         {"date": "2026-11-13", "picks": [{"symbol": "C"}]}]
    assert leading.previous_week_picks(c, "2026-11-13") == {"A"}
    assert leading.previous_week_picks(c, "2026-11-18") == {"C"}
    assert leading.previous_week_picks([], "2026-11-18") == set()


# ---------------- OTC, foreign holding, TAIFEX history, Form 4 ----------------
def test_tpex_tables():
    from pipeline import tpex
    q = tpex.parse_day_quotes({"fields": ["代號", "名稱", "收盤 ", "漲跌", "開盤 ", "最高 ", "最低", "成交股數  "],
                               "data": [["6488", "環球晶", "1,085.00", "+5", "1,055.00", "1,135.00", "1,045.00", "24,330,000"],
                                        ["1234", "沒成交", "---", "", "", "", "", "0"]]})
    assert q == {"6488": (1055.0, 1135.0, 1045.0, 1085.0, 24330000.0)}
    row = ["6488", "環球晶", "1", "1", "741,269", "0", "0", "0", "1", "1", "741,269", "1", "1", "-341,881",
           "1", "1", "-77,499", "1", "1", "-116,695", "1", "1", "-194,194", "205,194"]
    assert tpex.parse_inst({"data": [row]}) == {"6488": (741269.0, -341881.0, -194194.0, -77499.0, -116695.0)}
    bad = row[:]; bad[23] = "999"
    with pytest.raises(ValueError):
        tpex.parse_inst({"data": [bad]})
    fl = tpex.parse_flags([{"SecuritiesCompanyCode": "6147", "DispositionPeriod": "1151112~1151118", "DispositionReasons": "連續3個營業日"}],
                          [{"SecuritiesCompanyCode": "1815", "TradingInformation": "當沖比率", "Date": "1151113"}],
                          [{"SecuritiesCompanyCode": "3105", "ExRrightsExDividendDate": "1151120", "ExRrightsExDividend": "除息", "CashDividend": "1.5"}])
    assert fl["6147"]["punish"]["to"] == "2026-11-18" and fl["1815"]["notice"]["count"] == 1
    assert fl["3105"]["exdiv"] == {"date": "2026-11-20", "kind": "息", "cash": 1.5}


def test_foreign_holding_parser():
    j = {"stat": "OK", "fields": ["證券代號", "證券名稱", "國際證券編碼", "發行股數", "外資及陸資尚可投資股數", "全體外資及陸資持有股數",
                                  "外資及陸資尚可投資比率", "全體外資及陸資持股比率", "外資及陸資共用法令投資上限比率"],
         "data": [["2330", "台積電", "x", "1", "1", "1", 31.89, 68.1, "100.00"]]}
    orig = twse._rwd
    twse._rwd = lambda *a, **k: j
    try:
        assert twse.foreign_holding("2026-11-12")["2330"] == {"pct": 68.1, "room": 31.89, "limit": 100.0}
    finally:
        twse._rwd = orig


def test_taifex_history_parsers():
    from pipeline import leading
    fut = [["2026/10/14", "TX", "202610", "1", "1", "1", "1", "1", "1", "1", "48798", "105601", "", "", "", "", "", "一般"],
           ["2026/10/14", "TX", "202611", "1", "1", "1", "1", "1", "1", "1", "48900", "20000", "", "", "", "", "", "一般"],
           ["2026/10/14", "TX", "202610", "1", "1", "1", "1", "1", "1", "1", "-", "-", "", "", "", "", "", "盤後"]]
    assert leading.parse_front_settle(fut) == {"2026-10-14": 48798.0}
    assert leading.parse_total_oi(fut) == {"2026-10-14": 125601.0}
    assert leading.parse_pcr_hist([["2026/11/12", "1", "1", "98", "1", "1", "66.69"]]) == {"2026-11-12": pytest.approx(0.6669)}
    lt = [["2026/10/14", "TX", "臺股期貨", "999999", "0", "1", "1", "85177", "83794", "126583"],
          ["2026/10/14", "TX", "臺股期貨", "999999", "1", "1", "1", "1", "999", "126583"],
          ["2026/10/14", "TX", "臺股期貨", "202610", "0", "1", "1", "1", "999", "126583"]]
    assert leading.parse_top10_hist(lt) == {"2026-10-14": pytest.approx((85177 - 83794) / 126583)}
    cp = [["2026/10/14", "臺指選擇權", "CALL", "外資及陸資", *["0"] * 10, "2250"],
          ["2026/10/14", "臺指選擇權", "PUT", "外資及陸資", *["0"] * 10, "-4306"],
          ["2026/10/14", "臺指選擇權", "CALL", "投信", *["0"] * 10, "99"]]
    assert leading.parse_foreign_options(cp) == {"2026-10-14": {"call": 2250.0, "put": -4306.0}}
    assert leading.options_stance(2250, -4306) == 1 and leading.options_stance(-1, 5) == -1 and leading.options_stance(1, 1) == 0
    inst = [["2026/10/14", "小型臺指期貨", "自營商", *["0"] * 10, "-500"], ["2026/10/14", "小型臺指期貨", "外資", *["0"] * 10, "-1500"],
            ["2026/10/14", "臺股期貨", "外資", *["0"] * 10, "-9999"]]
    assert leading.parse_inst_net_oi(inst, "小型臺指期貨") == {"2026-10-14": -2000.0}


FORM4 = """<?xml version="1.0"?><ownershipDocument>
<reportingOwner><reportingOwnerId><rptOwnerName>DOE JANE</rptOwnerName></reportingOwnerId>
<reportingOwnerRelationship><isDirector>0</isDirector><isOfficer>1</isOfficer><officerTitle>CFO</officerTitle></reportingOwnerRelationship></reportingOwner>
<aff10b5One>0</aff10b5One>
<nonDerivativeTable>
<nonDerivativeTransaction><transactionDate><value>2026-11-04</value></transactionDate><transactionCoding><transactionCode>P</transactionCode></transactionCoding>
<transactionAmounts><transactionShares><value>1000</value></transactionShares><transactionPricePerShare><value>50.5</value></transactionPricePerShare></transactionAmounts></nonDerivativeTransaction>
<nonDerivativeTransaction><transactionDate><value>2026-11-04</value></transactionDate><transactionCoding><transactionCode>G</transactionCode></transactionCoding>
<transactionAmounts><transactionShares><value>9</value></transactionShares><transactionPricePerShare><value>0</value></transactionPricePerShare></transactionAmounts></nonDerivativeTransaction>
</nonDerivativeTable></ownershipDocument>"""


def test_form4_keeps_open_market_trades_only():
    t = us_data.parse_form4(FORM4)
    assert t == [{"date": "2026-11-04", "owner": "Doe Jane", "role": "CFO", "type": "buy", "shares": 1000.0,
                  "value": 50500.0, "planned": False}]
    s = us_data.insider_summary(t + [{"date": "2026-01-01", "type": "sell", "value": 9e9, "owner": "x", "planned": False}], "2026-08-01")
    assert s["buys"] == 1 and s["sells"] == 0 and s["buyers"] == 1 and s["last"] == "2026-11-04"


def test_carry_flags_keeps_only_unexpired_facts():
    f = {"3189": {"punish": {"from": "2026-11-03", "to": "2026-11-16"}, "notice": {"count": 1}},
         "2455": {"punish": {"from": "2026-10-01", "to": "2026-11-10"}},
         "0056": {"exdiv": {"date": "2026-11-20", "kind": "息", "cash": 1.0}}}
    out = twse.carry_flags(f, "2026-11-14")
    assert out == {"3189": {"punish": {"from": "2026-11-03", "to": "2026-11-16"}},
                   "0056": {"exdiv": {"date": "2026-11-20", "kind": "息", "cash": 1.0}}}


def test_sanitize_applies_one_event_per_date_whatever_the_rounding():
    from pipeline import prices
    idx = pd.bdate_range("2026-10-01", periods=30)
    c = pd.Series(100.0, index=idx); c.iloc[15:] = 97.07
    df = pd.DataFrame({"open": c, "high": c, "low": c, "close": c, "volume": 1.0})
    d = idx[15].strftime("%Y-%m-%d")
    out, applied, _, total = prices.sanitize(df, market="TW", code="0056", calendar=idx, events={d: 0.9707})
    assert total == pytest.approx(0.9707)
    again, applied2, _, total2 = prices.sanitize(out, market="TW", code="0056", calendar=idx,
                                                 events={d: 0.970723}, applied=applied)
    assert total2 == 1.0 and applied2 == applied and again["close"].iloc[0] == pytest.approx(97.07)
    from pipeline.build import fill_scale
    assert fill_scale([f"{d}:0.970723", f"{d}:0.970700"], idx[0]) == pytest.approx(0.970723)


def test_fundamentals_losses_odd_yields_and_financials():
    from pipeline import scoring
    from pipeline.build import industry_fallback
    loss, n = scoring.fund_tw({"pe": None, "eps": -1.2, "rev_yoy": 0})
    cheap, _ = scoring.fund_tw({"pe": 10, "eps": 3.0, "rev_yoy": 0})
    assert loss < 0 < cheap and any("虧損" in t for t, _ in n)
    assert scoring.odd_yield(125.97, 5.42) and scoring.odd_yield(9.0, 20) and not scoring.odd_yield(5.0, 15)
    odd, _ = scoring.fund_tw({"pe": 14, "yield": 125.97, "rev_yoy": 0})
    plain, _ = scoring.fund_tw({"pe": 14, "yield": None, "rev_yoy": 0})
    assert odd == plain                                   # an implausible yield earns nothing
    us_loss, _ = scoring.fund_us({"pe": None, "eps_ttm": -0.04, "rev_yoy": 0})
    assert us_loss < 0
    assert industry_fallback("2885") == "金融保險業" and industry_fallback("6199") == "其他"


def test_drawdown_odds_counts_falls_within_the_window():
    idx = pd.bdate_range("2026-01-01", periods=60)
    close = pd.Series(100.0, index=idx); close.iloc[30:40] = 90.0
    groups = pd.Series(["a"] * 25 + ["b"] * 35, index=idx)
    d = market.drawdown_odds(groups, close)
    assert d["a"]["dd"] > 0.4 and d["b"]["dd"] < d["a"]["dd"]


def test_evidence_grades_cards_against_the_index():
    from pipeline import research
    import numpy as np
    rng = np.random.default_rng(7)
    idx = pd.bdate_range("2022-01-03", periods=900)
    close = pd.Series(100 * np.exp(np.cumsum(rng.normal(0, 0.01, len(idx)))), index=idx)
    fwd = close.shift(-20) / close - 1
    leak = (fwd + rng.normal(0, 0.01, len(idx))).shift(1)          # known one day early: strong by design
    good = research.evidence(leak.dropna(), close, 1)
    noise = research.evidence(pd.Series(rng.normal(size=len(idx)), index=idx), close, 1)
    short = research.evidence(pd.Series(1.0, index=idx[-50:]), close, 1)
    assert good["grade"] == "A" and good["agree"] and noise["grade"] in ("C", "B") and short["grade"] == "D"
    assert research.evidence(leak.dropna(), close, -1)["agree"] is False


def test_follow_track_uses_next_open_costs_and_sample_rule():
    from pipeline import leading
    idx = pd.bdate_range("2026-01-05", periods=30)
    up = pd.DataFrame({"open": np.linspace(100, 129, 30), "close": np.linspace(100.5, 129.5, 30)}, index=idx)
    flat = pd.DataFrame({"open": 100.0, "close": 100.0}, index=idx)
    frames = {"A.TW": up, "B.TW": flat, "0050.TW": flat}
    cohorts = [{"date": "2026-01-05", "picks": [{"symbol": "A.TW", "market": "TW"}]},
               {"date": "2026-01-12", "picks": [{"symbol": "A.TW", "market": "TW"}]}]
    out = leading.follow_track(cohorts, frames, {"TW": "0050.TW"}, {"TW": ["A.TW", "B.TW"]})
    first = out["rows"][0]
    assert first["exit"] == "2026-01-13" and not first["open"]
    assert first["net"] == pytest.approx(106 / 101 - 1 - 0.00585, abs=1e-4) and first["beat_median"] == 1.0
    assert out["summary"]["TW"]["verdict"].startswith("樣本不足")


def test_stress_replay_picks_separate_worst_windows():
    from pipeline import research
    idx = pd.bdate_range("2021-01-04", periods=700)
    bench = pd.Series(100.0, index=idx)
    bench.iloc[200:220] = np.linspace(100, 80, 20); bench.iloc[220:] = 80.0
    pick = bench * 1.0
    out = research.stress_replay({"X": 1.0}, {"X": pick}, bench, bench, n=2)
    assert len(out) == 2 and min(o["bench"] for o in out) <= -0.15
    assert all(abs(o["picks"] - o["bench"]) < 1e-9 for o in out)      # same prices -> same replay


def test_otc_warning_note_and_day_trading_parsers():
    from pipeline import tpex
    fl = tpex.parse_flags([], [{"SecuritiesCompanyCode": "3441", "TradingInformation": "x", "Date": "1151113"}], [],
                          [{"SecuritiesCompanyCode": "3441", "AccumulationSituation": "115年11月10日至115年11月13日連續四次"}])
    assert fl["3441"]["near_punish"].endswith("連續四次") and fl["3441"]["notice"]["count"] == 4
    j = {"stat": "OK", "tables": [{"fields": ["當日沖銷交易總成交股數"], "data": [["1"]]},
                                  {"fields": ["證券代號", "證券名稱", "暫停現股賣出後現款買進當沖註記", "當日沖銷交易成交股數",
                                              "當日沖銷交易買進成交金額", "當日沖銷交易賣出成交金額"],
                                   "data": [["1802", "台玻", "", "84,000,000", "1", "1"]]}]}
    assert twse.parse_day_trading(j) == {"1802": 84000000.0}


def test_margin_and_etf_nav_parsers():
    rows = [{"年度": "115", "季別": "3", "公司代號": "1101", "營業收入(百萬元)": "112522.88",
             "毛利率(%)(營業毛利)/(營業收入)": "18.87", "營業利益率(%)(營業利益)/(營業收入)": "8.51",
             "稅後純益率(%)(稅後純益)/(營業收入)": "7.04"}]
    assert twse.parse_margins(rows)["1101"] == {"gm": 18.87, "om": 8.51, "nm": 7.04, "rev_m": 112522.88, "period": "2026Q3"}
    j = {"a1": [{"msgArray": [{"a": "0050", "c": 1000.0, "d": -10.0, "e": 101.0, "f": 100.0, "g": 1.0, "j": "15:00:00"}]}]}
    assert twse.parse_etf_nav(j)["0050"] == {"prem": 1.0, "nav": 100.0, "aum": 100000.0, "flow": -1000.0, "time": "15:00:00"}


def test_valuation_band_and_preregistration_list():
    from pipeline import research
    hist = {f"20{22 + i // 12}-{i % 12 + 1:02d}": [10.0 + i, 1.0 + i / 10] for i in range(30)}
    vb = research.valuation_band(hist, 25.0, None)
    assert vb["pe_pct"] == pytest.approx(16 / 30, abs=1e-3) and vb["pe_band"] == [10.0, 25.0, 39.0] and "pb_pct" not in vb
    assert research.valuation_band({"2026-01": [10, 1]}, 12, 1) is None          # too short a history
    ids = [t["id"] for t in research.PREREGISTERED]
    assert len(ids) == len(set(ids)) and all(t["rule"] and t["judge"] for t in research.PREREGISTERED)


def test_feeds_calendar_and_atom():
    import datetime as dt
    from pipeline import feeds
    ics = feeds.calendar_ics([{"date": "2026-11-18", "kind": "結算", "text": "台指選擇權月選與台指期結算日; 含逗號, 分號"}],
                             dt.datetime(2026, 11, 14, 12, 0, 0))
    assert "DTSTART;VALUE=DATE:20261118" in ics and "DTEND;VALUE=DATE:20261119" in ics and "\\," in ics and r"\;" in ics
    assert all(len(line.encode()) <= 75 for line in ics.split("\r\n"))
    snaps = [{"week": "2026-W46", "date": "2026-11-13", "risk": {"score": 42, "name": "中等"},
              "picks": [{"symbol": "2465.TW", "name": "麗臺 & <A>"}]}]
    xml = feeds.atom_feed(snaps, dt.datetime(2026, 11, 14, 12, 0, 0))
    assert "<entry>" in xml and "&amp; &lt;A&gt;" in xml and "不構成投資建議" in xml


# ---------------- colour contrast (UX review 2026-11-14c, visual-9) ----------------
def _tokens(css: str, selector: str) -> dict:
    import re as _re
    out = {}
    for block in _re.findall(_re.escape(selector) + r"\s*\{([^}]*)\}", css):
        out.update(dict(_re.findall(r"--([\w-]+):\s*(#[0-9a-fA-F]{6})", block)))
    return out


def _contrast(a: str, b: str) -> float:
    def lum(hx):
        rgb = [int(hx[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        rgb = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
        return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
    hi, lo = sorted((lum(a), lum(b)), reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def test_colour_tokens_meet_wcag_aa_in_light_and_dark():
    from pathlib import Path
    css = (Path(__file__).resolve().parent.parent / "docs" / "style.css").read_text(encoding="utf-8")
    light = _tokens(css, ":root")
    dark = {**light, **_tokens(css, ':root[data-theme="dark"]')}
    text = [("ink", "bg"), ("ink-2", "bg"), ("ink-3", "bg"), ("ink-3", "surface-2"), ("ink-3", "surface"),
            ("rise", "bg"), ("rise", "surface"), ("rise", "surface-2"), ("fall", "bg"), ("fall", "surface"),
            ("fall", "surface-2"), ("warn", "surface"), ("warn", "warn-soft"), ("accent", "surface"), ("accent", "bg"),
            ("rk-ink", "rk1"), ("rk-ink", "rk2"), ("rk-on", "rk3")]
    parts = [("line-strong", "surface"), ("line-strong", "bg"), ("rk-line", "surface")]
    for name, t in (("light", light), ("dark", dark)):
        for fg, bg in text:
            assert _contrast(t[fg], t[bg]) >= 4.5, (name, fg, bg, round(_contrast(t[fg], t[bg]), 2))
        for fg, bg in parts:
            assert _contrast(t[fg], t[bg]) >= 3.0, (name, fg, bg, round(_contrast(t[fg], t[bg]), 2))



# ---------------- review 2026-11-14d: outside suggestions ----------------
def test_relative_strength_and_rs_high():
    idx = pd.bdate_range("2025-01-01", periods=300)
    b = pd.Series(np.linspace(100, 130, 300), index=idx)
    c = b * 1.0
    c.iloc[-21:] = c.iloc[-21:] * np.linspace(1.0, 1.1, 21)      # 10% better than the benchmark over 20 days
    rs = scoring.relative_strength(c, b)
    assert rs["rs20"] == pytest.approx(0.10 * b.iloc[-1] / b.iloc[-21], abs=1e-6)
    assert scoring.rs_high(c, b) is True and scoring.rs_high(c.tail(100), b) is None
    plan = scoring.trade_plan(pd.Series({"close": 100.0, "atr": 2.0, "ma20": 95.0, "ma60": 90.0, "rsi": 80}),
                              {"high": 110.0}, 0.6)
    assert "rr" not in plan and "stance" not in plan and plan["target"] == 110.0


def test_factor_check_grades_and_nw_mean_t():
    from pipeline import research
    rng = np.random.default_rng(1)
    idx = pd.bdate_range("2021-01-01", periods=900)
    cols = [f"S{i}" for i in range(40)]
    rets = pd.DataFrame(rng.normal(0, 0.02, (900, 40)), index=idx, columns=cols)
    closes = (1 + rets).cumprod() * 100
    opens = closes.shift(1).fillna(100.0)
    fut = closes.shift(-20) / opens.shift(-1) - 1 + rng.normal(0, 0.02, (900, 40))   # knows the future: grade A
    noise = pd.DataFrame(rng.normal(size=(900, 40)), index=idx, columns=cols)
    out = research.factor_check({"oracle": fut, "noise": noise}, opens, closes, ref=fut, lookback=900)
    assert out["oracle"]["grade"] == "A" and out["oracle"]["ic"][20] > 0.5 and out["oracle"]["corr_tech"] == 1.0
    assert out["noise"]["grade"] in ("C", "B") and abs(out["noise"]["ic"][20]) < 0.05
    short = research.factor_check({"x": fut}, opens.tail(100), closes.tail(100), lookback=100)
    assert short["x"]["grade"] == "D"
    x = rng.normal(0.1, 1, 500)
    plain = x.mean() / (x.std(ddof=1) / np.sqrt(len(x)))
    assert research.nw_mean_t(x, 0) == pytest.approx(plain, rel=1e-6)


def test_follow_track_charges_only_names_bought_and_skips_limit_up_opens():
    from pipeline import leading
    idx = pd.bdate_range("2026-01-05", periods=40)
    flat = pd.DataFrame({"open": 100.0, "close": 100.0}, index=idx)
    jump = flat.copy()
    jump.loc[idx[1]:, ["open", "close"]] = 110.0              # opens +10% the session after the list date
    frames = {"A.TW": flat, "B.TW": jump, "0050.TW": flat}
    cohorts = [{"date": "2026-01-05", "picks": [{"symbol": "A.TW", "market": "TW", "close": 100.0}]},
               {"date": "2026-01-12", "picks": [{"symbol": "A.TW", "market": "TW", "close": 100.0}]},
               {"date": "2026-01-19", "picks": [{"symbol": "A.TW", "market": "TW", "close": 100.0}]}]
    rows = leading.follow_track(cohorts, frames, {"TW": "0050.TW"}, {"TW": ["A.TW"]})["rows"]
    assert rows[0]["net"] == pytest.approx(-leading.TRACK_COST["TW"], abs=1e-4) and rows[0]["new"] == 1
    assert rows[1]["net"] == pytest.approx(0.0) and rows[1]["new"] == 0          # kept: no trade, no cost
    lim = [{"date": "2026-01-05", "picks": [{"symbol": "B.TW", "market": "TW", "close": 100.0},
                                            {"symbol": "A.TW", "market": "TW", "close": 100.0}]},
           {"date": "2026-01-12", "picks": [{"symbol": "A.TW", "market": "TW", "close": 100.0}]}]
    r0 = leading.follow_track(lim, frames, {"TW": "0050.TW"}, {"TW": ["A.TW"]})["rows"][0]
    assert r0["limit_skip"] == 1 and r0["new"] == 1
    assert r0["net"] == pytest.approx(-leading.TRACK_COST["TW"] / 2, abs=1e-4)   # B counts as cash, A pays a round trip
    assert {"t5", "t10", "t20", "beat20", "win20"} <= set(rows[0])


def test_entry_flow_windows_grid_and_divergence():
    from pipeline import leading
    c = [{"date": "2026-11-04", "picks": [{"symbol": "X", "close": 10}]},
         {"date": "2026-11-11", "picks": [{"symbol": "Y", "close": 5}]},
         {"date": "2026-11-18", "picks": [{"symbol": "X", "close": 12}]},
         {"date": "2026-11-25", "picks": [{"symbol": "X", "close": 13}]}]
    assert leading.entry_info(c, "X") == {"date": "2026-11-18", "close": 12}
    assert leading.entry_info(c, "Z") is None
    series = [(1000, 2000, None)] * 15 + [(1000, 2000, 3000)] * 5
    w = leading.flow_windows(series)
    assert w["foreign10"] == 10 and w["trust20"] == 40 and w["dealer5"] == 15
    assert w["dealer10"] is None and w["dealer20"] is None        # archived before the dealer leg was kept
    assert leading.flow_grid(0.05, 100) == "up_buy" and leading.flow_grid(0.0, -1) == "up_sell"
    assert leading.flow_grid(-0.1, 5) == "dn_buy" and leading.flow_grid(None, 5) is None
    f = leading.divergence_flags([-100] * 5, 2000, 0.03, 0.02, 10, 12, 900, 1000)
    assert f["sell_hold"] is True and f["buy_below"] is False and f["margin_hold"] is True and f["holders"] is None
    assert leading.divergence_flags([-100, 50, -100, -100, -100], 2000, 0.03, 0.02, 10, 12, None, None)["sell_hold"] is False
    assert leading.divergence_flags([-50] * 5, 2000, 0.03, 0.02, 10, 12, None, None)["sell_hold"] is False  # only -0.125 ADV
    assert leading.divergence_flags([100] * 5, 2000, 0.0, 0.0, 12, 12, 900, 150)["buy_below"] is False      # at the high
    assert leading.divergence_flags(None, None, 0.02, 0.0, 1, 1, 900, 150)["margin_hold"] is None           # too small a base
    assert leading.revenue_momentum({f"2025-{m:02d}": 100.0 for m in range(1, 13)} | {"2026-01": 130.0,
                                     "2026-02": 130.0, "2026-03": 130.0})["yoy3"] == pytest.approx(0.30)


def test_mention_drift_counts_first_mentions_only():
    from pipeline import leading
    idx = pd.bdate_range("2024-01-01", periods=400)
    bench = pd.DataFrame({"open": 100.0, "close": 100.0}, index=idx)
    stock = bench.copy()
    stock.loc[idx[201]:, ["open", "close"]] = 105.0      # opens the session after the mention 5% higher...
    stock.loc[idx[202]:, "close"] = 110.25               # ...and closes another 5% up from there
    frames = {"S": stock, "B": bench}
    d = idx[200].strftime("%Y-%m-%d")
    again = idx[205].strftime("%Y-%m-%d")                 # a repeat within 28 days does not count
    out = leading.mention_drift([(d, "S"), (again, "S")], frames, {"S": "TW"}, {"TW": "B"}, min_n=1)
    cell = next(c for c in out["cells"] if c["h"] == 5)
    assert out["events"] == 1 and cell["n"] == 1 and cell["mean"] == pytest.approx(0.05, abs=1e-6)
    few = leading.mention_drift([(d, "S")], frames, {"S": "TW"}, {"TW": "B"}, min_n=100)
    assert "mean" not in few["cells"][0]


def test_mention_timeline_contra_and_concentration():
    from pipeline import build, research
    today = dt.date(2026, 11, 18)
    store = {"first": {f"S{i}": "2020-01-01" for i in range(10)},
             "rows": [["2026-11-17", 0, "X"], ["2026-11-10", 0, "X"], ["2026-11-03", 0, "X"], ["2026-08-20", 0, "Y"],
                      ["2026-11-16", 0, "Y"], ["2026-11-17", 0, "Z"]]}
    assert build.mention_timeline(store, "X", today)["streak"] == 3
    y = build.mention_timeline(store, "Y", today)
    assert y["prior12"] == 1 and not y["first12"]
    assert build.mention_timeline(store, "Z", today)["first12"] is True
    assert build.mention_timeline({**store, "first": {"S0": "2026-10-01"}}, "Z", today)["first12"] is False
    r = {"watch_first": ["停損距離 34%"], "risks": ["RSI 82（≥ 80）", "股價跌破季線"], "rsi": 82, "pe_pct": 0.9,
         "margin_chg5": 0.06, "f5_adv": -0.3, "mentions": 3, "market": "US", "flags": {}}
    got = build.contra(r)
    assert got[0] == "停損距離 34%" and len(got) == 6 and sum("RSI" in t for t in got) == 1
    assert all(not any(w in t for w in ("看多", "看空", "觀望")) for t in got)
    rets = pd.DataFrame({"a": [0.01, -0.02, 0.03, 0.0] * 20, "b": [0.01, -0.02, 0.03, 0.001] * 20,
                         "c": [0.0, 0.01, -0.01, 0.02] * 20})
    cc = research.concentration(["金融", "金融", "電子"], ["A", "B", "C"], np.array([0.3, 0.2, 0.5]), rets)
    assert cc["industries"][0] == ["金融", 0.5, 2] and cc["top_pair"][:2] == ["A", "B"]


def test_regime_spread_and_industry_table():
    from pipeline import research
    rng = np.random.default_rng(3)
    idx = pd.bdate_range("2023-01-02", periods=200)
    cols = [f"S{i}" for i in range(30)]
    closes = pd.DataFrame(np.exp(np.cumsum(rng.normal(0, 0.01, (200, 30)), axis=0)) * 100, index=idx, columns=cols)
    fwd = closes.shift(-20) / closes - 1
    states = pd.Series(["bull"] * 100 + ["bear"] * 100, index=idx)
    panel = fwd.where(states.eq("bull"), pd.DataFrame(rng.normal(size=(200, 30)), index=idx, columns=cols), axis=0)
    out = research.regime_spread(panel, closes, states)
    assert out["bull"]["ic"] > 0.95 and abs(out["bear"]["ic"]) < 0.5 and out["bull"]["segments"] == 1
    vals = closes * 1e6
    ind = {c: ("甲" if i < 10 else "乙" if i < 25 else "丙") for i, c in enumerate(cols)}
    rows = research.industry_table(closes.tail(61), vals.tail(61), ind, closes.mean(axis=1), min_n=6)
    assert {r["name"] for r in rows} == {"甲", "乙"}                     # 丙 has only 5 members
    assert sum(r["share"] for r in rows) == pytest.approx(25 / 25, rel=0.3) and all(r["best"] for r in rows)


def test_podcast_chapters_platform_labels_and_summary_modes():
    raw = ("<p>本集業配：某某課程優惠碼 ABC</p><p>06:54 解析台積電重訊買 OpenAI 事件</p>"
           "<p>(12:30) 業配時間</p><p>收聽：Apple Podcasts、Spotify</p>")
    ep = {"title": "EP577 台積電", "_raw": raw, "_chunks": media.chunks(raw)}
    assert media.chapters(raw)[0] == ("06:54", "解析台積電重訊買 OpenAI 事件")
    assert media.summary_text(ep, "chapters", set(ep["_chunks"])) == "06:54 解析台積電重訊買 OpenAI 事件"
    assert media.summary_text(ep, "title", set(ep["_chunks"])) == ""
    m = media.build_matchers({"AAPL": ["Apple", "蘋果"], "2330.TW": ["台積電"]})
    text = media.episode_texts([ep])[0]
    assert "AAPL" not in media.find_mentions(text, m)                 # "Apple Podcasts" is a link label
    assert media.locate(m["2330.TW"], {**ep, "title": "EP577"}, set(ep["_chunks"]))["at"] == "06:54"
    rows = media.mention_rows([{**ep, "date": "2026-11-10"}], m)
    assert rows == [("2026-11-10", "2330.TW")]


def test_new_preregistered_tests_have_progress():
    from pipeline import build, research
    ids = {t["id"] for t in research.PREREGISTERED}
    assert {"rs_high", "podcast_drift", "regime_entry", "chip_divergence", "rev_accel", "industry_flow",
            "valuation_pct", "exdiv_entry"} <= ids
    st = build.preregistered_status({"podcast_drift": (3, 200), "regime_entry": (0, 3)})
    assert all(t["need"] > 0 for t in st) and next(t for t in st if t["id"] == "podcast_drift")["have"] == 3



def test_check_ai_flags_stale_numbers_banned_words_and_digest():
    from pipeline import check_ai
    amd = {"chg5d": 0.19, "pe": 116.1, "rsi": 61.0, "mentions": 3}
    note = "超微近一週大漲 44.4%，本益比 127 倍，RSI 61，近兩週 3 集提及。"
    errs = check_ai.stale_numbers(note, amd)
    assert any("近一週大漲 44.4" in e for e in errs) and any("本益比" in e for e in errs) and len(errs) == 2
    assert check_ai.stale_numbers("近一週上漲 19.0%，本益比 116 倍，3 集", amd) == []
    good = {"data_date": "2026-11-10", "digest_sha": "abc",
            "market": "".join(f"### 段落{i}\n" + "內容" * 40 + "\n" for i in range(4)),
            "podcast": {"overview": "概況" * 40, "stocks": {"NVDA": "分析" * 30}}, "etf": "ETF" * 60}
    assert check_ai.validate(good, "2026-11-10", ["NVDA"], digest_sha="abc") == []
    assert any("digest_sha" in e for e in check_ai.validate(good, "2026-11-10", ["NVDA"], digest_sha="new"))
    bad = {**good, "etf": "ETF 拉回可分批布局" + "ETF" * 60}
    assert any("布局" in e for e in check_ai.validate(bad, "2026-11-10", ["NVDA"]))
    ok = {**good, "etf": "以上不構成投資建議。" + "ETF" * 60}
    assert check_ai.validate(ok, "2026-11-10", ["NVDA"]) == []


def test_alert_events_categories(tmp_path, monkeypatch):
    import json
    from pipeline import build
    monkeypatch.setattr(build, "DATA", tmp_path)
    (tmp_path / "history" / "weekly").mkdir(parents=True)
    (tmp_path / "history" / "weekly" / "2026-W46.json").write_text(json.dumps(
        {"ranks": {"A": [40, 119], "B": [10, 119]}, "alerts": {"A": ["up"]}}), encoding="utf-8")
    idx = pd.bdate_range("2026-08-03", periods=80)
    c = np.r_[np.full(76, 100.0), [90.0, 95.0, 105.0, 130.0]]                 # back above the 60-day line, far above MA20
    df = pd.DataFrame({"open": c - 1, "high": c + 1, "low": c - 2, "close": c, "volume": np.r_[np.full(79, 1e6), 3e6]}, index=idx)
    df.loc[idx[-1], ["open", "low"]] = [100.0, 99.0]
    tf = scoring.tech_frame(df)
    recs = [{"symbol": "A", "market": "TW", "rank": [12, 119], "factors": {"fund": 0.6, "chips": -0.5}},
            {"symbol": "B", "market": "TW", "rank": [45, 119], "factors": {}}]
    build.tag_alert_events(recs, {"A": df, "B": df}, {"A": tf, "B": tf}, "2026-11-18")
    a, b = recs[0]["alerts"], recs[1]["alerts"]
    assert {"up", "hot", "div"} <= set(a["cats"]) and a["weeks"]["up"] == 2 and a["rank_chg"] == 28
    assert "dn" in b["cats"] and b["rank_chg"] == -35
    assert any("長紅" in t for t in a["items"])


# ---------------- source fallbacks (2026-11-20 audit) ----------------
def test_get_json_retries_an_empty_200_body(monkeypatch):
    from pipeline import http

    class R:
        def __init__(self, body):
            self.content = body

        def json(self):
            import json as _j
            return _j.loads(self.content)

    replies = [R(b""), R(b"[1, 2]")]
    monkeypatch.setattr(http, "request", lambda *a, **k: replies.pop(0))
    monkeypatch.setattr(http.time, "sleep", lambda s: None)
    assert http.get_json("https://openapi.taifex.com.tw/v1/x") == [1, 2]
    monkeypatch.setattr(http, "request", lambda *a, **k: R(b"<html>"))
    with pytest.raises(RuntimeError, match="non-JSON"):
        http.get_json("https://openapi.taifex.com.tw/v1/x", retries=1)


def test_source_fallback_labels(monkeypatch):
    from pipeline import build
    monkeypatch.setattr(build, "SOURCES", [{"name": "A", "ok": False, "url": "", "note": "HTTP 502"},
                                           {"name": "B", "ok": False, "url": "", "note": "Expecting value"}])
    build.carried("A", "沿用 2026-11-17 的資料")
    build.covered("B", "改用期交所 CSV 下載")
    a, b = build.SOURCES
    assert not a["ok"] and a["note"] == "HTTP 502；沿用 2026-11-17 的資料"
    assert b["ok"] and b["fb"] and "Expecting value" in b["note"]


def test_fred_keeps_negative_spreads_only_when_signed():
    text = "observation_date,T10Y2Y\n2023-06-01,-0.75\n2023-06-02,.\n2026-12-18,0.62\n"
    assert list(prices.parse_fred(text, signed=True)["close"]) == [-0.75, 0.62]
    assert list(prices.parse_fred(text)["close"]) == [0.62]   # a price or index level is never <= 0


def test_fred_remembered_falls_back_honestly(tmp_path):
    day = dt.date(2026, 12, 18)
    ok = lambda sid, signed: prices.parse_fred("d,v\n2026-12-16,1.5\n2026-12-17,-0.2\n", signed)  # noqa: E731

    def refused(sid, signed):
        raise RuntimeError("HTTP 403 for fredgraph.csv")

    df, fb = prices.fred_remembered("X", tmp_path, True, today=day, fetch=ok)
    assert fb is None and (tmp_path / "X.csv").exists() and df["close"].iloc[-1] == -0.2
    df, fb = prices.fred_remembered("X", tmp_path, True, today=day, fetch=refused)       # the kept copy
    assert fb[0] == "carried" and "12/17" in fb[1] and "403" in fb[2] and df["close"].iloc[-1] == -0.2
    tre = lambda: prices._signed(pd.Series([0.3], index=[pd.Timestamp("2026-12-18")]))  # noqa: E731
    df, fb = prices.fred_remembered("X", tmp_path, True, alt=tre, today=day, fetch=refused)
    assert fb[0] == "covered" and len(df) == 3 and df["close"].iloc[-1] == 0.3          # laid over the history
    with pytest.raises(RuntimeError):                                                  # too old to show
        prices.fred_remembered("X", tmp_path, True, today=dt.date(2027, 3, 1), fetch=refused)


def test_fred_fallback_labels(monkeypatch):
    monkeypatch.setattr(build, "SOURCES", [{"name": "A", "ok": True, "url": "", "note": ""},
                                           {"name": "B", "ok": True, "url": "", "note": ""}])
    build.fred_fallback("A", [("covered", "改用美國財政部原始資料", "HTTP 403")])
    build.fred_fallback("B", [("carried", "畫面沿用上次存下的資料（至 12/17）", "HTTP 403")] * 2)
    a, b = build.SOURCES
    assert a["ok"] and a["fb"] and "403" in a["note"]
    assert not b["ok"] and b["note"] == "HTTP 403；畫面沿用上次存下的資料（至 12/17）"


def test_last_dividend_rebuilds_cash_per_share():
    from pipeline import build
    idx = pd.bdate_range("2026-01-05", periods=200)
    raw = pd.Series(100.0, index=idx)
    ex1, ex2 = idx[60], idx[150]
    raw[idx >= ex1] -= 3.0   # NT$3 cash on ex1: factor 97/100
    raw[idx >= ex2] -= 2.0   # NT$2 cash on ex2: factor 95/97
    ev = {ex1.strftime("%Y-%m-%d"): 0.97, ex2.strftime("%Y-%m-%d"): 95 / 97}
    adj = raw.copy()
    for d, f in ev.items():  # the price store scales everything before an ex-date by its factor
        adj[adj.index < pd.Timestamp(d)] *= f
    df = pd.DataFrame({"close": adj})
    out = build.last_dividend(df, ev)
    assert out["date"] == ex2.strftime("%Y-%m-%d") and abs(out["cash"] - 2.0) < 1e-3 and out["n12"] == 2
    ev[idx[100].strftime("%Y-%m-%d")] = 0.5  # a split is not a dividend
    assert build.last_dividend(df, ev)["date"] == ex2.strftime("%Y-%m-%d")
    assert build.last_dividend(df, None) is None


# ---------------- US prices: several sources tried in order ----------------
def _bars(start, closes):
    c = pd.Series(closes, index=pd.bdate_range(start, periods=len(closes)), dtype=float)
    return pd.DataFrame({"open": c, "high": c, "low": c, "close": c, "volume": 1.0})


def test_us_daily_falls_through_and_breaker_switches_a_dead_source_off():
    calls = []

    def dead():
        calls.append("cboe")
        raise RuntimeError("HTTP 403")
    good = _bars("2024-01-01", [10.0] * 30)
    br = prices.Breaker(limit=3)
    f = {"cboe": dead, "stockanalysis": lambda: (good, []), "ft": lambda: (good, []),
         "yahoo": lambda: (_ for _ in ()).throw(AssertionError)}
    for _ in range(5):
        df, raw, src = prices.us_daily("AAPL", "stock", breaker=br, fetchers=f)
        assert src == "stockanalysis" and len(df) == 30 and raw == []
    assert calls == ["cboe"] * 3 and not br.ok("cboe")  # three refusals, then no more requests


def test_us_daily_indices_use_yahoo_then_fred_and_never_stockanalysis():
    br = prices.Breaker()
    fail = lambda: (_ for _ in ()).throw(RuntimeError("down"))  # noqa: E731
    fred = _bars("2024-01-01", [5000.0] * 10)
    f = {"cboe": fail, "yahoo": fail, "stockanalysis": lambda: (_ for _ in ()).throw(AssertionError), "fred": lambda: (fred, [])}
    df, _, src = prices.us_daily("_SPX", "index", breaker=br, fetchers=f)
    assert src == "fred" and len(df) == 10
    with pytest.raises(RuntimeError, match="all sources failed"):
        prices.us_daily("SOXX", "etf", breaker=prices.Breaker(),
                        fetchers={"cboe": fail, "stockanalysis": fail, "ft": fail, "yahoo": fail})


def test_splice_keeps_depth_rescales_a_split_and_fred_only_appends():
    old = _bars("2024-01-01", [100.0] * 40)
    old["high"] = 105.0
    new = _bars("2024-02-05", [50.0] * 20)   # same days overlap, but the new source applied a 2:1 split
    out = prices.splice(old, new)
    assert len(out) == len(old.index.union(new.index))
    assert out["close"].iloc[0] == pytest.approx(50.0) and out["close"].iloc[-1] == 50.0
    fred = _bars("2024-02-05", [99.0] * 20)
    kept = prices.splice(old, fred, append_only=True)
    assert (kept.loc[old.index, "high"] == 105.0).all()          # stored OHLC untouched
    assert kept.index[-1] == fred.index[-1] and kept["close"].iloc[-1] == 99.0


def test_stockanalysis_parsing_and_paths():
    j = {"data": [{"t": "2026-11-24", "o": 348.06, "h": 354.4, "l": 345.88, "c": 354.07, "a": 353.0, "v": 41202897},
                  {"t": "2026-11-23", "o": 347.87, "h": 352.6, "l": 345.44, "c": 349.08, "a": 348.0, "v": 58588703}]}
    df = prices.parse_stockanalysis(j)
    assert list(df.index.strftime("%Y-%m-%d")) == ["2026-11-23", "2026-11-24"] and df["close"].iloc[-1] == 354.07
    assert prices.stockanalysis_path("BRK-B", "stock") == "s/brk.b" and prices.stockanalysis_path("SOXX", "etf") == "e/soxx"
    assert prices.INDEX_ALT["_DJX"]["fred"] == "DJIA" and prices.INDEX_ALT["_VIX3M"]["yahoo"] == "^VIX3M"


def test_run_chain_tops_up_a_lagging_primary_and_labels_every_source():
    today = dt.date(2024, 3, 1)
    stale = _bars("2024-01-01", [1.0] * 40)                     # ends 2024-02-23: a week old
    fresh = _bars("2024-01-01", [2.0] * 45)                     # ends 2024-03-01
    steps = [("fred", lambda: (stale, []), "append"), ("bot", lambda: (fresh, []), "append")]
    df, _, used = prices.run_chain(steps, None, prices.Breaker(), today=today, stale_days=1)
    assert used == "fred+bot" and df.index[-1] == fresh.index[-1]
    assert (df.loc[stale.index, "close"] == 1.0).all()        # the primary's own bars are kept
    assert prices.source_label(used) == "FRED + 臺灣銀行"
    calls = []
    current = _bars("2024-01-01", [1.0] * 44)                  # ends 2024-02-29: within a day
    prices.run_chain([("fred", lambda: (current, []), "append"),
                      ("bot", lambda: calls.append(1) or (fresh, []), "append")],
                     None, prices.Breaker(), today=today, stale_days=1)
    assert calls == []                                          # a fresh primary asks nobody else


def test_bot_treasury_and_coinbase_parsers():
    head = "資料日期,幣別," + ",".join(["x"] * 20) + "\r\n"
    row = lambda d: f"{d},USD,本行買入,32.7,33.0,1,1,1,1,1,1,1,本行賣出,33.4,33.2,1,1,1,1,1,1,1\r\n"  # noqa: E731
    text = "﻿" + head + row("20261124") + row("20261125") + "".join(row(f"202611{d:02d}") for d in range(1, 6))
    df = prices.parse_bot_rates(text, today=dt.date(2026, 11, 25))
    assert df.index[-1] == pd.Timestamp("2026-11-24") and df["close"].iloc[-1] == pytest.approx(33.1)
    tr = prices.parse_treasury('Date,"1 Mo","10 Yr"\n11/24/2026,4.21,4.91\n11/23/2026,4.20,4.92\n')
    assert list(tr["close"]) == [4.92, 4.91] and tr.index[-1] == pd.Timestamp("2026-11-24")
    day = 86400
    t0 = int(pd.Timestamp("2026-11-24").timestamp())
    cb = prices.parse_coinbase([[t0 + day, 1, 3, 2, 2.5, 9], [t0, 1, 3, 2, 2.4, 9]], today=dt.date(2026, 11, 25))
    assert list(cb.index) == [pd.Timestamp("2026-11-24")] and cb["close"].iloc[0] == 2.4   # today's candle dropped


def test_avg_turnover_ranks_on_the_month_not_one_day():
    days = [f"2026-11-{d:02d}" for d in range(3, 23)]
    lots = {d: {"A": 10000, "B": 10} for d in days}            # A: 1e8 a day all month, B barely
    closes = {d: {"A": 10.0, "B": 10.0} for d in days}
    quotes = {"A": {"value": 1e8, "date": "2026-11-24"}, "B": {"value": 5e8, "date": "2026-11-24"},
              "C": {"value": 9e8, "date": "2026-11-24"}}        # C: one huge day, no history
    t = twse.avg_turnover(quotes, closes, lots)
    assert t["A"] > t["B"] and t["A"] > t["C"]                  # one heavy session does not win
    assert t["C"] == pytest.approx(9e8 / 20)
    same_day = {"A": {"value": 1e7, "date": days[-1]}}         # the snapshot's own day is not counted twice
    assert twse.avg_turnover(same_day, closes, lots)["A"] == pytest.approx((1e7 + 19 * 1e8) / 20)


def test_drop_unfinished_keeps_only_closed_sessions():
    df = _bars("2026-11-23", [1.0, 2.0, 3.0])                  # 11-23, 11-24, 11-25
    open_now = dt.datetime(2026, 11, 25, 10, 4)                 # New York, mid-session
    assert prices.drop_unfinished(df, now=open_now).index[-1] == pd.Timestamp("2026-11-24")
    after = dt.datetime(2026, 11, 25, 16, 30)
    assert prices.drop_unfinished(df, now=after).index[-1] == pd.Timestamp("2026-11-25")
    next_morning = dt.datetime(2026, 11, 26, 9, 0)              # yesterday's bar is final
    assert len(prices.drop_unfinished(df, now=next_morning)) == 3


def test_ft_symbol_matching_and_chart_parsing():
    found = [{"symbol": "BRK A:NYQ", "xid": "65806"}, {"symbol": "BRK B:NYQ", "xid": "65816"},
             {"symbol": "SOXX:MEX:MXN", "xid": "1"}, {"symbol": "SOXX:NMQ:USD", "xid": "164751"}]
    assert prices.ft_match("BRK-B", found) == "65816" and prices.ft_match("SOXX", found) == "164751"
    assert prices.ft_match("SMH", found) is None
    j = {"Dates": ["2026-11-23T00:00:00", "2026-11-24T00:00:00"],
         "Elements": [{"ComponentSeries": [{"Type": "Open", "Values": [347.87, 348.06]}, {"Type": "High", "Values": [352.6, 354.4]},
                                           {"Type": "Low", "Values": [345.44, 345.88]}, {"Type": "Close", "Values": [349.08, 354.07]}]},
                      {"ComponentSeries": [{"Type": "Volume", "Values": [58588703.0, 41270446.0]}]}]}
    df = prices.parse_ft(j)
    assert df["close"].iloc[-1] == 354.07 and df["volume"].iloc[0] == 58588703.0


def test_not_listed_skips_a_source_without_switching_it_off():
    br, good = prices.Breaker(limit=1), _bars("2024-01-01", [1.0] * 10)

    def missing():
        raise prices.NotListed("not on FT")
    for _ in range(3):
        _, _, used = prices.run_chain([("ft", missing, "splice"), ("yahoo", lambda: (good, []), "splice")], None, br,
                                      today=dt.date(2024, 1, 12))
        assert used == "yahoo"
    assert br.ok("ft")                                          # still on for the tickers FT does carry


def test_eia_coingecko_and_twse_openapi_parsers():
    html = ("<td class='B6'>&nbsp;&nbsp;2026 Nov-17 to Nov-21</td> <td class='B3'>80.1</td> <td class='B3'>80.2</td>"
            " <td class='B3'></td> <td class='B3'>80.4</td> <td class='B3'>80.5</td>")
    e = prices.parse_eia_weekly(html)
    assert list(e.index.strftime("%m-%d")) == ["11-17", "11-18", "11-20", "11-21"] and e["close"].iloc[-1] == 80.5
    ms = lambda d: int(pd.Timestamp(d).timestamp() * 1000)  # noqa: E731
    cg = prices.parse_coingecko({"prices": [[ms("2026-11-24"), 100.0], [ms("2026-11-25"), 110.0],
                                            [ms("2026-11-25 13:05"), 120.0]]}, today=dt.date(2026, 11, 25))
    assert list(cg.index.strftime("%m-%d")) == ["11-23", "11-24"] and cg["close"].iloc[-1] == 110.0  # live point dropped
    tw = prices.parse_twse_open_index([{"Date": "1151124", "OpeningIndex": "39,000.1", "HighestIndex": "40,200.5",
                                        "LowestIndex": "38,900.0", "ClosingIndex": "40,122.35"}])
    assert tw.index[0] == pd.Timestamp("2026-11-24") and tw["close"].iloc[0] == 40122.35


def test_mentions_skip_the_amazon_river():
    m = media.build_matchers({"AMZN": ["亞馬遜", "Amazon"]})
    assert media.find_mentions("亞馬遜河的駁船運量下滑", m) == []
    assert media.find_mentions("Barges on the Amazon River", m) == []
    assert media.find_mentions("亞馬遜財報優於預期", m) == ["AMZN"]
    assert media.find_mentions("Amazon earnings beat", m) == ["AMZN"]


def test_risk_part_shares_add_to_100():
    parts = market.risk_parts({"regime": "bear", "drawdown": -0.2, "breadth": 11, "foreign20_ratio": -0.05,
                               "maint": 1.58, "vix": 24, "oas": 3.8, "soxx_r20": -0.2, "ndq_r20": -0.05,
                               "fx_r20": 0.01, "liq_chg13": -0.01})
    assert sum(p["share"] for p in parts) == 100 and sum(p["weight"] for p in parts) == 90
    assert abs(market.risk_total(parts) - sum(p["share"] * p["risk"] for p in parts) / 100) < 0.6


def test_weekly_portfolio_risk_sees_a_lagged_comovement():
    from pipeline import research
    idx = pd.bdate_range("2025-01-01", periods=300)
    rng = np.random.default_rng(3)
    f = pd.Series(rng.normal(0, 0.012, len(idx)), index=idx)
    tw, us = f, f.shift(1).fillna(0.0)  # the same shock, one session later in New York
    rets = pd.DataFrame({"tw": tw, "us": us})
    w = np.array([0.6, 0.4])
    daily = research.portfolio_risk(rets, w, tw)
    weekly = research.portfolio_risk_weekly(rets, w)
    assert daily["avg_corr"] < 0.2 < 0.6 < weekly["avg_corr"]
    assert weekly["vol"] > daily["vol"]


def test_check_ai_flags_us_names_under_taiwan_labels():
    from pipeline import check_ai
    recs = {"MCD": {"name": "麥當勞", "market": "US"}, "6658.TWO": {"name": "意藍", "market": "TW"}}
    assert check_ai.mixed_markets("新進包括上櫃的意藍與麥當勞。", recs)
    assert not check_ai.mixed_markets("新進包括上櫃的意藍，以及美股的麥當勞。", recs)


def test_taiex_months_refetch_the_previous_month_at_a_month_turn():
    full = {"2026-09": 21, "2026-10": 22, "2026-11": 19, "2026-12": 1}
    # 2026-12-01 run, history ending 2026-11-27: November must be asked again for 11-30.
    assert build.taiex_months(dt.date(2026, 12, 1), {**full, "2026-12": 0}, dt.date(2026, 11, 27), 3) == ["2026-11", "2026-12"]
    # A gap already stored (11-30 missing, last bar 12-01): early December still re-asks November.
    assert build.taiex_months(dt.date(2026, 12, 2), full, dt.date(2026, 12, 1), 3) == ["2026-11", "2026-12"]
    # Mid-month with a complete previous month: only the current month.
    assert build.taiex_months(dt.date(2026, 12, 15), {**full, "2026-12": 10}, dt.date(2026, 12, 14), 3) == ["2026-12"]
    # A thin month is always filled.
    assert "2026-10" in build.taiex_months(dt.date(2026, 12, 15), {**full, "2026-10": 9}, dt.date(2026, 12, 14), 3)


def test_otc_days_needed_fills_one_stocks_recent_gap():
    window = [f"2026-11-{d:02d}" for d in (20, 23, 24, 25, 26, 27, 30)]
    held = {c: set(window) for c in "ABCDEFGHIJ"}
    held["A"] = set(window) - {"2026-11-25", "2026-11-26"}       # one stock missing two days
    cover = {d: sum(d in h for h in held.values()) for d in window}
    assert build.otc_days_needed(window, held, cover) == ["2026-11-25", "2026-11-26"]
    assert build.otc_days_needed(window, held, cover, recent=2) == []   # older than the recent window: left alone
    full = {c: set(window) for c in "ABCDEFGHIJ"}
    assert build.otc_days_needed(window, full, {d: 10 for d in window}) == []
