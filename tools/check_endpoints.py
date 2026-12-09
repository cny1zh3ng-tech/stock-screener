#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
check_endpoints.py —— 东财接口契约检查（每周运行一次，或筛选结果异常时运行）

逐项检查应用依赖的 5 个接口是否可用、必填字段是否存在：
  D1 行情列表（clist）        D2 行情快路径（ulist）        D3 季度业绩（RPT_LICO_FN_CPD）
  D4 个股分红（RPT_SHAREBONUS_DET）                         D5 个股 PE 历史（RPT_VALUEANALYSIS_DET）
附加（只提示、不计入失败）：D6 申万行业成分（需 Referer）、D8 新浪交易日历、静态数据包是否过期。

用法：python tools/check_endpoints.py
退出码：0 全部通过；1 有失败项（输出中会写明哪个接口的哪个字段缺失）。
"""
from __future__ import annotations

import datetime as dt
import json
import sys
import time
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "public" / "data"

QUOTE_HOST = "https://push2.eastmoney.com"
DATA_HOST = "https://datacenter-web.eastmoney.com"
SW_HOST = "https://www.swsresearch.com"

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
except Exception:
    pass

session = requests.Session()
session.headers.update({"User-Agent": UA, "Accept": "application/json", "Referer": "https://data.eastmoney.com/"})


def get(url: str, params: dict | None = None, headers: dict | None = None, verify: bool = True) -> dict:
    """连接类错误（代理抖动、超时、断开）按 1s / 3s 重试两次，避免把网络抖动误判为接口失效。"""
    last: Exception | None = None
    for attempt in range(3):
        try:
            res = session.get(url, params=params, headers=headers, timeout=20, verify=verify)
            res.raise_for_status()
            return res.json()
        except (requests.exceptions.ConnectionError, requests.exceptions.Timeout) as exc:
            last = exc
            if attempt < 2:
                time.sleep(1.0 if attempt == 0 else 3.0)
    raise RuntimeError(f"连接失败（已重试 2 次）: {str(last)[:100]}… 提示：连接被对端直接断开通常是短时间请求过多触发的限流，等待 10–30 分钟后再试")


def datacenter(report: str, columns: str, filter_: str, page: int, size: int, sort: str, types: str = "1") -> dict:
    return get(f"{DATA_HOST}/api/data/v1/get", {
        "reportName": report, "columns": columns, "filter": filter_, "pageSize": size, "pageNumber": page,
        "sortColumns": sort, "sortTypes": types, "source": "WEB", "client": "WEB",
    })


def missing_fields(rows: list[dict], fields: list[str], require_value: bool = False) -> list[str]:
    """返回在任意行中缺失（或为空，require_value=True 时）的字段名。"""
    bad: list[str] = []
    for f in fields:
        for r in rows:
            if f not in r or (require_value and r.get(f) in (None, "", "-")):
                bad.append(f)
                break
    return bad


def quarter_ends(n: int = 4) -> list[str]:
    """最近 n 个已过去的季末日期（由近及远）。"""
    today = dt.date.today()
    out = []
    y = today.year
    q_ends = [(3, 31), (6, 30), (9, 30), (12, 31)]
    while len(out) < n:
        for m, d in reversed(q_ends):
            cand = dt.date(y, m, d)
            if cand < today - dt.timedelta(days=20):  # 季末后至少 20 天才可能有数据
                out.append(cand.isoformat())
                if len(out) >= n:
                    break
        y -= 1
    return out


class Checker:
    def __init__(self) -> None:
        self.results: list[tuple[str, bool, str]] = []

    def run(self, name: str, fn) -> None:
        try:
            detail = fn()
            self.results.append((name, True, detail))
        except Exception as exc:
            self.results.append((name, False, f"{type(exc).__name__}: {str(exc)[:160]}"))


def check_d1() -> str:
    params = {"pn": 1, "pz": 200, "po": 1, "np": 1, "fltt": 2, "invt": 2, "fid": "f12",
              "fs": "m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048",
              "fields": "f2,f3,f8,f10,f12,f13,f14,f18,f20,f24,f26,f100,f102,f103,f115"}
    data = get(f"{QUOTE_HOST}/api/qt/clist/get", params).get("data") or {}
    rows = data.get("diff") or []
    if not isinstance(rows, list) or not rows:
        raise RuntimeError("响应缺少 data.diff 或为空")
    bad = missing_fields(rows, ["f2", "f3", "f8", "f10", "f12", "f13", "f14", "f18", "f20", "f24", "f26", "f100", "f115"])
    if bad:
        raise RuntimeError(f"缺失字段 {bad}")
    if not all(len(str(r.get("f12"))) == 6 for r in rows[:20]):
        raise RuntimeError("f12 不是 6 位代码")
    cap = len(rows)  # 请求 200 条，实际返回条数即分页上限
    return f"total={data.get('total')}，本页 {cap} 条（请求 pz=200，分页上限={cap}）"


def check_d2() -> str:
    params = {"fltt": 2, "invt": 2, "fields": "f2,f3,f12,f18,f20,f115", "secids": "1.600519,0.000001,0.300750"}
    data = get(f"{QUOTE_HOST}/api/qt/ulist.np/get", params).get("data") or {}
    rows = data.get("diff") or []
    if not isinstance(rows, list) or len(rows) < 3:
        raise RuntimeError(f"请求 3 个代码只返回 {len(rows) if isinstance(rows, list) else '非数组'} 条")
    bad = missing_fields(rows, ["f2", "f3", "f12", "f18", "f20", "f115"], require_value=False)
    if bad:
        raise RuntimeError(f"缺失字段 {bad}")
    return "、".join(f"{r.get('f12')}={r.get('f2')}" for r in rows)


def check_d3() -> str:
    cols = "SECURITY_CODE,REPORTDATE,TOTAL_OPERATE_INCOME,PARENT_NETPROFIT,WEIGHTAVG_ROE,BPS,BASIC_EPS,NOTICE_DATE,DATEMMDD"
    last_err = ""
    for rd in quarter_ends(3):
        res = datacenter("RPT_LICO_FN_CPD", cols, f"(REPORTDATE='{rd}')", 1, 500, "SECURITY_CODE").get("result") or {}
        rows = res.get("data") or []
        if not rows:
            last_err = f"报告期 {rd} 无数据"
            continue
        bad = missing_fields(rows, cols.split(","))
        if bad:
            raise RuntimeError(f"报告期 {rd} 缺失字段 {bad}")
        n_codes = sum(1 for r in rows if str(r.get("SECURITY_CODE", "")).isdigit() and len(str(r.get("SECURITY_CODE"))) == 6)
        if n_codes < len(rows) * 0.9:
            raise RuntimeError(f"报告期 {rd} 代码字段异常")
        return f"报告期 {rd}：count={res.get('count')}，pages={res.get('pages')}，本页 {len(rows)} 条（分页上限 500）"
    raise RuntimeError(last_err or "最近 3 个报告期均无数据")


def check_d4() -> str:
    cols = "REPORT_DATE,ASSIGN_PROGRESS,PRETAX_BONUS_RMB,EX_DIVIDEND_DATE,TOTAL_SHARES,IMPL_PLAN_PROFILE"
    res = datacenter("RPT_SHAREBONUS_DET", cols, '(SECURITY_CODE="600519")', 1, 50, "REPORT_DATE", "-1").get("result") or {}
    rows = res.get("data") or []
    if not rows:
        raise RuntimeError("600519 无分红记录")
    bad = missing_fields(rows, cols.split(","))
    if bad:
        raise RuntimeError(f"缺失字段 {bad}")
    done = [r for r in rows if r.get("ASSIGN_PROGRESS") == "实施分配" and r.get("EX_DIVIDEND_DATE")]
    if not done:
        raise RuntimeError("没有状态为“实施分配”且含除权日的记录（状态值可能已变化，请核对 build_static_pack.py 的 DIVIDEND_DONE）")
    latest = done[0]
    return (f"{len(rows)} 条，已实施 {len(done)} 条；最新 {latest['EX_DIVIDEND_DATE'][:10]} 每10股派 {latest['PRETAX_BONUS_RMB']} 元，"
            f"总股本 {latest['TOTAL_SHARES']}；状态值集合 {sorted({r.get('ASSIGN_PROGRESS') for r in rows})}")


def check_d5() -> str:
    cols = "TRADE_DATE,PE_TTM,PB_MRQ"
    res = datacenter("RPT_VALUEANALYSIS_DET", cols, '(SECURITY_CODE="600519")', 1, 1300, "TRADE_DATE", "-1").get("result") or {}
    rows = res.get("data") or []
    if not rows:
        raise RuntimeError("600519 无 PE 历史数据")
    bad = missing_fields(rows, cols.split(","))
    if bad:
        raise RuntimeError(f"缺失字段 {bad}")
    if len(rows) < 1000:
        raise RuntimeError(f"只返回 {len(rows)} 条（请求 1300），分页上限可能已变化，5 年分位将不完整")
    return f"{len(rows)} 条（请求 1300），{rows[-1]['TRADE_DATE'][:10]} ~ {rows[0]['TRADE_DATE'][:10]}，最新 PE_TTM={rows[0].get('PE_TTM')}"


def check_d6() -> str:
    import urllib3
    headers = {"Referer": "https://www.swsresearch.com/institute_sw/allIndex/releasedIndex"}
    try:
        data = get(f"{SW_HOST}/institute-sw/api/index_publish/current/", {"page": 1, "page_size": 50, "indextype": "一级行业"}, headers).get("data") or {}
    except requests.exceptions.SSLError:
        urllib3.disable_warnings()
        data = get(f"{SW_HOST}/institute-sw/api/index_publish/current/", {"page": 1, "page_size": 50, "indextype": "一级行业"}, headers, verify=False).get("data") or {}
    results = data.get("results") or []
    if len(results) != 31:
        raise RuntimeError(f"一级行业数量为 {len(results)}，预期 31")
    code = str(results[0]["swindexcode"]).split(".")[0]
    comp = get(f"{SW_HOST}/institute-sw/api/index_publish/details/component_stocks/", {"swindexcode": code, "page": 1, "page_size": 10000}, headers, verify=False).get("data") or {}
    n = len(comp.get("results") or [])
    if n == 0:
        raise RuntimeError(f"行业 {code} 成分股为空（接口返回结构可能已变化）")
    return f"一级行业 31 个，示例 {code} 成分 {n} 只"


def check_d8() -> str:
    try:
        import akshare as ak
    except ImportError:
        raise RuntimeError("未安装 akshare（python -m pip install akshare）")
    cal = ak.calendar_trade_date_hist_sina()
    dates = sorted(str(d)[:10] for d in cal["trade_date"])
    today = dt.date.today().isoformat()
    if not dates or dates[-1] < today:
        raise RuntimeError("日历未覆盖到今天")
    return f"{len(dates)} 个交易日，至 {dates[-1]}"


def check_static_pack() -> str:
    m_path = OUT_DIR / "manifest.json"
    if not m_path.exists():
        raise RuntimeError("public/data/manifest.json 不存在，请运行 build_static_pack.py")
    m = json.loads(m_path.read_text(encoding="utf-8"))
    parts = []
    for key, label in (("sw_version", "申万"), ("calendar_version", "日历"), ("dividends_version", "分红")):
        parts.append(f"{label}={m.get(key) or '缺失'}")
    gen = m.get("dividends_generated_at")
    if gen:
        days = (dt.date.today() - dt.date.fromisoformat(str(gen)[:10])).days
        parts.append(f"分红数据 {days} 天前生成" + ("（超过 14 天，应用会提示过期）" if days > 14 else ""))
    return "，".join(parts)


def main() -> int:
    c = Checker()
    c.run("D1 行情列表 clist", check_d1)
    c.run("D2 行情快路径 ulist", check_d2)
    c.run("D3 季度业绩 RPT_LICO_FN_CPD", check_d3)
    c.run("D4 个股分红 RPT_SHAREBONUS_DET", check_d4)
    c.run("D5 个股 PE 历史 RPT_VALUEANALYSIS_DET", check_d5)
    c.run("D6 申万行业成分（附加）", check_d6)
    c.run("D8 交易日历（附加）", check_d8)
    c.run("静态数据包状态（附加）", check_static_pack)

    print(f"接口检查 {dt.datetime.now():%Y-%m-%d %H:%M:%S}")
    print("-" * 72)
    failed = 0
    for name, ok, detail in c.results:
        mark = "通过" if ok else "失败"
        if not ok and "附加" not in name:
            failed += 1
        print(f"[{mark}] {name}\n       {detail}")
    print("-" * 72)
    print("结果：" + ("5 个核心接口全部通过" if failed == 0 else f"{failed} 个核心接口失败，请按上面的原因排查适配层") )
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
