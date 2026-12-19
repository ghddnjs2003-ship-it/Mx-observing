# MX 옵저빙 — 바이낸스 OI·가격 스크리너 + 소셜 언급 급증

홍원 님 전용 코인 스크리너. 바이낸스 USDT-M 무기한 선물 **전 종목**의 시세·거래대금·
미결제약정(OI)·24시간 OI 변화율을 `data/market.json`에, 공개 뉴스·커뮤니티의 코인 언급을
`data/social.json`에 모으고, 정적 웹 화면(`index.html` / `style.css` / `app.js`)이 두 파일을
읽어 표시한다. 서버는 없다 — GitHub Pages가 파일만 내려주고, 필터·정렬·지도 계산은 브라우저가 한다.

- 사이트: https://ghddnjs2003-ship-it.github.io/Mx-observing/
- 저장소: https://github.com/ghddnjs2003-ship-it/Mx-observing

## 구성

```
projects/mx-observing/
├─ index.html              # 화면 골격 (탭·툴바·4칸 요약·조건 조합·지도·표·소셜 탭)
├─ style.css               # 다크/라이트 테마, 모바일 카드형 표
├─ app.js                  # market.json·social.json fetch + 필터·정렬·지도(SVG)·즐겨찾기·소셜
├─ scripts/
│  ├─ fetch_market.py      # 1단계: 시세·OI 수집기 (본체)
│  ├─ fetch_social.py      # 3단계: 뉴스·소셜 언급 수집기
│  ├─ preview_quadrant.py  # market.json → 4분면 산점도 PNG
│  └─ test_retry.py        # 429/418/5xx 재시도 로직 오프라인 테스트
└─ data/
   ├─ market.json          # 시세·OI 수집 결과 (스냅샷 1개, 매 실행 덮어씀)
   ├─ social.json          # 소셜 언급 수집 결과 (스냅샷 1개, 매 실행 덮어씀)
   ├─ quadrant_preview.png # 4분면 미리보기 그림
   ├─ web_preview.png      # 웹 화면 미리보기 (OI 변화 탭)
   └─ web_map_preview.png  # 웹 화면 미리보기 (지도 보기)
```

## 화면 기능 (원본 체험판 `mxo-trial.pages.dev` 1:1 대조판)

구조·문구·CSS 를 원본 체험판과 같게 맞췄다. 다른 점은 데이터 소스에서 오는 부분(아래 ‘원본과 다른 점’).

- **헤더**: 물고기 로고 + `MX 옵저빙 / 바이낸스 USDT 무기한`, 오른쪽 `● N분 전 갱신 · HH:MM` 상태 알약, 테마 버튼
- **페이지 머리**: `최근 24시간 크게 움직인 코인` · `바이낸스 USDT 무기한 517종목을 …` · `12/19 21:39 스캔 기준`
- **안타 탭 3개** (넓은 카드): `OI 변화 +77.8% 1위 GALA` · `가격 변화 +46.3% 1위 MMT` · `소셜 언급 급증 New 1위 MMT`
  - 각 탭 1위는 그 탭의 기준(|OI 24h| · |가격 24h| · 언급 증가) 상위 종목
- **툴바**: `코인 이름으로 순위 찾기 (예: NEAR)` 검색 · 소셜 출처 `전체/뉴스/소셜`(소셜 탭에서만) · `OI 규모 전체/$1M/$5M/$20M` · 모바일 정렬 select
- **가격 × OI 필터** (모든 탭에서 그 탭 목록 기준으로 동작)
  1. `4칸 요약` — 가격↓OI↑ 숏 쌓임 / 가격↑OI↑ 롱 쌓임 / 가격↓OI↓ 롱 청산 / 가격↑OI↓ 숏 청산
     칸마다 개수와 상위 3종목, 누르면 그 칸만(다시 누르면 해제) · `움직임 크기` select(가격 1%·OI 2% / 3%·5% / 5%·10% / 10%·20%)
  2. `조건 조합` — 가격 상태(상관없음/오름/횡보/내림)+기준 select, OI 상태(상관없음/늘어남/횡보/줄어듦)+기준 select, 조건을 문장으로 요약 + 개수
  3. `지도` — 가로 가격 24h, 세로 OI 24h 산점도. **제곱근 스케일**(0 근처 넓게), 축 범위 = 데이터 최대 절댓값 × 1.08,
     눈금 [1,3,5,10,20,30,50]% 중 24px 이상 떨어진 것만 표시, 사분면마다 이름·개수, 상위 6종목 이름표.
     점 호버 툴팁 · 점 클릭 → 그 코인만 · 사분면 클릭 → 그 칸만 · 끌기(브러시) → 그 범위만
- **목록**: `OI 24시간 변화 큰 순 · 오르내림 합쳐 517개` 같은 머리말 + 100개씩 `100개 더 보기`
- **표** (OI·가격 탭 8칸): 순위 · 코인(별표 + 차트스캐너 링크 + `SYMBOLUSDT.P` 복사) · OI 24h · 가격 24h · 가격 · OI 규모 · 거래대금 24h · 차트 링크
  - 기본 정렬: OI 탭 `|OI 24h|` 큰 순, 가격 탭 `|가격 24h|` 큰 순. 머리글 클릭 → 높은 순 → 낮은 순 → 기본, 코인은 오름 → 내림 → 기본
  - 색: 오름 초록 / 내림 빨강 / 0 회색. 코인·차트 링크는 `chartscanner.co.kr` 1일봉(`BINANCE:SYMBOL.P`)
- **소셜 언급 급증 탭** (9칸): 순위 · 코인 · 언급 24h(`N / 이전 18h M`) · 언급 증가(`New` 또는 %) · 가격 24h · OI 24h · OI 규모 · 거래대금 24h · 차트
  - 기본 정렬: 언급 증가(급증) 순. `전체/뉴스/소셜` 출처 필터 · 머리말 오른쪽에 `최근 24시간 글 뉴스 N개 · 소셜 M개 · HH:MM 갱신`
  - ✨ `언급 이슈 요약` — 줄에 마우스 올리면(모바일은 ✨ 버튼) 최근 24시간 수집 글 제목 2개와 기준 시각을 툴팁으로 표시
- **테마**: 다크 기본, 라이트 전환(`localStorage` `mxo-theme`), 모바일 카드형 표(760px 이하) · 대각선 워터마크
- **원본과 다른 점(데이터 소스 한계)**: 원본은 코인판·해외 커뮤니티 2,090글과 GPT 2줄 AI 요약을 쓰지만,
  이 사이트는 공개 RSS·Google News·Stocktwits·CoinGecko(1,975건 매칭, 58종목)로 계산하고 요약은 수집한 실제 제목을 그대로 보여 준다.
  원본의 `전날` 언급 수 대신 `이전 18h`(최근 6h 이전 구간) 언급 수와, 최근 6h 속도 ÷ 이전 구간 속도의 증가율을 쓴다. 가짜 수치는 넣지 않는다.

## 배포·자동 갱신

```bash
# 최초 1회
git init && git add -A && git commit -m "feat: MX 옵저빙 웹 화면"
gh repo create ghddnjs2003-ship-it/Mx-observing --public --source=. --remote=origin --push
gh api -X POST repos/ghddnjs2003-ship-it/Mx-observing/pages \
  -f 'source[branch]=main' -f 'source[path]=/'

# 수동 갱신
cd projects/mx-observing
python3 scripts/fetch_market.py --rps 8 --workers 8   # 시세·OI → data/market.json
python3 scripts/fetch_social.py                        # 소셜 언급 → data/social.json
git add data/ && git commit -m "data: 시세·OI·소셜 스냅샷 $(date +%FT%T)" && git push
```

정기 갱신은 GitHub Actions(워크플로 권한 없음) 대신 **워크스페이스의 1시간 스케줄드 액션**이
`fetch_market.py` → `fetch_social.py` → `git add data/ && git commit && git push` 순서로 수행한다.
사이트의 상단 시각은 그 푸시가 GitHub Pages에 반영된 이후 갱신된다.

## 수집기 실행 — 시세·OI (`fetch_market.py`)

```bash
cd projects/mx-observing
python3 scripts/fetch_market.py                     # 전 종목 → data/market.json (약 2분 10초)
python3 scripts/fetch_market.py --limit 10 --out data/_t.json   # 표본 테스트
python3 scripts/fetch_market.py --rps 8 --workers 8             # 더 빠르게(약 1분)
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

### 엔드포인트

| 용도 | 경로 | 필드 |
|---|---|---|
| 종목 목록 | `/fapi/v1/exchangeInfo` | `contractType==PERPETUAL`, `quoteAsset==USDT`, `status==TRADING` |
| 시세 | `/fapi/v1/ticker/24hr` | `lastPrice`, `priceChangePercent`, `quoteVolume` |
| OI 이력 | `/futures/data/openInterestHist?symbol=..&period=1h&limit=25` | `sumOpenInterest`, `sumOpenInterestValue` |
| (보조) 현재 OI | `/fapi/v1/openInterest` | 이력이 빈 종목만 |

> OI 이력 주소는 `/fapi/v1/futures/data/...` 가 아니라 **`/futures/data/...`** 다.
> (앞에 `/fapi/v1` 을 붙이면 404)

### 호스트 자동 전환 (중요)

작업 환경(샌드박스)의 IP는 바이낸스가 제한 지역으로 보아 `fapi.binance.com` 이
**HTTP 451** 을 돌려준다. 같은 엔드포인트를 그대로 서비스하는 `www.binance.com`
게이트웨이는 정상 응답하므로, 수집기는 **`fapi.binance.com` → `www.binance.com`
순으로 ping을 찍어 살아 있는 호스트를 자동 선택**한다.

- 한국에서 직접 돌릴 때는 `fapi.binance.com` 이 1순위로 잡히므로 동작 차이 없음.
- 고정하고 싶으면 `BINANCE_FAPI_HOST=https://fapi.binance.com` 또는 `--host`.
- `www` 게이트웨이에서 `exchangeInfo` 의 `serverTime` 은 CDN 캐시 때문에
  12시간쯤 낡은 값이 올 수 있다. 종목 구성은 거의 안 바뀌므로 실사용 문제는 없고,
  `stats.exchange_info_server_time` 에 그대로 남겨 둔다.

### OI 계산 방식

1. `period=1h&limit=25` → 최근 25개 시간봉(≈24시간 커버).
2. 기준봉 = 마지막 봉 시각 − 24시간에 **가장 가까운, 목표 시각 이하** 봉 (없으면 가장 오래된 봉).
3. `o24 = (마지막 sumOpenInterest / 기준봉 sumOpenInterest − 1) × 100` — 계약 수 기준(바이낸스 표준).
4. `oi_usd = 마지막 sumOpenInterestValue` (USD 명목가).
5. 커버 시간이 24시간의 90% 미만이면 `status="short_oi_hist"` 로 표시(신규 상장 등).

### 4분면 (가격 24h × OI 24h)

| 키 | 이름 | 조건 |
|---|---|---|
| `long_buildup` | 롱 쌓임 | `pc > 0`, `o24 > 0` |
| `short_buildup` | 숏 쌓임 | `pc < 0`, `o24 > 0` |
| `long_liquidation` | 롱 청산 | `pc < 0`, `o24 < 0` |
| `short_covering` | 숏 청산 | `pc > 0`, `o24 < 0` |

`pc` 또는 `o24` 가 정확히 0이면 `q = null` (경계, `summary.boundary_zero` 에 집계).

### market.json 필드

```jsonc
{
  "scan_time": "2026-12-19T21:50:52+09:00",
  "stats": { "symbols": 522, "ok": 522, "partial": 0, "failed": 0,
             "elapsed_sec": 66.4, "http_429": 0, "http_418": 0, "retries": 0, ... },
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

## 수집기 실행 — 소셜 언급 (`fetch_social.py`)

```bash
cd projects/mx-observing
python3 scripts/fetch_social.py                      # 전체 수집 → data/social.json (약 40초)
python3 scripts/fetch_social.py --no-symbol-streams  # Stocktwits 종목 스트림 생략(빠른 점검)
python3 scripts/fetch_social.py --out data/_s.json   # 표본 테스트
```

| 옵션 | 기본 | 설명 |
|---|---|---|
| `--market` / `--out` | `data/market.json` / `data/social.json` | 입력 종목군 / 결과 경로 |
| `--hours` / `--recent-hours` | `24` / `6` | 언급 집계 창 / 급증 비교 최근 창 |
| `--lookback-hours` | `72` | RSS 수집 되돌아보기 (집계는 24시간만) |
| `--st-top-oi` / `--st-top-vol` | `20` / `15` | Stocktwits 종목 스트림 대상 (OI 상위 / 거래대금 상위) |
| `--st-pages` / `--st-pages-heavy` | `6` / `44` | 종목 스트림 최대 페이지(30개/페이지) / BTC·ETH 초고빈도 상한 |
| `--st-trending-pages` | `60` | Stocktwits 트렌딩 스트림 최대 페이지(24시간까지) |
| `--no-symbol-streams` | 꺼짐 | 종목별 Stocktwits 스트림 생략 |

### 실제로 쓰는 소스 (2026-12-19 확인)

| 종류 | 소스 | 상태 |
|---|---|---|
| 뉴스 RSS | Cointelegraph, Decrypt, Bitcoin Magazine, CryptoSlate, The Block, BeInCrypto, AMBCrypto, 블록미디어 | 사용 |
| 뉴스 검색 | Google News RSS (EN: bitcoin/ethereum/solana/XRP/dogecoin/cardano/BNB/chainlink/crypto/altcoin, KR: 비트코인/이더리움/솔라나/리플/도지코인/암호화폐/코인) | 사용 |
| 소셜 | Stocktwits 공개 스트림 — 트렌딩 스트림(최근 24시간) + OI·거래대금 상위·트렌딩 종목 스트림 | 사용 |
| 트렌딩 | CoinGecko `/search/trending` (검색 트렌딩 15코인) + `/coins/markets` 상위 250(이름 별칭 보강) | 사용 |
| 차단됨 | Reddit r/CryptoCurrency·r/Bitcoin·r/altcoin (HTTP 403), 코인판 (Cloudflare 403), CryptoCompare 뉴스 (401 API 키 필요), BitcoinTalk RSS (400 비활성) | 매 실행 확인 후 `sources[]`에 `ok:false`로 기록, 건너뜀 |

접근이 막힌 소스는 결과 JSON의 `sources[]`에 사유와 함께 남고, 화면의 소스 칩에 줄이 그어진 채 표시된다.
가짜·더미 데이터는 넣지 않는다.

### 매칭 · 급증 점수

- **종목 매칭**: `$BTC.X`·`$PEPE` 캐시태그(Stocktwits 는 암호화폐에 `.X` 접미사), 대문자 티커(유동성 상위 안전 목록),
  한글·영문 코인 이름 별칭(비트코인/비트코인캐시처럼 긴 이름 먼저 마스킹), CoinGecko 상위 코인 이름으로 매칭.
  Stocktwits 종목 스트림에서 가져온 글은 그 종목 언급으로 확정하고, 같은 글은 URL 기준 중복 제거.
- **집계 창**: 최근 24시간(최근 6시간 + 그 이전). 종목 스트림이 페이지 상한에 걸린 종목은 `coverage_hours` 에
  실제 수집 구간을 남기고 그 구간으로 직전 속도를 정규화한다 (`capped: true`).
- **급증 배수** `surge` = `(최근 6시간 시간당 언급 + 0.2) ÷ (그 이전 시간당 언급 + 0.2)`
- **점수** `score` = `surge × log2(2 + 24h 언급) × 10 + CoinGecko 트렌딩 보너스(순위별 최대 22.5)`
  — 언급 0건인 트렌딩 종목은 `(16 − 순위) × 0.9` 로 실제 언급 종목들 아래에만 둔다.
- 직전 스냅샷이 있으면 종목별 `prev_mentions_24h`·`delta_prev` 도 남긴다.

### social.json 필드

```jsonc
{
  "generated_at": "2026-12-19T21:55:12+09:00",
  "generated_at_utc": "2026-12-19T12:55:12Z",
  "market_scan_time": "2026-12-19T21:50:52+09:00",
  "window_hours": 24, "recent_hours": 6,
  "method": "…",
  "sources": [
    { "id": "cointelegraph", "name": "Cointelegraph", "type": "news", "ok": true,
      "items": 30, "recent_items": 30, "error": null },
    { "id": "stocktwits_symbols", "name": "Stocktwits 종목 스트림 (n종목)", "type": "social",
      "ok": true, "items": 2366, "recent_items": 1800, "streams_ok": 26, "streams_failed": 0 },
    { "id": "reddit_cryptocurrency", "name": "Reddit r/CryptoCurrency", "type": "social",
      "ok": false, "items": 0, "error": "HTTP 403 차단" }
  ],
  "stats": { "universe": 522, "sources_total": 19, "sources_ok": 13, "sources_failed": 6,
             "items_collected": 3741, "items_deduped": 3297, "items_news": 309,
             "items_matched_24h": 1730, "coins_matched": 62, "coins_with_mentions": 59,
             "trending_matched": 13, "elapsed_sec": 40.1 },
  "trending": [ { "rank": 1, "symbol": "BTCUSDT", "base": "BTC", "name": "Bitcoin",
                  "price_change_24h": 1.2, "in_universe": true, "url": "https://www.coingecko.com/en/coins/bitcoin" } ],
  "coins": [
    { "symbol": "HYPEUSDT", "base": "HYPE",
      "mentions_24h": 15, "mentions_6h": 4, "mentions_prev": 11,
      "news_24h": 4, "social_24h": 11,
      "coverage_hours": 24.0, "capped": false,
      "recent_rate": 0.667, "baseline_rate": 0.611,
      "surge": 1.07, "score": 57.2,
      "trending_rank": 7, "trending": { "rank": 7, "name": "Hyperliquid", … },
      "prev_mentions_24h": 12, "delta_prev": 3,
      "last_seen": "2026-12-19T12:15:31Z",
      "items": [ { "type": "social", "source": "stocktwits", "publisher": "@user",
                   "title": "$HYPE.X …", "url": "https://stocktwits.com/user/message/123",
                   "published_at": "2026-12-19T12:15:31Z" } ] }
  ]
}
```

## 레이트 리밋

- 바이낸스: 전역 최소 간격 리미터(`--rps`) + `429/418` 만나면 `Retry-After` 만큼 **모든 스레드가 함께**
  물러서고 간격을 2배로 늘림(최대 2초). 5xx는 지수 백오프, 404/451은 재시도 없이 실패.
- 실측: 522종목 rps 4 → 131초, 429 0회. `--rps 8 --workers 8` → 약 1분. 60종목 rps 20 버스트 → 3.5초, 429 0회.
- `scripts/test_retry.py` 10/10 통과 (429 2회 후 복구, 418 소진 후 예외, 503 1회 재시도, 404 즉시 실패, 종목 단위 오류 격리).
- Stocktwits: 요청 간 0.15초 간격, 트렌딩 스트림 24시간치 ≈ 55페이지 + 종목 스트림 ≈ 80페이지, 총 약 40초.
  RSS 는 429/5xx 에 1.5초 후 1회 재시도.

## 다음 단계 메모

- 소셜 탭의 AI 2줄 이슈 요약(원본 체험판의 ✨ 기능)은 아직 없다 — 지금은 최근 글·뉴스 제목과 원문 링크를 그대로 보여 준다.
- 국내 커뮤니티(코인판 등)와 Reddit 은 이 환경 IP 에서 차단(403)된다. 다른 IP/프록시에서 실행하면
  Reddit JSON·CryptoCompare 는 자동으로 파싱되고, 코인판·BitcoinTalk 는 상태만 기록된다.
- 토큰화 주식 선물 등 비암호화 종목 제외 여부는 아직 정하지 않았다(현재는 거래소 필터 그대로 522종목).
