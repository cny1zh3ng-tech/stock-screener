#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build_static_pack.py —— 生成 stock-screener/public/data/ 下的静态数据包（随应用一起托管）

输出文件（结构与 src/data/sources/staticPack.ts 的读取逻辑一致）：
  stock_list.json     全市场股票代码（脚本内部使用）
  sw_industry.json    股票代码 → 申万一/二级行业（申万不覆盖的股票不写入，如北交所）
  trade_calendar.json 交易日历
  dividends.json      全市场近 N 年已实施（已公布除权除息日）的现金分红
  manifest.json       版本清单（应用只读它来判断哪些文件需要重新下载）

用法（Windows Git Bash，正斜杠路径）：
  python tools/build_static_pack.py                 # 全部：list sw calendar dividends manifest
  python tools/build_static_pack.py list sw calendar manifest      # 只生成前三类 + 清单（约 2 分钟）
  python tools/build_static_pack.py dividends       # 只生成分红（可反复运行，会覆盖旧文件）
  python tools/build_static_pack.py dividends --dividends-mode per-stock   # 逐股模式（约 5,900 次请求，可断点续跑）
  python tools/build_static_pack.py manifest        # 只按已有文件重建 manifest.json

每月运行一次：python tools/build_static_pack.py
建议月度运行加 --force-dividends 保证分红文件按当月日期重新生成（版本号变化应用才会重新下载）。

请求频率：串行请求、固定间隔（默认 0.2 秒），连接被断开时自动放慢（最长 2 秒）并退避重试，不并发。
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import random
import sys
import time
from pathlib import Path
from typing import Any, Callable

import requests
import urllib3

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "public" / "data"
PARTIAL_FILE = OUT_DIR / "dividends.partial.json"  # 逐股模式的断点文件，完成后自动删除

QUOTE_HOST = "https://push2.eastmoney.com"
DATA_HOST = "https://datacenter-web.eastmoney.com"
SW_HOST = "https://www.swsresearch.com"

MARKET_FS = "m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048"
MARKET_FIELDS = "f2,f3,f8,f10,f12,f13,f14,f18,f20,f24,f26,f100,f102,f103,f115"
MARKET_PAGE_SIZE = 100  # 东财 clist 接口每页上限（实测 pz 再大也只返回 100）

DIVIDEND_COLUMNS = (
    "SECURITY_CODE,REPORT_DATE,ASSIGN_PROGRESS,PRETAX_BONUS_RMB,"
    "EX_DIVIDEND_DATE,TOTAL_SHARES,IMPL_PLAN_PROFILE"
)
DIVIDEND_DONE = "实施分配"  # 东财“已实施”的状态值（实测，不是“实施方案”）

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)

try:  # Windows 控制台可能是 GBK，统一为 UTF-8，避免打印中文报错
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
except Exception:  # pragma: no cover
    pass


# --------------------------------------------------------------------------- 通用工具
def log(msg: str) -> None:
    print(f"[{dt.datetime.now():%H:%M:%S}] {msg}", flush=True)


def today_str() -> str:
    return dt.date.today().isoformat()


def now_str() -> str:
    return dt.datetime.now().strftime("%Y-%m-%dT%H:%M:%S")


def write_json(path: Path, obj: Any, compact: bool = False) -> int:
    """先写临时文件再替换，避免中途中断留下半个文件。返回字节数。"""
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    text = json.dumps(obj, ensure_ascii=False, separators=(",", ":") if compact else None)
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)
    return len(text.encode("utf-8"))


def read_json(path: Path) -> Any | None:
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def ymd(value: Any) -> str | None:
    """'2026-06-26 00:00:00' / '2026-06-26' → '2026-06-26'"""
    if value is None:
        return None
    s = str(value)
    if len(s) >= 10 and s[4] == "-" and s[7] == "-":
        return s[:10]
    return None


def num(value: Any) -> float | int | None:
    if value is None or value in ("-", "--", ""):
        return None
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    if f != f:  # NaN
        return None
    return int(f) if f.is_integer() else f


class Http:
    """串行 GET JSON：固定间隔 + 退避重试 + 连接被断开时自动放慢。"""

    def __init__(self, interval: float = 0.2):
        self.interval = max(0.05, interval)
        self.base_interval = self.interval
        self.session = requests.Session()
        self.session.headers.update({"User-Agent": UA, "Accept": "application/json"})
        self._last = 0.0
        self.requests = 0
        self.retries = 0

    def _throttle(self) -> None:
        wait = self._last + self.interval - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        self._last = time.monotonic()

    def get_json(
        self,
        url: str,
        params: dict | None = None,
        *,
        headers: dict | None = None,
        label: str = "",
        retries: int = 3,
        backoff: tuple[float, ...] = (1.0, 3.0, 9.0),
        timeout: float = 20.0,
        verify: bool = True,
    ) -> dict:
        last_exc: Exception | None = None
        for attempt in range(retries + 1):
            self._throttle()
            self.requests += 1
            try:
                res = self.session.get(url, params=params, headers=headers, timeout=timeout, verify=verify)
                if res.status_code != 200:
                    raise RuntimeError(f"HTTP {res.status_code}")
                return res.json()
            except (requests.exceptions.ConnectionError, requests.exceptions.Timeout, RuntimeError) as exc:
                last_exc = exc
                self.retries += 1
                # 连接被断开 / 超时：放慢节奏后退避重试
                self.interval = min(self.interval * 1.5, 2.0)
                pause = backoff[min(attempt, len(backoff) - 1)]
                log(f"  请求失败 {label or url[:60]}: {type(exc).__name__}: {str(exc)[:80]} → {pause:.0f}s 后重试（间隔调整为 {self.interval:.2f}s）")
                time.sleep(pause)
        raise RuntimeError(f"请求最终失败 {label or url}: {last_exc}")

    def relax(self) -> None:
        """连续成功一段时间后逐步恢复默认间隔。"""
        if self.interval > self.base_interval:
            self.interval = max(self.base_interval, self.interval * 0.9)


# --------------------------------------------------------------------------- 1. 股票列表
def build_stock_list(http: Http) -> dict:
    log("生成 stock_list.json（东财行情列表，每页 100 条）…")
    items: list[dict] = []
    seen: set[str] = set()
    total: int | None = None
    page = 1
    while True:
        params = {
            "pn": page, "pz": MARKET_PAGE_SIZE, "po": 1, "np": 1, "fltt": 2, "invt": 2,
            "fid": "f12", "fs": MARKET_FS, "fields": MARKET_FIELDS,
        }
        data = http.get_json(f"{QUOTE_HOST}/api/qt/clist/get", params, label=f"clist p{page}").get("data") or {}
        diff = data.get("diff") or []
        if total is None:
            total = int(data.get("total") or 0)
        added = 0
        for d in diff:
            code = str(d.get("f12") or "")
            if not (len(code) == 6 and code.isdigit()) or code in seen:
                continue
            seen.add(code)
            items.append({"code": code, "market": 1 if d.get("f13") == 1 else 0, "name": str(d.get("f14") or "")})
            added += 1
        if page % 10 == 0:
            log(f"  第 {page} 页，已获取 {len(items)} / {total}")
        if added == 0 or (total and len(items) >= total) or page >= 200:
            break
        page += 1
    items.sort(key=lambda x: x["code"])
    obj = {
        "version": today_str(),
        "generated_at": now_str(),
        "total": total,
        "count": len(items),
        "by_market": {"sh": sum(1 for i in items if i["market"] == 1), "sz_bj": sum(1 for i in items if i["market"] == 0)},
        "items": items,
    }
    size = write_json(OUT_DIR / "stock_list.json", obj, compact=True)
    log(f"  完成：{len(items)} 只（接口 total={total}），{size / 1024:.0f} KB")
    return obj


# --------------------------------------------------------------------------- 2. 申万行业
def sw_verify(http: Http) -> bool:
    """申万站点证书链不完整；先尝试校验证书，失败则仅对该站点关闭校验。"""
    try:
        http.session.get(f"{SW_HOST}/institute-sw/api/index_publish/current/",
                         params={"page": 1, "page_size": 1, "indextype": "一级行业"},
                         headers=_sw_headers(), timeout=20, verify=True)
        return True
    except requests.exceptions.SSLError:
        urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)
        log("  提示：swsresearch.com 证书链不完整，仅对该站点关闭证书校验（与 AkShare 做法一致）")
        return False


def _sw_headers() -> dict:
    # 申万接口要求带 Referer，浏览器无法直连，所以由脚本生成
    return {"Referer": "https://www.swsresearch.com/institute_sw/allIndex/releasedIndex", "Accept": "application/json"}


def sw_index_list(http: Http, index_type: str, verify: bool) -> list[dict]:
    url = f"{SW_HOST}/institute-sw/api/index_publish/current/"
    first = http.get_json(url, {"page": 1, "page_size": 50, "indextype": index_type}, headers=_sw_headers(), verify=verify, label=f"申万{index_type}")
    count = int((first.get("data") or {}).get("count") or 0)
    results = list((first.get("data") or {}).get("results") or [])
    pages = max(1, -(-count // 50))
    for page in range(2, pages + 1):
        data = http.get_json(url, {"page": page, "page_size": 50, "indextype": index_type}, headers=_sw_headers(), verify=verify, label=f"申万{index_type} p{page}").get("data") or {}
        results.extend(data.get("results") or [])
    return results


def sw_components(http: Http, code: str, verify: bool) -> list[dict]:
    url = f"{SW_HOST}/institute-sw/api/index_publish/details/component_stocks/"
    data = http.get_json(url, {"swindexcode": code, "page": 1, "page_size": 10000}, headers=_sw_headers(), verify=verify, label=f"申万成分 {code}").get("data") or {}
    return list(data.get("results") or [])


def build_sw_industry(http: Http) -> dict:
    log("生成 sw_industry.json（申万宏源研究官网，31 个一级 + 124 个二级行业成分）…")
    verify = sw_verify(http)
    mapping: dict[str, dict] = {}

    def apply(index_type: str, field: str) -> tuple[int, int]:
        indexes = sw_index_list(http, index_type, verify)
        ok = 0
        for idx in indexes:
            code = str(idx.get("swindexcode") or "").split(".")[0]  # 接口要求不带 .SI 后缀
            name = str(idx.get("swindexname") or "").strip()
            if not code or not name:
                continue
            try:
                rows = sw_components(http, code, verify)
            except RuntimeError as exc:
                log(f"  行业 {name}({code}) 成分获取失败，跳过：{exc}")
                continue
            ok += 1
            for r in rows:
                sc = str(r.get("stockcode") or "").zfill(6)
                if len(sc) == 6 and sc.isdigit():
                    mapping.setdefault(sc, {"sw_l1": None, "sw_l2": None})[field] = name
            log(f"  {index_type} {name}：{len(rows)} 只")
        return len(indexes), ok

    l1_total, l1_ok = apply("一级行业", "sw_l1")
    l2_total, l2_ok = apply("二级行业", "sw_l2")
    items ={k: mapping[k] for k in sorted(mapping)}
    l1_names = sorted({v["sw_l1"] for v in items.values() if v["sw_l1"]})
    obj = {
        "version": today_str(),
        "generated_at": now_str(),
        "source": "申万宏源研究 www.swsresearch.com",
        "l1_count": len(l1_names),
        "l1_list": l1_names,
        "l2_index_count": l2_ok,
        "covered": len(items),
        "covered_l1": sum(1 for v in items.values() if v["sw_l1"]),
        "covered_l2": sum(1 for v in items.values() if v["sw_l2"]),
        "items": items,
    }
    size = write_json(OUT_DIR / "sw_industry.json", obj, compact=True)
    log(f"  完成：一级行业 {l1_ok}/{l1_total} 个、二级行业 {l2_ok}/{l2_total} 个；覆盖 {len(items)} 只股票（含一级 {obj['covered_l1']}，含二级 {obj['covered_l2']}），{size / 1024:.0f} KB")
    return obj


# --------------------------------------------------------------------------- 3. 交易日历
def build_trade_calendar(years_back: int = 4) -> dict:
    log("生成 trade_calendar.json（AkShare：新浪交易日历）…")
    import akshare as ak  # 延迟导入：只有生成日历时才需要

    cal = ak.calendar_trade_date_hist_sina()
    dates = sorted(str(d)[:10] for d in cal["trade_date"])
    start = (dt.date.today() - dt.timedelta(days=365 * years_back)).isoformat()
    dates = [d for d in dates if d >= start]
    if not dates or dates[-1] < today_str():
        raise RuntimeError("交易日历数据异常：为空或未覆盖到今天以后")
    obj = {
        "version": dates[-1],  # 以日历最后一天为版本：只在日历延长时变化，应用不会重复下载
        "generated_at": now_str(),
        "start": dates[0],
        "end": dates[-1],
        "count": len(dates),
        "dates": dates,
    }
    size = write_json(OUT_DIR / "trade_calendar.json", obj, compact=True)
    log(f"  完成：{len(dates)} 个交易日（{dates[0]} ~ {dates[-1]}），{size / 1024:.0f} KB")
    return obj


# --------------------------------------------------------------------------- 4. 分红
def _dividend_rows(http: Http, params: dict, label: str) -> tuple[list[dict], int]:
    """返回 (rows, pages)。"""
    base = {"reportName": "RPT_SHAREBONUS_DET", "columns": DIVIDEND_COLUMNS, "source": "WEB", "client": "WEB"}
    res = http.get_json(f"{DATA_HOST}/api/data/v1/get", {**base, **params}, label=label).get("result") or {}
    rows = res.get("data") or []
    return (rows if isinstance(rows, list) else []), int(res.get("pages") or 1)


def _to_item(row: dict) -> dict | None:
    """东财行 → staticPack.ts 的 StaticDividendItem；不符合“已实施现金分红”的返回 None。"""
    ex_date = ymd(row.get("EX_DIVIDEND_DATE"))
    bonus = num(row.get("PRETAX_BONUS_RMB"))
    if row.get("ASSIGN_PROGRESS") != DIVIDEND_DONE or not ex_date or bonus is None or bonus <= 0:
        return None
    shares = num(row.get("TOTAL_SHARES"))
    plan = str(row.get("IMPL_PLAN_PROFILE") or "").strip() or None
    return {
        "report_date": ymd(row.get("REPORT_DATE")) or "",
        "ex_date": ex_date,
        "pretax_bonus": bonus,  # 每 10 股税前派息（元）
        "total_shares": int(shares) if shares else None,
        "plan": plan,
    }


def _finalize(items: dict[str, list[dict]], cutoff: str, mode: str, years: int, extra: dict) -> None:
    for code in items:
        items[code].sort(key=lambda x: (x["ex_date"], x["report_date"]))
    obj = {
        "version": today_str(),
        "generated_at": today_str(),  # 只到日期：应用按 generated_at + 'T00:00:00' 计算过期天数
        "mode": mode,
        "years": years,
        "ex_date_from": cutoff,
        "note": "仅含状态为“实施分配”且已公布除权除息日的现金分红；除权日在未来的记录一并保留，应用按当天日期过滤",
        "stock_count": len(items),
        "record_count": sum(len(v) for v in items.values()),
        **extra,
        "items": items,
    }
    size = write_json(OUT_DIR / "dividends.json", obj, compact=True)
    log(f"  完成：{obj['stock_count']} 只股票、{obj['record_count']} 条分红记录，{size / 1024 / 1024:.2f} MB")


def build_dividends_bulk(http: Http, cutoff: str, years: int) -> None:
    """全市场一次拉取：按除权除息日区间过滤，每页 500 条，近 3 年约 30 页（约 30 次请求）。"""
    log(f"生成 dividends.json（全市场模式：按除权日 ≥ {cutoff} 分页拉取）…")
    items: dict[str, list[dict]] = {}
    seen: set[tuple] = set()
    page, pages, rows_total = 1, 1, 0
    skipped = 0
    while page <= pages:
        rows, pages = _dividend_rows(http, {
            "filter": f"(EX_DIVIDEND_DATE>='{cutoff}')", "pageSize": 500, "pageNumber": page,
            "sortColumns": "EX_DIVIDEND_DATE,SECURITY_CODE", "sortTypes": "-1,-1",
        }, f"分红全市场 p{page}/{pages}")
        for row in rows:
            code = str(row.get("SECURITY_CODE") or "")
            key = (code, ymd(row.get("REPORT_DATE")), ymd(row.get("EX_DIVIDEND_DATE")), row.get("PRETAX_BONUS_RMB"))
            if key in seen:
                continue
            seen.add(key)
            item = _to_item(row)
            if item is None:
                skipped += 1
                continue
            items.setdefault(code, []).append(item)
        rows_total += len(rows)
        log(f"  第 {page}/{pages} 页：{len(rows)} 行，累计 {rows_total} 行，{len(items)} 只股票")
        page += 1
    # 抽样核对：随机取 12 只，与逐股接口比对，确认全市场查询没有漏掉记录
    mism = dividend_spot_check(http, items, cutoff, 12)
    _finalize(items, cutoff, "bulk", years, {"failed_count": 0, "failed_codes": [], "skipped_rows": skipped, "spot_check": mism})
    PARTIAL_FILE.unlink(missing_ok=True)


def dividend_spot_check(http: Http, items: dict[str, list[dict]], cutoff: str, n: int) -> dict:
    codes = random.Random(20261208).sample(sorted(items), min(n, len(items))) if items else []
    bad: list[str] = []
    for code in codes:
        rows, _ = _dividend_rows(http, {"filter": f'(SECURITY_CODE="{code}")', "pageSize": 100, "pageNumber": 1,
                                        "sortColumns": "REPORT_DATE", "sortTypes": "-1"}, f"分红抽样 {code}")
        expect = sorted((i["report_date"], i["ex_date"], i["pretax_bonus"]) for i in map(_to_item, rows) if i and i["ex_date"] >= cutoff)
        got = sorted((i["report_date"], i["ex_date"], i["pretax_bonus"]) for i in items.get(code, []))
        if expect != got:
            bad.append(code)
            log(f"  抽样不一致 {code}：逐股 {len(expect)} 条，全市场 {len(got)} 条")
    log(f"  抽样核对 {len(codes)} 只：{'全部一致' if not bad else '不一致 ' + ','.join(bad)}")
    return {"checked": len(codes), "mismatch": bad}


def build_dividends_per_stock(http: Http, stock_list: dict | None, cutoff: str, years: int, limit: int = 0) -> None:
    """逐股模式（备用）：每只股票一次请求，约 5,900 次；支持中断后继续（已完成的代码跳过）。"""
    if not stock_list:
        raise RuntimeError("逐股模式需要先运行 list 生成 stock_list.json")
    codes = [i["code"] for i in stock_list["items"]]
    if limit:
        codes = codes[:limit]  # 仅用于试跑/与全市场模式比对
    state = read_json(PARTIAL_FILE) or {}
    items: dict[str, list[dict]] = state.get("items") if state.get("cutoff") == cutoff else None
    done: list[str] = state.get("done") if state.get("cutoff") == cutoff else None
    failed: list[str] = state.get("failed") if state.get("cutoff") == cutoff else None
    if items is None:
        items, done, failed = {}, [], []
    else:
        log(f"  从断点继续：已完成 {len(done)} / {len(codes)}")
    done_set = set(done)
    t0 = time.monotonic()
    for i, code in enumerate(codes):
        if code in done_set:
            continue
        try:
            page, pages = 1, 1
            got: list[dict] = []
            while page <= pages and page <= 10:
                rows, pages = _dividend_rows(http, {"filter": f'(SECURITY_CODE="{code}")', "pageSize": 50, "pageNumber": page,
                                                    "sortColumns": "REPORT_DATE", "sortTypes": "-1"}, f"分红 {code}")
                for row in rows:
                    item = _to_item(row)
                    if item and item["ex_date"] >= cutoff:
                        got.append(item)
                ex_dates = [ymd(r.get("EX_DIVIDEND_DATE")) for r in rows]
                oldest = min((d for d in ex_dates if d), default="")  # 本页最早的除权日
                if not rows or (oldest and oldest < cutoff):
                    break  # 本页已全部早于时间窗口，后续页更早
                page += 1
            if got:
                items[code] = got
        except RuntimeError as exc:
            failed.append(code)
            log(f"  {code} 失败，跳过：{exc}")
        done.append(code)
        done_set.add(code)
        if len(done) % 50 == 0 or len(done) == len(codes):
            write_json(PARTIAL_FILE, {"cutoff": cutoff, "done": done, "failed": failed, "items": items}, compact=True)
            elapsed = time.monotonic() - t0
            log(f"  进度 {len(done)} / {len(codes)}，有分红 {len(items)} 只，失败 {len(failed)}，已用 {elapsed / 60:.1f} 分钟")
        http.relax()
    _finalize(items, cutoff, "per-stock", years, {"failed_count": len(failed), "failed_codes": failed[:200], "skipped_rows": 0})
    PARTIAL_FILE.unlink(missing_ok=True)


def build_dividends(http: Http, mode: str, years: int, limit: int = 0) -> None:
    cutoff = (dt.date.today() - dt.timedelta(days=365 * years)).isoformat()
    if mode == "bulk":
        build_dividends_bulk(http, cutoff, years)
    else:
        build_dividends_per_stock(http, read_json(OUT_DIR / "stock_list.json"), cutoff, years, limit)


# --------------------------------------------------------------------------- 5. manifest
def build_manifest() -> dict:
    sw = read_json(OUT_DIR / "sw_industry.json") or {}
    cal = read_json(OUT_DIR / "trade_calendar.json") or {}
    div = read_json(OUT_DIR / "dividends.json") or {}
    obj = {
        "sw_version": sw.get("version"),
        "calendar_version": cal.get("version"),
        "dividends_version": div.get("version"),
        "dividends_generated_at": div.get("generated_at"),
        "built_at": now_str(),
    }
    size = write_json(OUT_DIR / "manifest.json", obj)
    log(f"生成 manifest.json：sw={obj['sw_version']} calendar={obj['calendar_version']} dividends={obj['dividends_version']}（{size} 字节）")
    return obj


# --------------------------------------------------------------------------- 入口
def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="生成选股器静态数据包")
    parser.add_argument("targets", nargs="*", default=[],
                        help="list sw calendar dividends manifest 的任意组合；留空 = 全部")
    parser.add_argument("--dividends-mode", choices=["bulk", "per-stock"], default="bulk",
                        help="bulk=按除权日全市场分页拉取（约 30 次请求，默认）；per-stock=逐股请求（约 5,900 次，可断点续跑）")
    parser.add_argument("--years", type=int, default=3, help="分红回溯年数，默认 3")
    parser.add_argument("--calendar-years", type=int, default=4, help="交易日历保留年数，默认 4")
    parser.add_argument("--interval", type=float, default=0.2, help="请求间隔秒数，默认 0.2")
    parser.add_argument("--limit", type=int, default=0, help="仅逐股模式：只处理前 N 只（试跑/比对用）")
    args = parser.parse_args(argv)

    targets = args.targets or ["list", "sw", "calendar", "dividends", "manifest"]
    unknown = [t for t in targets if t not in {"list", "sw", "calendar", "dividends", "manifest"}]
    if unknown:
        parser.error(f"未知目标 {unknown}，可选：list sw calendar dividends manifest")
    if "dividends" in targets and "list" not in targets and not (OUT_DIR / "stock_list.json").exists():
        targets.insert(0, "list")

    http = Http(args.interval)
    t0 = time.monotonic()
    try:
        stock_list = None
        for t in targets:
            if t == "list":
                stock_list = build_stock_list(http)
            elif t == "sw":
                build_sw_industry(http)
            elif t == "calendar":
                build_trade_calendar(args.calendar_years)
            elif t == "dividends":
                build_dividends(http, args.dividends_mode, args.years, args.limit)
            elif t == "manifest":
                build_manifest()
    except Exception as exc:  # 任一步失败：保留旧文件，退出码 1
        log(f"失败：{type(exc).__name__}: {exc}")
        log(f"本次请求 {http.requests} 次，重试 {http.retries} 次，用时 {(time.monotonic() - t0) / 60:.1f} 分钟")
        return 1
    log(f"全部完成：请求 {http.requests} 次，重试 {http.retries} 次，用时 {(time.monotonic() - t0) / 60:.1f} 分钟")
    return 0


if __name__ == "__main__":
    sys.exit(main())
