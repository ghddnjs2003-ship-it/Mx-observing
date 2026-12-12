#!/usr/bin/env python3
"""
바이낸스 USDT-M 무기한 선물 전 종목 시세·거래대금·OI 수집기
'MX 옵저빙' 코인 스크리너 1단계 — projects/mx-observing

수집 항목 (종목별)
  price      : 현재가 (최근 24h ticker lastPrice)
  pc         : 24h 가격 변화율 %  (ticker priceChangePercent)
  vol_usd    : 24h 거래대금 USD  (ticker quoteVolume)
  o24        : OI 24h 변화율 %   (openInterestHist period=1h, 24시간 전 대비)
  oi_usd     : 현재 OI 규모 USD  (openInterestHist sumOpenInterestValue 마지막 값)

사용법
  python3 fetch_market.py                       # 전 종목 수집 → data/market.json
  python3 fetch_market.py --limit 10 --out /tmp/t.json   # 표본 테스트
  python3 fetch_market.py --rps 3 --workers 6   # 레이트 리밋 조절

환경 변수
  BINANCE_FAPI_HOST : API 호스트 고정 (기본: 자동 탐색 fapi → www)

의존성: requests 하나뿐. (pip install requests)
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone

import requests

KST = timezone(timedelta(hours=9))
HOUR_MS = 3_600_000

# fapi.binance.com 이 지역 제한(HTTP 451)에 걸리는 환경에서도 같은 엔드포인트를
# 서비스하는 www.binance.com 게이트웨이를 대체 호스트로 쓴다.
HOST_CANDIDATES = ["https://fapi.binance.com", "https://www.binance.com"]

EXCHANGE_INFO = "/fapi/v1/exchangeInfo"
TICKER_24H = "/fapi/v1/ticker/24hr"
OI_HIST = "/futures/data/openInterestHist"        # /fapi/v1/futures/... 아님
OI_NOW = "/fapi/v1/openInterest"                  # 보조: hist가 빈 종목 현재 OI

S = requests.Session()
S.headers.update({"User-Agent": "mx-observing/1.0 (market collector)"})

# ------------------------------------------------------------------ metrics
_lock = threading.Lock()
M = {"requests": 0, "http_429": 0, "http_418": 0, "retries": 0, "other_errors": 0}


def _bump(key: str, n: int = 1) -> None:
    with _lock:
        M[key] += n


# ------------------------------------------------------------------ limiter
class RateLimiter:
    """전역 최소 간격 + 429/418를 만나면 전 스레드가 함께 물러서는 어댑티브 리미터."""

    def __init__(self, rps: float):
        self.min_interval = 1.0 / max(rps, 0.1)
        self.next_at = 0.0
        self.lk = threading.Lock()

    def wait(self) -> None:
        with self.lk:
            now = time.monotonic()
            delay = self.next_at - now
            self.next_at = max(now, self.next_at) + self.min_interval
        if delay > 0:
            time.sleep(delay)

    def penalize(self, seconds: float) -> None:
        with self.lk:
            self.next_at = max(self.next_at, time.monotonic() + seconds)
            self.min_interval = min(self.min_interval * 2, 2.0)


LIMITER: RateLimiter  # main에서 초기화


class ApiError(RuntimeError):
    def __init__(self, msg: str, status: int | None = None):
        super().__init__(msg)
        self.status = status


def get_json(base: str, path: str, params: dict | None = None,
             attempts: int = 5, timeout: float = 20.0):
    """GET + 재시도(429/418/5xx/네트워크 오류). 성공 시 파싱된 JSON 반환."""
    url = base + path
    last = None
    for i in range(attempts):
        LIMITER.wait()
        try:
            _bump("requests")
            r = S.get(url, params=params, timeout=timeout)
        except requests.RequestException as e:
            last = ApiError(f"network: {e}")
            _bump("other_errors")
            time.sleep(min(2 ** i, 10) + 0.2 * i)
            _bump("retries")
            continue

        if r.status_code == 200:
            try:
                return r.json()
            except ValueError as e:
                raise ApiError(f"bad json: {e}") from e

        if r.status_code in (429, 418):
            _bump("http_429" if r.status_code == 429 else "http_418")
            ra = r.headers.get("Retry-After")
            try:
                back = float(ra) if ra else min(2 ** (i + 1), 30)
            except ValueError:
                back = min(2 ** (i + 1), 30)
            LIMITER.penalize(back)
            last = ApiError(f"HTTP {r.status_code}", r.status_code)
            _bump("retries")
            continue

        if r.status_code in (500, 502, 503, 504):
            last = ApiError(f"HTTP {r.status_code}", r.status_code)
            _bump("other_errors")
            time.sleep(min(2 ** i, 10))
            _bump("retries")
            continue

        # 451(지역 제한)·404·400 등은 재시도 무의미
        raise ApiError(f"HTTP {r.status_code}: {r.text[:160]}", r.status_code)

    raise last or ApiError("unknown error")


# ------------------------------------------------------------------ discovery
def pick_host(explicit: str | None) -> str:
    if explicit:
        base = explicit.rstrip("/")
        try:
            get_json(base, "/fapi/v1/ping", attempts=2, timeout=10)
            return base
        except ApiError as e:
            print(f"[warn] 지정 호스트 {base} 응답 없음({e}) — 자동 탐색으로 넘어감", file=sys.stderr)

    env = os.environ.get("BINANCE_FAPI_HOST")
    cands = ([env.rstrip("/")] if env else []) + HOST_CANDIDATES
    tried = []
    for base in dict.fromkeys(cands):
        try:
            get_json(base, "/fapi/v1/ping", attempts=2, timeout=10)
            print(f"[info] API host: {base}", file=sys.stderr)
            return base
        except ApiError as e:
            tried.append(f"{base} → {e}")
    raise SystemExit("사용 가능한 바이낸스 API 호스트가 없습니다:\n  " + "\n  ".join(tried))


def get_universe(base: str) -> tuple[list[dict], dict]:
    info = get_json(base, EXCHANGE_INFO)
    perps = [
        s for s in info.get("symbols", [])
        if s.get("contractType") == "PERPETUAL"
        and s.get("quoteAsset") == "USDT"
        and s.get("status") == "TRADING"
    ]
    meta = {
        "exchange_info_server_time": info.get("serverTime"),
        "exchange_info_symbols": len(info.get("symbols", [])),
        "filter": 'contractType==PERPETUAL & quoteAsset==USDT & status==TRADING',
    }
    return perps, meta


def get_tickers(base: str) -> dict[str, dict]:
    rows = get_json(base, TICKER_24H)
    if isinstance(rows, dict):  # 단일 심볼 응답 형태 방어
        rows = [rows]
    return {r["symbol"]: r for r in rows if "symbol" in r}


# ------------------------------------------------------------------ per symbol
def fetch_one(base: str, sym: str, ticker: dict, period: str, hours: int) -> dict:
    """한 종목의 시세 + OI 이력 → 레코드. 실패해도 레코드는 돌려준다(사유 포함)."""
    price = _f(ticker.get("lastPrice"))
    pc = _f(ticker.get("priceChangePercent"))
    vol = _f(ticker.get("quoteVolume"))

    rec = {
        "symbol": sym,
        "price": price,
        "pc": _r(pc, 4),
        "o24": None,
        "oi_usd": None,
        "vol_usd": round(vol, 2) if vol is not None else None,
        # 부가 필드(스크리너·검증용)
        "oi_now": None,          # 계약 수
        "oi_24h_ago": None,      # 계약 수
        "oi_usd_24h_ago": None,
        "oi_usd_delta": None,
        "o24_usd": None,         # 명목가 기준 OI 24h 변화율 %
        "q": None,               # 4분면 분류
        "oi_points": 0,
        "oi_ts_first": None,
        "oi_ts_last": None,
        "status": "ok",
        "error": None,
    }

    limit = min(max(hours + 1, 2), 500)
    try:
        hist = get_json(base, OI_HIST, {"symbol": sym, "period": period, "limit": limit})
    except ApiError as e:
        rec["status"] = "oi_error"
        rec["error"] = str(e)
        return rec

    if not hist:
        # 신규 상장 등으로 이력이 비어 있으면 현재 OI만이라도 남긴다
        try:
            now = get_json(base, OI_NOW, {"symbol": sym})
            rec["oi_now"] = _f(now.get("openInterest"))
        except ApiError:
            pass
        rec["status"] = "no_oi_hist"
        rec["error"] = "openInterestHist empty"
        return rec

    rows = sorted(hist, key=lambda r: r["timestamp"])
    last = rows[-1]
    rec["oi_points"] = len(rows)
    rec["oi_ts_first"] = rows[0]["timestamp"]
    rec["oi_ts_last"] = last["timestamp"]
    rec["oi_now"] = _f(last.get("sumOpenInterest"))
    rec["oi_usd"] = _r(_f(last.get("sumOpenInterestValue")), 0)

    target = last["timestamp"] - hours * HOUR_MS
    # 24시간 전에 가장 가까운(=목표 시각 이하 우선) 봉을 기준으로 삼는다
    older = [r for r in rows if r["timestamp"] <= target]
    base_row = older[-1] if older else rows[0]
    if base_row["timestamp"] >= last["timestamp"]:
        rec["status"] = "insufficient_oi_hist"
        rec["error"] = f"only {len(rows)} point(s)"
        return rec

    oi0 = _f(base_row.get("sumOpenInterest"))
    rec["oi_24h_ago"] = oi0
    rec["oi_usd_24h_ago"] = _r(_f(base_row.get("sumOpenInterestValue")), 0)
    if oi0 and rec["oi_now"] is not None:
        rec["o24"] = _r((rec["oi_now"] / oi0 - 1.0) * 100.0, 3)
    if rec["oi_usd"] is not None and rec["oi_usd_24h_ago"]:
        rec["oi_usd_delta"] = round(rec["oi_usd"] - rec["oi_usd_24h_ago"], 0)
        rec["o24_usd"] = _r((rec["oi_usd"] / rec["oi_usd_24h_ago"] - 1.0) * 100.0, 3)
    rec["q"] = classify(rec["pc"], rec["o24"])

    cover_h = (last["timestamp"] - base_row["timestamp"]) / HOUR_MS
    rec["oi_cover_hours"] = round(cover_h, 2)
    if cover_h < hours * 0.9:
        rec["status"] = "short_oi_hist"
        rec["error"] = f"OI history covers only {cover_h:.1f}h"
    return rec


def _f(v):
    try:
        if v is None or v == "":
            return None
        return float(v)
    except (TypeError, ValueError):
        return None


def _r(v, nd):
    if v is None:
        return None
    return round(v, nd)


# ------------------------------------------------------------------ analysis
QUADRANTS = [
    ("long_buildup", "롱 쌓임", lambda pc, o24: pc > 0 and o24 > 0),
    ("short_buildup", "숏 쌓임", lambda pc, o24: pc < 0 and o24 > 0),
    ("long_liquidation", "롱 청산", lambda pc, o24: pc < 0 and o24 < 0),
    ("short_covering", "숏 청산", lambda pc, o24: pc > 0 and o24 < 0),
]


def classify(pc: float | None, o24: float | None) -> str | None:
    """가격·OI 방향으로 4분면 판정. 둘 중 하나가 0이면 None(경계)."""
    if pc is None or o24 is None or pc == 0 or o24 == 0:
        return None
    if pc > 0:
        return "long_buildup" if o24 > 0 else "short_covering"
    return "short_buildup" if o24 > 0 else "long_liquidation"


def summarize(records: list[dict], top_n: int = 5) -> dict:
    quad = {k: [] for k, _, _ in QUADRANTS}
    flat = []
    for r in records:
        if r.get("o24") is None:
            continue
        q = r.get("q") or classify(r.get("pc"), r.get("o24"))
        if q:
            quad[q].append(r)
        else:  # pc == 0 또는 o24 == 0 인 경계값
            flat.append(r["symbol"])

    def top(rows, field, n):
        rows = [r for r in rows if r.get(field) is not None]
        rows.sort(key=lambda r: r[field], reverse=True)
        return [
            {"symbol": r["symbol"], field: r[field], "pc": r.get("pc"), "o24": r.get("o24"),
             "price": r.get("price"), "vol_usd": r.get("vol_usd"), "oi_usd": r.get("oi_usd")}
            for r in rows[:n]
        ]

    with_oi = [r for r in records if r.get("o24") is not None]
    return {
        "quadrants": {k: len(quad[k]) for k, _, _ in QUADRANTS},
        "quadrant_names": {k: nm for k, nm, _ in QUADRANTS},
        "quadrant_symbols": {k: [r["symbol"] for r in sorted(v, key=lambda r: abs(r["o24"]), reverse=True)]
                             for k, v in quad.items()},
        "boundary_zero": len(flat),
        "oi_measured": len(with_oi),
        "oi_usd_total": round(sum(r["oi_usd"] for r in records if r.get("oi_usd")), 0),
        "vol_usd_total": round(sum(r["vol_usd"] for r in records if r.get("vol_usd")), 0),
        "top_oi_up": top(with_oi, "o24", top_n),
        "top_oi_down": [
            {"symbol": r["symbol"], "o24": r["o24"], "pc": r.get("pc"), "price": r.get("price"),
             "vol_usd": r.get("vol_usd"), "oi_usd": r.get("oi_usd")}
            for r in sorted(with_oi, key=lambda r: r["o24"])[:top_n]],
        "top_price_up": top(records, "pc", top_n),
        "top_price_down": [
            {"symbol": r["symbol"], "pc": r["pc"], "o24": r.get("o24"), "price": r.get("price"),
             "vol_usd": r.get("vol_usd"), "oi_usd": r.get("oi_usd")}
            for r in sorted([r for r in records if r.get("pc") is not None],
                            key=lambda r: r["pc"])[:top_n]],
        "top_vol": top(records, "vol_usd", top_n),
    }


# ------------------------------------------------------------------ main
def main() -> int:
    global LIMITER
    ap = argparse.ArgumentParser(description="바이낸스 USDT-M 무기한 선물 OI·시세 수집기")
    ap.add_argument("--out", default="data/market.json", help="결과 JSON 경로")
    ap.add_argument("--rps", type=float, default=4.0, help="초당 최대 요청 수 (기본 4)")
    ap.add_argument("--workers", type=int, default=6, help="동시 스레드 수 (기본 6)")
    ap.add_argument("--period", default="1h", help="OI 이력 봉 주기 (기본 1h)")
    ap.add_argument("--hours", type=int, default=24, help="OI 변화율 기준 시간 (기본 24)")
    ap.add_argument("--limit", type=int, default=0, help="앞에서 N종목만 (표본 테스트용, 0=전체)")
    ap.add_argument("--host", default=None, help="API 호스트 강제 지정")
    ap.add_argument("--timeout", type=float, default=20.0)
    ap.add_argument("--top", type=int, default=5, help="요약 Top N (기본 5)")
    args = ap.parse_args()

    LIMITER = RateLimiter(args.rps)
    t0 = time.time()
    base = pick_host(args.host)

    perps, meta = get_universe(base)
    tickers = get_tickers(base)
    perps = [s for s in perps if s["symbol"] in tickers] or perps
    if args.limit:
        perps = perps[: args.limit]

    print(f"[info] 대상 {len(perps)}종목 / ticker {len(tickers)}종목 / rps {args.rps} / workers {args.workers}",
          file=sys.stderr)

    records: list[dict] = []
    done = 0
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futs = {pool.submit(fetch_one, base, s["symbol"], tickers.get(s["symbol"], {}),
                            args.period, args.hours): s["symbol"] for s in perps}
        for fut in as_completed(futs):
            sym = futs[fut]
            try:
                records.append(fut.result())
            except Exception as e:  # 스레드 내 예기치 못한 오류도 종목 단위로 격리
                records.append({"symbol": sym, "status": "failed", "error": f"{type(e).__name__}: {e}",
                                "price": None, "pc": None, "o24": None, "oi_usd": None, "vol_usd": None})
            done += 1
            if done % 50 == 0 or done == len(perps):
                print(f"[info] {done}/{len(perps)} ({time.time()-t0:.1f}s, 429={M['http_429']}, "
                      f"418={M['http_418']}, retries={M['retries']})", file=sys.stderr)

    order = {s["symbol"]: i for i, s in enumerate(perps)}
    records.sort(key=lambda r: order.get(r["symbol"], 10 ** 9))
    elapsed = time.time() - t0

    ok = [r for r in records if r["status"] == "ok"]
    partial = [r for r in records if r["status"] in ("short_oi_hist", "no_oi_hist", "insufficient_oi_hist")]
    failed = [r for r in records if r["status"] in ("oi_error", "failed")]

    out = {
        "scan_time": datetime.now(KST).isoformat(timespec="seconds"),
        "scan_time_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "scan_epoch": int(time.time()),
        "source": {
            "api_host": base,
            "oi_endpoint": base + OI_HIST,
            "filter": meta["filter"],
            "period": args.period,
            "hours": args.hours,
        },
        "stats": {
            "symbols": len(records),
            "ok": len(ok),
            "partial": len(partial),
            "failed": len(failed),
            "elapsed_sec": round(elapsed, 2),
            "http_requests": M["requests"],
            "http_429": M["http_429"],
            "http_418": M["http_418"],
            "retries": M["retries"],
            "other_errors": M["other_errors"],
            "effective_rps": round(M["requests"] / elapsed, 2) if elapsed else None,
            "exchange_info_symbols": meta["exchange_info_symbols"],
            "exchange_info_server_time": meta["exchange_info_server_time"],
        },
        "summary": summarize(records, args.top),
        "failures": [{"symbol": r["symbol"], "status": r["status"], "error": r["error"]}
                     for r in records if r["status"] != "ok"],
        "symbols": records,
    }

    out_path = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    tmp = out_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, out_path)

    s = out["stats"]
    print(f"[done] {s['symbols']}종목 · ok {s['ok']} / partial {s['partial']} / failed {s['failed']} · "
          f"{s['elapsed_sec']}s · 429 {s['http_429']} · 418 {s['http_418']} · retries {s['retries']}",
          file=sys.stderr)
    print(f"[done] {out_path} ({os.path.getsize(out_path)/1024:.0f} KB)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
