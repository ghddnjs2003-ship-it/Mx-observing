# MX 옵저빙 — 바이낸스 OI·가격 스크리너

홍원 님 전용 코인 스크리너. 바이낸스 USDT-M 무기한 선물 **전 종목**의 시세·거래대금·
미결제약정(OI)·24시간 OI 변화율을 모아 `data/market.json` 한 파일로 떨어뜨리고,
그 파일을 정적 웹 화면(`index.html` / `style.css` / `app.js`)이 읽어 표시한다.
서버는 없다 — GitHub Pages가 파일만 내려주고, 필터·정렬·지도 계산은 브라우저가 한다.

- 사이트: https://ghddnjs2003-ship-it.github.io/mx-observing/
- 저장소: https://github.com/ghddnjs2003-ship-it/mx-observing

## 구성

```
projects/mx-observing/
├─ index.html              # 화면 골격 (탭·툴바·4칸 요약·조건 조합·지도·표)
├─ style.css               # 다크/라이트 테마, 모바일 카드형 표
├─ app.js                  # market.json fetch + 필터·정렬·지도(SVG)·즐겨찾기
├─ scripts/
│  ├─ fetch_market.py      # 수집기 (본체)
│  ├─ preview_quadrant.py  # market.json → 4분면 산점도 PNG
│  └─ test_retry.py        # 429/418/5xx 재시도 로직 오프라인 테스트
└─ data/
   ├─ market.json          # 수집 결과 (스냅샷 1개, 매 실행 덮어씀)
   └─ quadrant_preview.png # 4분면 미리보기 그림
```

## 화면 기능 (2단계)

- **탭**: `OI 변화`(기본) · `가격 변화` · `소셜 언급 급증`(3단계 준비 중 안내)
- **검색**: 코인명/심볼 필터 (`BTC`, `PEPE` 등)
- **OI 규모 필터**: 전체 / $1M+ / $5M+ / $20M+
- **정렬**: 순위·코인·가격·가격 24h·OI 24h·OI 규모·거래대금 24h (머리글 클릭)
- **즐겨찾기**: 별표 (`localStorage` `mxo-favs`) · `★ 즐겨찾기만` 필터
- **심볼 복사**: `BTCUSDT.P` 형태로 원클릭 복사
- **트레이딩뷰 연결**: 코인명/`차트` → `https://kr.tradingview.com/chart/?symbol=BINANCE:BTCUSDT.P`
- **가격 × OI 교차 필터**
  1. `4칸 요약` — 롱 쌓임(가격↑OI↑) / 숏 쌓임(가격↓OI↑) / 롱 청산(가격↓OI↓) / 숏 청산(가격↑OI↓)
     카드 클릭 필터 + 움직임 크기(1·3·5·10% 이상) 필터
  2. `조건 조합` — 가격 방향 × OI 방향 × 기준 퍼센트
  3. `지도` — 가로 가격 24h, 세로 OI 24h 산점도. 0 근처를 넓게, 큰 변동폭을 로그로 압축.
     점 호버 툴팁, 점 클릭 상세(차트/복사), 사분면 클릭 필터
- **테마**: 다크 기본, 라이트 전환 (`localStorage` `mxo-theme`), 모바일 반응형(표 → 카드)

## 배포

```bash
# 최초 1회
git init && git add -A && git commit -m "feat: MX 옵저빙 웹 화면"
gh repo create ghddnjs2003-ship-it/mx-observing --public --source=. --remote=origin --push
gh api -X POST repos/ghddnjs2003-ship-it/mx-observing/pages \
  -f 'source[branch]=main' -f 'source[path]=/'

# 데이터 갱신 후
python3 scripts/fetch_market.py
python3 scripts/preview_quadrant.py
git add -A && git commit -m "data: 시세·OI 스냅샷 $(date +%FT%T)" && git push
```

정기 자동 갱신(스케줄)은 3단계 소셜 기능과 함께 붙인다 — 지금은 수동 갱신.

## 수집기 실행

```bash
cd projects/mx-observing
python3 scripts/fetch_market.py                     # 전 종목 → data/market.json (약 2분 10초)
python3 scripts/fetch_market.py --limit 10 --out data/_t.json   # 표본 테스트
python3 scripts/fetch_market.py --rps 12 --workers 12           # 더 빠르게(약 45초)
python3 scripts/preview_quadrant.py                # 4분면 그림 갱신
python3 scripts/test_retry.py                      # 재시도 로직 자체 점검
```

| 옵션 | 기본 | 설명 |
|---|---|---|
| `--out` | `data/market.json` | 결과 경로 |
| `--rps` | `4` | 초당 최대 요청 수 (전역 리미터) |
| `--workers` | `6` | 동시 스레드 수 |
| `--period` / `--hours` | `1h` / `24` | OI 이력 봉 주기 / 변화율 기준 시간 |
| `--limit` | `0` | 앞에서 N종목만 (표본 테스트) |
| `--host` | 자동 | API 호스트 강제 지정 |

## 엔드포인트

| 용도 | 경로 | 필드 |
|---|---|---|
| 종목 목록 | `/fapi/v1/exchangeInfo` | `contractType==PERPETUAL`, `quoteAsset==USDT`, `status==TRADING` |
| 시세 | `/fapi/v1/ticker/24hr` | `lastPrice`, `priceChangePercent`, `quoteVolume` |
| OI 이력 | `/futures/data/openInterestHist?symbol=..&period=1h&limit=25` | `sumOpenInterest`, `sumOpenInterestValue` |
| (보조) 현재 OI | `/fapi/v1/openInterest` | 이력이 빈 종목만 |

> OI 이력 주소는 `/fapi/v1/futures/data/...` 가 아니라 **`/futures/data/...`** 다.
> (앞에 `/fapi/v1` 을 붙이면 404)

## 호스트 자동 전환 (중요)

이 작업 환경(샌드박스)의 IP는 바이낸스가 제한 지역으로 보아 `fapi.binance.com` 이
**HTTP 451** 을 돌려준다. 같은 엔드포인트를 그대로 서비스하는 `www.binance.com`
게이트웨이는 정상 응답하므로, 수집기는 **`fapi.binance.com` → `www.binance.com`
순으로 ping을 찍어 살아 있는 호스트를 자동 선택**한다.

- 한국에서 직접 돌릴 때는 `fapi.binance.com` 이 1순위로 잡히므로 동작 차이 없음.
- 고정하고 싶으면 `BINANCE_FAPI_HOST=https://fapi.binance.com` 또는 `--host`.
- `www` 게이트웨이에서 `exchangeInfo` 의 `serverTime` 은 CDN 캐시 때문에
  12시간쯤 낡은 값이 올 수 있다. 종목 구성은 거의 안 바뀌므로 실사용 문제는 없고,
  `stats.exchange_info_server_time` 에 그대로 남겨 둔다.

## OI 계산 방식

1. `period=1h&limit=25` → 최근 25개 시간봉(≈24시간 커버).
2. 기준봉 = 마지막 봉 시각 − 24시간에 **가장 가까운, 목표 시각 이하** 봉 (없으면 가장 오래된 봉).
3. `o24 = (마지막 sumOpenInterest / 기준봉 sumOpenInterest − 1) × 100` — 계약 수 기준(바이낸스 표준).
4. `oi_usd = 마지막 sumOpenInterestValue` (USD 명목가).
5. 커버 시간이 24시간의 90% 미만이면 `status="short_oi_hist"` 로 표시(신규 상장 등).

## 4분면 (가격 24h × OI 24h)

| 키 | 이름 | 조건 |
|---|---|---|
| `long_buildup` | 롱 쌓임 | `pc > 0`, `o24 > 0` |
| `short_buildup` | 숏 쌓임 | `pc < 0`, `o24 > 0` |
| `long_liquidation` | 롱 청산 | `pc < 0`, `o24 < 0` |
| `short_covering` | 숏 청산 | `pc > 0`, `o24 < 0` |

`pc` 또는 `o24` 가 정확히 0이면 `q = null` (경계, `summary.boundary_zero` 에 집계).

## market.json 필드

```jsonc
{
  "scan_time": "2026-12-12T11:50:52+09:00",
  "stats": { "symbols": 522, "ok": 522, "partial": 0, "failed": 0,
             "elapsed_sec": 131.37, "http_429": 0, "http_418": 0, "retries": 0, ... },
  "summary": { "quadrants": {...}, "quadrant_symbols": {...},
               "top_oi_up": [...], "top_oi_down": [...], "top_price_up": [...],
               "top_price_down": [...], "top_vol": [...],
               "oi_usd_total": 13834478950, "vol_usd_total": 28486325217 },
  "failures": [],
  "symbols": [
    { "symbol": "BTCUSDT", "price": 47442.1, "pc": 1.29, "o24": -3.705,
      "oi_usd": 5126445541.0, "vol_usd": 11604751812.45,
      "oi_now": 108095.619, "oi_24h_ago": 112254.798,
      "oi_usd_24h_ago": 5302490089.0, "oi_usd_delta": -176044548.0,
      "o24_usd": -3.32, "q": "short_covering", "oi_points": 25,
      "oi_cover_hours": 24.0, "status": "ok", "error": null }
  ]
}
```

- `pc` 가격 24h% · `o24` OI 24h% · `oi_usd` OI 규모 USD · `vol_usd` 24h 거래대금 USD (요구 필드)
- `o24_usd` 는 명목가 기준 OI 변화율, `oi_usd_delta` 는 USD 증감액 (참고용)
- `status`: `ok` / `short_oi_hist` / `no_oi_hist` / `insufficient_oi_hist`(부분) / `oi_error`·`failed`(실패)

## 레이트 리밋

- 전역 최소 간격 리미터(`--rps`) + `429/418` 만나면 `Retry-After` 만큼 **모든 스레드가 함께**
  물러서고 간격을 2배로 늘림(최대 2초). 5xx는 지수 백오프, 404/451은 재시도 없이 실패.
- 실측: 522종목 rps 4 → 131초, 429 0회. 60종목 rps 20 버스트 → 3.5초, 429 0회.
- `scripts/test_retry.py` 10/10 통과 (429 2회 후 복구, 418 소진 후 예외, 503 1회 재시도, 404 즉시 실패, 종목 단위 오류 격리).

## 다음 단계 메모

- 스크리너 웹앱은 이 `market.json` 만 읽으면 됨(프런트에서 바이낸스 직접 호출 불필요).
- 거래대금 하한·OI 규모 하한 필터(예: `vol_usd ≥ 5M`, `oi_usd ≥ 1M`)를 넣어야
  초소형 종목의 OI % 왜곡(예: `1000000MOGUSDT` o24 +108% with OI $72만)을 걸러낼 수 있음.
- 갱신 주기 수집은 정기 실행(스케줄)로 붙일 수 있음 — 아직 등록하지 않음.
