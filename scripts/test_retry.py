#!/usr/bin/env python3
"""
fetch_market.py 의 재시도·레이트리밋 처리 검증용 오프라인 테스트.
실제 바이낸스 대신 로컬 스텁 서버로 429 / 418 / 5xx / 404 응답을 흉내 내
백오프·재시도·카운터·예외 처리가 의도대로 도는지 확인한다.

  python3 scripts/test_retry.py
"""
from __future__ import annotations

import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_market as fm  # noqa: E402

HITS: dict[str, int] = {}
RESULTS = []


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):  # 조용히
        pass

    def do_GET(self):
        path = self.path.split("?")[0]
        HITS[path] = HITS.get(path, 0) + 1
        n = HITS[path]

        if path == "/ok":
            self._send(200, {"pong": True})
        elif path == "/429-twice":          # 두 번 429 → 세 번째 200
            if n <= 2:
                self._send(429, {"code": -1003, "msg": "Too many requests"}, {"Retry-After": "1"})
            else:
                self._send(200, {"recovered": n})
        elif path == "/418":                # 계속 418 (IP 밴) → 재시도 소진 후 예외
            self._send(418, {"code": -1003, "msg": "banned"}, {"Retry-After": "1"})
        elif path == "/503-once":           # 5xx 한 번 → 200
            if n == 1:
                self._send(503, {"msg": "unavailable"})
            else:
                self._send(200, {"ok": n})
        elif path == "/404":
            self._send(404, {"msg": "not found"})
        else:
            self._send(404, {"msg": "unknown"})

    def _send(self, code: int, body: dict, headers: dict | None = None):
        raw = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)


def check(name: str, cond: bool, detail: str = ""):
    RESULTS.append((name, cond, detail))
    print(("PASS " if cond else "FAIL ") + name + (f"  — {detail}" if detail else ""))


def main() -> int:
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    fm.LIMITER = fm.RateLimiter(50)
    t = 15.0

    # 1) 정상 응답
    r = fm.get_json(base, "/ok", timeout=t)
    check("200 응답 파싱", r == {"pong": True}, str(r))

    # 2) 429 두 번 → 백오프 후 성공
    before = fm.M["http_429"]
    t0 = time.time()
    r = fm.get_json(base, "/429-twice", attempts=5, timeout=t)
    took = time.time() - t0
    check("429 재시도 후 복구", r.get("recovered") == 3, str(r))
    check("429 카운터 증가(2회)", fm.M["http_429"] - before == 2, f"{fm.M['http_429']-before}회")
    check("Retry-After 만큼 대기", took >= 1.0, f"{took:.2f}s")

    # 3) 418 지속 → 재시도 소진 후 ApiError
    before = fm.M["http_418"]
    raised = None
    try:
        fm.get_json(base, "/418", attempts=3, timeout=t)
    except fm.ApiError as e:
        raised = e
    check("418은 재시도 후 ApiError", isinstance(raised, fm.ApiError) and raised.status == 418, str(raised))
    check("418 카운터 3회", fm.M["http_418"] - before == 3, f"{fm.M['http_418']-before}회")

    # 4) 5xx 한 번 → 재시도 성공
    r = fm.get_json(base, "/503-once", attempts=3, timeout=t)
    check("503 재시도 후 성공", r == {"ok": 2}, str(r))

    # 5) 404는 재시도 없이 즉시 실패
    before = HITS.get("/404", 0)
    raised = None
    try:
        fm.get_json(base, "/404", attempts=3, timeout=t)
    except fm.ApiError as e:
        raised = e
    check("404는 즉시 실패", raised is not None and raised.status == 404, str(raised))
    check("404 재시도 안 함(1회 요청)", HITS.get("/404", 0) - before == 1, f"{HITS.get('/404')}회")

    # 6) 종목 단위 실패 격리 — OI 엔드포인트 오류가 레코드로 남고 예외가 새지 않는지
    rec = fm.fetch_one(base, "TESTUSDT", {"lastPrice": "1.5", "priceChangePercent": "2.0",
                                          "quoteVolume": "1000"}, "1h", 24)
    check("OI 오류는 레코드로 격리", rec["status"] == "oi_error" and rec["price"] == 1.5, rec["status"])

    srv.shutdown()
    fails = [n for n, ok, _ in RESULTS if not ok]
    print(f"\n{len(RESULTS)-len(fails)}/{len(RESULTS)} 통과" + (f", 실패: {fails}" if fails else ""))
    return 0 if not fails else 1


if __name__ == "__main__":
    sys.exit(main())
