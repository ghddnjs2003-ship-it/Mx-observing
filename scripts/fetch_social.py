#!/usr/bin/env python3
"""
'MX 옵저빙' 3단계 — 소셜·뉴스 언급 수집기 (projects/mx-observing)

공개 접근 가능한 뉴스 RSS·Stocktwits 공개 스트림·CoinGecko 트렌딩을 모아
바이낸스 USDT-M 무기한 선물 상장 심볼(data/market.json)과 매칭하고,
종목별 언급 건수·급증 배수/점수·최근 글 제목·출처 링크를 data/social.json 에 저장한다.

접근이 막힌 소스(Reddit 403, 코인판 Cloudflare 403 등)는 결과의 sources[] 에
ok:false 와 사유를 남기고 건너뛴다. 가짜·더미 데이터는 넣지 않는다.

사용법
  python3 scripts/fetch_social.py                      # 전체 수집 → data/social.json
  python3 scripts/fetch_social.py --out /tmp/social.json
  python3 scripts/fetch_social.py --no-symbol-streams  # Stocktwits 종목별 스트림 생략(빠른 점검)

의존성: requests (fetch_market.py 와 동일)
"""

from __future__ import annotations

import argparse
import html
import json
import math
import os
import re
import sys
import time
import unicodedata
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

import requests

KST = timezone(timedelta(hours=9))
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/122.0 Safari/537.36")

S = requests.Session()
S.headers.update({
    "User-Agent": UA,
    "Accept": "*/*",
    "Accept-Language": "en-US,en;q=0.8,ko;q=0.7",
})

# ------------------------------------------------------------------ sources
# 뉴스 RSS (모두 공개 피드, 2026-12-19 이 환경에서 200 확인)
NEWS_FEEDS = [
    {"id": "cointelegraph", "name": "Cointelegraph", "url": "https://cointelegraph.com/rss"},
    {"id": "decrypt", "name": "Decrypt", "url": "https://decrypt.co/feed"},
    {"id": "bitcoinmagazine", "name": "Bitcoin Magazine", "url": "https://bitcoinmagazine.com/feed"},
    {"id": "cryptoslate", "name": "CryptoSlate", "url": "https://cryptoslate.com/feed/"},
    {"id": "theblock", "name": "The Block", "url": "https://www.theblock.co/rss.xml"},
    {"id": "beincrypto", "name": "BeInCrypto", "url": "https://beincrypto.com/feed/"},
    {"id": "ambcrypto", "name": "AMBCrypto", "url": "https://ambcrypto.com/feed/"},
    {"id": "blockmedia", "name": "블록미디어", "url": "https://www.blockmedia.co.kr/feed"},
    {
        "id": "gnews_en", "name": "Google News (EN)",
        "url": ("https://news.google.com/rss/search?q="
                "bitcoin%20OR%20ethereum%20OR%20solana%20OR%20XRP%20OR%20dogecoin%20OR%20cardano%20OR%20BNB"
                "%20OR%20chainlink%20OR%20crypto%20OR%20altcoin&hl=en-US&gl=US&ceid=US:en"),
    },
    {
        "id": "gnews_kr", "name": "Google News (KR)",
        "url": ("https://news.google.com/rss/search?q="
                "%EB%B9%84%ED%8A%B8%EC%BD%94%EC%9D%B8%20OR%20%EC%9D%B4%EB%8D%94%EB%A6%AC%EC%9B%80"
                "%20OR%20%EC%86%94%EB%9D%BC%EB%82%98%20OR%20%EB%A6%AC%ED%94%8C%20OR%20%EB%8F%84%EC%A7%80%EC%BD%94%EC%9D%B8"
                "%20OR%20%EC%95%94%ED%98%B8%ED%99%94%ED%8F%90%20OR%20%EC%BD%94%EC%9D%B8&hl=ko&gl=KR&ceid=KR:ko"),
    },
]

# 접근이 막히는지 매 실행 확인하는 공개 소스 (200 이면 실제 파싱, 막히면 사유만 기록)
PROBE_SOURCES = [
    {"id": "reddit_cryptocurrency", "name": "Reddit r/CryptoCurrency", "type": "social", "kind": "reddit",
     "url": "https://www.reddit.com/r/CryptoCurrency/new.json?limit=100&raw_json=1"},
    {"id": "reddit_bitcoin", "name": "Reddit r/Bitcoin", "type": "social", "kind": "reddit",
     "url": "https://www.reddit.com/r/Bitcoin/new.json?limit=100&raw_json=1"},
    {"id": "reddit_altcoin", "name": "Reddit r/altcoin", "type": "social", "kind": "reddit",
     "url": "https://www.reddit.com/r/altcoin/new.json?limit=100&raw_json=1"},
    {"id": "coinpan", "name": "코인판", "type": "social", "kind": "probe", "url": "https://coinpan.com/"},
    {"id": "cryptocompare", "name": "CryptoCompare 뉴스", "type": "news", "kind": "cryptocompare",
     "url": "https://min-api.cryptocompare.com/data/v2/news/?lang=EN"},
    {"id": "bitcointalk", "name": "BitcoinTalk RSS", "type": "social", "kind": "probe",
     "url": "https://bitcointalk.org/index.php?action=.xml;type=rss2;limit=50"},
]

ST_TRENDING_URL = "https://api.stocktwits.com/api/2/streams/trending.json"
ST_SYMBOL_URL = "https://api.stocktwits.com/api/2/streams/symbol/{sym}.X.json"
CG_TRENDING_URL = "https://api.coingecko.com/api/v3/search/trending"
CG_MARKETS_URL = "https://api.coingecko.com/api/v3/coins/markets"

# ------------------------------------------------------------------ aliases
# 시장 대표 코인의 한글·영문 별칭 (키는 심볼에서 USDT 를 뗀 기본 티커, 1000PEPE 같은 단위 접두 제거 후)
CURATED_ALIASES = {
    "BTC": ["Bitcoin", "비트코인"],
    "ETH": ["Ethereum", "이더리움"],
    "SOL": ["Solana", "솔라나"],
    "XRP": ["Ripple", "리플"],
    "BNB": ["Binance Coin", "바이낸스코인"],
    "DOGE": ["Dogecoin", "도지코인"],
    "ADA": ["Cardano", "카르다노"],
    "TRX": ["Tron", "트론"],
    "LINK": ["Chainlink", "체인링크"],
    "AVAX": ["Avalanche", "아발란체"],
    "LTC": ["Litecoin", "라이트코인"],
    "BCH": ["Bitcoin Cash", "비트코인캐시"],
    "DOT": ["Polkadot", "폴카닷"],
    "UNI": ["Uniswap", "유니스왑"],
    "AAVE": ["Aave", "에이브"],
    "SUI": ["Sui", "수이"],
    "NEAR": ["NEAR Protocol", "니어프로토콜"],
    "APT": ["Aptos", "앱토스"],
    "ARB": ["Arbitrum", "아비트럼"],
    "OP": ["Optimism", "옵티미즘"],
    "ZEC": ["Zcash", "지캐시"],
    "XMR": ["Monero", "모네로"],
    "ETC": ["Ethereum Classic", "이더리움클래식"],
    "XLM": ["Stellar", "스텔라"],
    "ALGO": ["Algorand", "알고랜드"],
    "FIL": ["Filecoin", "파일코인"],
    "VET": ["VeChain", "비체인"],
    "ATOM": ["Cosmos", "코스모스"],
    "ICP": ["Internet Computer", "인터넷컴퓨터"],
    "INJ": ["Injective", "인젝티브"],
    "TIA": ["Celestia", "셀레스티아"],
    "SEI": ["Sei Network"],
    "PEPE": ["Pepe", "페페"],
    "SHIB": ["Shiba Inu", "시바이누"],
    "BONK": ["Bonk"],
    "WIF": ["dogwifhat"],
    "FLOKI": ["Floki", "플로키"],
    "HYPE": ["Hyperliquid", "하이퍼리퀴드"],
    "ENA": ["Ethena", "에테나"],
    "ONDO": ["Ondo Finance", "Ondo"],
    "WLD": ["Worldcoin", "월드코인"],
    "TAO": ["Bittensor", "비트텐서"],
    "RENDER": ["Render Network"],
    "FET": ["Fetch.ai"],
    "JUP": ["Jupiter Exchange"],
    "EIGEN": ["EigenLayer"],
    "PENDLE": ["Pendle"],
    "PYTH": ["Pyth Network"],
    "STRK": ["Starknet", "스타크넷"],
    "ZK": ["zkSync"],
    "TON": ["Toncoin", "톤코인"],
    "TRUMP": ["Trump coin", "OFFICIAL TRUMP"],
    "XTZ": ["Tezos", "테조스"],
    "NEO": ["Neo"],
    "RUNE": ["THORChain"],
    "SUSHI": ["SushiSwap"],
    "CRV": ["Curve Finance"],
    "COMP": ["Compound Finance"],
    "MKR": ["MakerDAO"],
    "SNX": ["Synthetix"],
    "GRT": ["The Graph"],
    "SAND": ["The Sandbox", "샌드박스"],
    "MANA": ["Decentraland", "디센트럴랜드"],
    "AXS": ["Axie Infinity"],
    "CHZ": ["Chiliz", "칠리즈"],
    "BAT": ["Basic Attention Token"],
    "ENS": ["Ethereum Name Service"],
    "LDO": ["Lido DAO"],
    "KSM": ["Kusama", "쿠사마"],
    "EGLD": ["MultiversX"],
    "RVN": ["Ravencoin"],
    "QTUM": ["Qtum"],
    "ONT": ["Ontology"],
    "ZIL": ["Zilliqa"],
    "KAVA": ["Kava"],
    "DYDX": ["dYdX"],
    "APE": ["ApeCoin", "에이프코인"],
    "1INCH": ["1inch"],
    "BABYDOGE": ["Baby Doge Coin"],
    "W": ["Wormhole"],
    "AR": ["Arweave"],
    "STX": ["Stacks"],
    "IMX": ["Immutable X"],
    "THETA": ["Theta Network"],
    "FTM": ["Fantom"],
    "ROSE": ["Oasis Network"],
    "MINA": ["Mina Protocol"],
    "LRC": ["Loopring"],
    "YFI": ["yearn.finance"],
    "HOT": ["Holo"],
    "STORJ": ["Storj"],
    "GALA": ["Gala Games"],
    "MANTA": ["Manta Network"],
    "JTO": ["Jito"],
    "WOO": ["WOO Network"],
    "BLUR": ["Blur NFT"],
    "GMX": ["GMX"],
    "ZRO": ["LayerZero"],
    "MORPHO": ["Morpho"],
    "HNT": ["Helium"],
    "ORDI": ["ORDI"],
    "SATS": ["SATS"],
    "RATS": ["Rats"],
    "NOT": ["Notcoin"],
    "CATI": ["Catizen"],
    "HMSTR": ["Hamster Kombat"],
    "TURBO": ["Turbo"],
    "MEW": ["cat in a dogs world"],
    "POPCAT": ["Popcat"],
    "NEIRO": ["Neiro"],
    "BOME": ["Book of Meme"],
    "MEME": ["Memecoin"],
    "THE": ["Thena"],
    "COW": ["CoW Protocol"],
    "SAFE": ["Safe coin"],
    "INIT": ["Initia"],
    "LAYER": ["Solayer"],
    "KAITO": ["Kaito"],
    "BERA": ["Berachain"],
    "IP": ["Story Protocol"],
    "SOPH": ["Sophon"],
    "EIGENLAYER": ["EigenLayer"],
    "PUMP": ["Pump.fun"],
    "LINEA": ["Linea"],
    "ASTER": ["Aster"],
    "XPL": ["Plasma"],
    "AVNT": ["Avantis"],
    "2Z": ["DoubleZero"],
    "0G": ["0G Labs"],
    "BARD": ["Lombard"],
    "HUMA": ["Huma Finance"],
    "PROVE": ["Succinct"],
    "ERA": ["Caldera"],
    "TREE": ["Treehouse"],
    "SPK": ["Spark"],
    "RESOLV": ["Resolv"],
    "HAEDAL": ["Haedal"],
    "SHELL": ["SHELL"],
    "BMT": ["Bubblemaps"],
    "EPIC": ["Epic Cash"],
    "RED": ["RedStone"],
    "PARTI": ["Particle Network"],
    "NIL": ["Nillion"],
    "BABY": ["Babylon"],
    "GPS": ["GoPlus Security"],
    "WCT": ["WalletConnect"],
    "KERNEL": ["KernelDAO"],
    "S": ["Sonic"],
    "T": ["Threshold"],
    "OSMO": ["Osmosis"],
    "AKT": ["Akash Network"],
    "ARIA": ["AriaAI"],
    "IRYS": ["Irys"],
}

# 대문자 티커 토큰 매칭에서 제외할 일반 단어 (뉴스 제목의 약어와 충돌 방지)
TICKER_STOPWORDS = {
    "AI", "API", "ALL", "ANY", "ARE", "ATH", "ATL", "AT", "AND", "AS", "BY", "BE", "BUY", "CEO", "CFO",
    "CPI", "DAO", "DEX", "CEX", "DO", "DOJ", "DYOR", "ETF", "FED", "FOMC", "FOR", "FUD", "GDP", "GET",
    "GO", "HAS", "HAD", "HE", "HER", "HIM", "HIS", "HOLD", "HOW", "IF", "IN", "IPO", "IS", "IT", "IRS",
    "KYC", "LONG", "MACD", "ME", "MY", "NFT", "NO", "NOT", "NOW", "OF", "OI", "OLD", "ON", "ONE", "OR",
    "OUR", "OUT", "OWN", "PAY", "PRO", "PUT", "RSI", "SAY", "SEC", "SEE", "SELL", "SET", "SHE", "SHORT",
    "SO", "THE", "TO", "TOO", "TOP", "TVL", "TWO", "UP", "USD", "USDC", "USDT", "USE", "USA", "WAY",
    "WE", "WHO", "WHY", "YES", "YET", "YOU", "L1", "L2", "AIR", "A", "C", "G", "S", "T", "W", "B", "F",
    "H", "M", "Q", "K", "O", "R", "U", "V", "X", "Y", "Z", "L", "E", "N", "I", "J", "P", "D", "DATA",
    "GAS", "PUMP", "POWER", "RIVER", "FIGHT", "BILL", "CHIP", "BASE", "EDGE", "STAR", "NEW", "NEXT",
    "OPEN", "HIGH", "LOW", "WIN", "HOT", "RED", "BLUE", "GREEN", "MOON", "SUN", "SKY", "SEA", "ART",
    "BIT", "BOX", "CAP", "CAR", "DAY", "ERA", "EYE", "FAN", "FLY", "FOX", "GEM", "GOD", "ICE", "JOY",
    "KEY", "LAB", "LAW", "MAN", "MAP", "MAX", "NET", "OIL", "PET", "RAY", "RUN", "SIR", "SON", "TAX",
    "TEA", "TOY", "TRY", "VAN", "WAR", "WEB", "ZERO", "SAFE", "TRUST", "TIME", "GOLD", "SILVER",
    "WORLD", "MAGIC", "SEASON", "STORY", "MOVIE", "FUN", "GAME", "PLAY", "SWAP", "BANK", "COIN",
    "MONEY", "LOVE", "SAND", "NEAR", "LINK", "ATOM", "DOT", "MASK", "WAVE", "FARM", "BABY", "SHELL",
    "GENIUS", "LUCKY", "HERO", "KING", "QUEEN", "CAT", "DOG", "CASH", "RICH", "SMART", "LIFE", "WORK",
    "FREE", "REAL", "GOOD", "BEST", "FAST", "PRIME", "FIRST", "ALPHA", "BETA", "DELTA", "SIGMA",
    "OMEGA", "CORE", "MAIN", "META", "HYPER", "SUPER", "ULTRA", "MEGA", "MICRO", "MINI", "PLUS",
    "NOVA", "LUNA", "SOLAR", "ORBIT", "SPACE", "EARTH", "MARS", "VENUS", "JUPITER", "TITAN", "ATLAS",
    "APEX", "PEAK", "SUMMIT", "ORIGIN", "SOURCE", "CODE", "BYTE", "CHAIN", "BLOCK", "NODE", "CLOUD",
    "DEEP", "DARK", "LIGHT", "BRIGHT", "WHITE", "BLACK", "IRON", "STEEL", "STONE", "ROCK", "FIRE",
    "FLAME", "WATER", "WIND", "STORM", "THUNDER", "FLASH", "SPARK", "PULSE", "BEAT", "SOUND", "VOICE",
    "WORD", "TEXT", "NOTE", "BOOK", "PAGE", "LINE", "POINT", "PATH", "ROAD", "GATE", "DOOR", "HOME",
    "HOUSE", "CITY", "TOWN", "LAND", "ISLAND", "MOUNT", "HILL", "LAKE", "OCEAN", "BEACH", "FOREST",
    "TREE", "FLOWER", "LEAF", "SEED", "ROOT", "FRUIT", "APPLE", "PEACH", "ORANGE", "LEMON", "BERRY",
    "MELON", "CORN", "BEAN", "RICE", "CAKE", "COOKIE", "CANDY", "HONEY", "SUGAR", "SALT", "MILK",
    "COFFEE", "WINE", "BEER", "FOOD", "MEAL", "DISH", "BOWL", "CUP", "PLATE", "SPOON", "FORK", "KNIFE",
}

# 단일 단어지만 일반 명사와 겹쳐 오탐 위험이 큰 이름은 별칭에서 제외
GENERIC_NAME_WORDS = {
    "dash", "flow", "blur", "gala", "mask", "waves", "solar", "render", "compound", "curve", "reserve",
    "stacks", "immutable", "mina", "ankr", "band", "holo", "bella", "trust", "safe", "time", "gold",
    "silver", "world", "magic", "season", "story", "movie", "fun", "game", "play", "swap", "bank",
    "coin", "money", "love", "star", "data", "edge", "power", "river", "pump", "fight", "bill", "chip",
    "base", "sand", "near", "link", "atom", "dot", "wave", "farm", "baby", "shell", "genius", "lucky",
    "hero", "king", "queen", "cat", "dog", "cash", "rich", "smart", "life", "work", "free", "real",
    "good", "best", "fast", "prime", "first", "alpha", "beta", "delta", "gamma", "sigma", "omega",
    "core", "main", "meta", "hyper", "super", "ultra", "mega", "micro", "mini", "plus", "nova", "luna",
    "orbit", "space", "earth", "mars", "venus", "jupiter", "titan", "atlas", "apex", "peak", "summit",
    "origin", "source", "code", "byte", "chain", "block", "node", "net", "network", "cloud", "deep",
    "dark", "light", "bright", "white", "black", "iron", "steel", "stone", "rock", "fire", "flame",
    "water", "wind", "storm", "thunder", "flash", "spark", "pulse", "beat", "sound", "voice", "word",
    "text", "note", "book", "page", "line", "point", "path", "road", "gate", "door", "home", "house",
    "city", "town", "land", "island", "lake", "ocean", "beach", "forest", "tree", "flower", "leaf",
    "seed", "root", "fruit", "apple", "peach", "orange", "lemon", "berry", "melon", "corn", "bean",
    "rice", "cake", "cookie", "candy", "honey", "sugar", "salt", "milk", "coffee", "wine", "beer",
    "food", "meal", "one", "all", "top", "new", "next", "open", "high", "low", "win", "hot", "red",
    "blue", "green", "moon", "sun", "sky", "sea", "air", "gas", "art", "bit", "box", "cap", "car",
    "day", "era", "eye", "fan", "fly", "fox", "gem", "god", "ice", "joy", "key", "lab", "law", "man",
    "map", "max", "oil", "own", "pay", "pet", "pro", "ray", "run", "say", "set", "sir", "son", "tax",
    "tea", "toy", "try", "use", "van", "war", "way", "web", "yes", "yet", "zero", "not", "the", "for",
    "and", "you", "why", "how", "who", "what", "when", "with", "from", "this", "that", "have", "will",
    "been", "were", "they", "them", "then", "than", "into", "over", "after", "before", "more", "most",
    "some", "such", "only", "also", "just", "very", "much", "many", "make", "made", "like", "know",
    "take", "come", "could", "would", "should", "about", "there", "their", "other", "which", "while",
    "where", "still", "being", "every", "never", "under", "again", "first", "last", "long", "short",
    "buy", "sell", "hold", "bull", "bear", "rise", "fall", "falls", "falling", "drop", "drops", "surge",
    "surges", "jump", "jumps", "soar", "soars", "crash", "crashes", "rally", "rallies", "gain", "gains",
    "loss", "losses", "price", "prices", "market", "markets", "trading", "trade", "trader", "traders",
    "today", "week", "month", "year", "daily", "news", "crypto", "token", "tokens", "digital", "asset",
    "assets", "fund", "funds", "global", "report", "reports", "record", "highs", "lows", "million",
    "billion", "trillion", "dollar", "dollars", "euro", "wins", "winners", "moving", "watch", "here",
    "what's", "don't", "can't", "won't", "isn't", "it's", "that's", "there's",
    "momentum", "movement", "quantum", "validator", "validators", "liquidation", "liquidations",
    "funding", "exchange", "exchanges", "wallet", "wallets", "mining", "miner", "miners", "supply",
    "demand", "volume", "chart", "charts", "setup", "breakout", "resistance", "support", "signal",
    "signals", "update", "updates", "launch", "launches", "partner", "partners", "partnership",
    "foundation", "protocol", "platform", "project", "projects", "community", "ecosystem", "airdrop",
    "stake", "staking", "etfs", "futures", "options", "spot", "perpetual",
    "dogs", "sign", "surge", "rally", "pump", "dump", "whale", "whales", "chart",
}

# .X 접미사 없이 $티커 캐시태그를 인정할 메이저 티커 (주식·ETF 티커와 겹쳐 오탐 위험이 큰 것 제외)
CASH_MAJORS = {
    "BTC", "ETH", "SOL", "XRP", "DOGE", "ADA", "BNB", "TRX", "LINK", "AVAX", "LTC", "BCH",
    "DOT", "UNI", "AAVE", "SUI", "APT", "ARB", "OP", "ZEC", "XMR", "ETC", "XLM", "ALGO",
    "FIL", "VET", "ATOM", "ICP", "INJ", "TIA", "SEI", "PEPE", "SHIB", "BONK", "WIF", "FLOKI",
    "HYPE", "ENA", "ONDO", "WLD", "TAO", "RENDER", "FET", "JUP", "EIGEN", "PENDLE", "PYTH",
    "STRK", "ZK", "TON", "TRUMP", "NEAR", "GALA", "CHZ", "MANA", "SAND", "AXS", "CRV", "MKR",
    "SNX", "GRT", "LDO", "KSM", "EGLD", "RUNE", "SUSHI", "DYDX", "APE", "1INCH",
}

CASHTAG_RE = re.compile(r"\$([A-Za-z][A-Za-z0-9]{0,14})(\.X)?(?![A-Za-z0-9])")
LATIN_TOKEN_RE = re.compile(r"[A-Za-z][A-Za-z0-9]{0,24}")
HANGUL_RE = re.compile(r"[가-힣]{2,}")
TAG_RE = re.compile(r"<[^>]+>")


def _norm_time(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def parse_pub_date(s: str | None) -> datetime | None:
    if not s:
        return None
    s = s.strip()
    try:
        return _norm_time(parsedate_to_datetime(s))
    except Exception:
        pass
    try:
        return _norm_time(datetime.fromisoformat(s.replace("Z", "+00:00")))
    except Exception:
        return None


def clean_text(s: str | None, limit: int = 280) -> str:
    if not s:
        return ""
    s = html.unescape(TAG_RE.sub(" ", s))
    s = re.sub(r"\s+", " ", s).strip()
    return s[:limit].rstrip()


def iso_utc(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


# ------------------------------------------------------------------ matcher
def strip_unit_prefix(base: str) -> str:
    """1000PEPE → PEPE, 1MBABYDOGE → BABYDOGE, 1000000MOG → MOG 같은 단위 접두 제거."""
    m = re.match(r"^(?:1000000|100000|10000|1000|1M|10M)([A-Z][A-Z0-9]*)$", base.upper())
    return m.group(1) if m else base


def is_ascii_ticker(s: str) -> bool:
    return bool(re.fullmatch(r"[A-Z0-9]{2,15}", s))


class Matcher:
    def __init__(self, symbols: list[str], top_tickers: set[str]):
        self.symbols = set(symbols)
        self.base_to_symbol: dict[str, str] = {}
        self.ticker_map: dict[str, str] = {}
        for sym in symbols:
            base = sym[:-4] if sym.endswith("USDT") else sym
            self.base_to_symbol[base] = sym
        for base, sym in self.base_to_symbol.items():
            if is_ascii_ticker(base.upper()):
                self.ticker_map.setdefault(base.upper(), sym)
        for base, sym in self.base_to_symbol.items():
            st = strip_unit_prefix(base)
            if st != base and is_ascii_ticker(st.upper()):
                self.ticker_map.setdefault(st.upper(), sym)

        # 대문자 티커 토큰으로 인정할 집합: 시장 상위(거래대금·OI) 종목 + 주요 티커
        safe = set()
        for t in top_tickers:
            t = t.upper()
            if len(t) >= 3 and is_ascii_ticker(t) and t not in TICKER_STOPWORDS:
                safe.add(t)
        for t in ("BTC", "ETH", "SOL", "XRP", "DOGE", "ADA", "BNB", "TRX", "LINK", "AVAX", "LTC", "BCH",
                  "DOT", "UNI", "AAVE", "SUI", "APT", "ARB", "OP", "ZEC", "XMR", "ETC", "XLM", "ALGO",
                  "FIL", "VET", "ATOM", "ICP", "INJ", "TIA", "SEI", "PEPE", "SHIB", "BONK", "WIF",
                  "FLOKI", "HYPE", "ENA", "ONDO", "WLD", "TAO", "RENDER", "FET", "JUP", "EIGEN",
                  "PENDLE", "PYTH", "STRK", "ZK", "TON", "TRUMP", "XTZ", "NEO", "RUNE", "SUSHI", "CRV",
                  "MKR", "SNX", "GRT", "MANA", "AXS", "CHZ", "BAT", "ENS", "LDO", "KSM", "EGLD", "RVN",
                  "QTUM", "ONT", "ZIL", "KAVA", "DYDX", "APE", "1INCH", "W", "AR", "STX", "IMX",
                  "THETA", "FTM", "ROSE", "MINA", "LRC", "YFI", "STORJ", "MANTA", "JTO", "WOO", "GMX",
                  "ZRO", "MORPHO", "HNT", "ORDI", "SATS", "RATS", "DOGS", "CATI", "HMSTR", "TURBO",
                  "MEW", "POPCAT", "NEIRO", "BOME", "MEME", "COW", "SIGN", "INIT", "KAITO", "BERA",
                  "SOPH", "MOVE", "USUAL", "LINEA", "ASTER", "XPL", "AVNT", "BARD", "HUMA", "PROVE",
                  "ERA", "TREE", "SPK", "RESOLV", "SHELL", "BMT", "EPIC", "RED", "PARTI", "NIL",
                  "BABY", "GPS", "WCT", "KERNEL", "OSMO", "AKT"):
            if t in self.ticker_map and t not in TICKER_STOPWORDS:
                safe.add(t)
        self.safe_tickers = safe
        # .X 없는 캐시태그에 허용할 집합: 유동성 상위(상단 대상) + 메이저 목록
        self.cashtag_safe = {t.upper() for t in top_tickers if len(t) >= 3 and t.upper() not in TICKER_STOPWORDS}
        self.cashtag_safe |= set(CASH_MAJORS)

        # 별칭(코인 이름) — 한글/영문, 여러 단어 이름 우선
        self.alias_to_symbol: dict[str, str] = {}
        self.brand_aliases: set[str] = set()  # 소문자로 쓴 본문에서도 인정할 뚜렷한 브랜드명

        def add_alias(alias: str, sym: str, brand: bool = False):
            alias = alias.strip()
            if not alias:
                return
            key = alias.lower()
            if key in self.alias_to_symbol:
                return
            if re.fullmatch(r"[A-Za-z][A-Za-z0-9 .&'-]*", alias):
                if len(alias.replace(" ", "")) < 4:
                    return
                if alias.lower() in GENERIC_NAME_WORDS and " " not in alias:
                    return
            else:  # 한글
                if len(alias) < 2:
                    return
            self.alias_to_symbol[key] = sym
            if brand and alias.isascii():
                self.brand_aliases.add(key)

        for key, names in CURATED_ALIASES.items():
            sym = self.ticker_map.get(key.upper())
            if not sym:
                continue
            for nm in names:
                add_alias(nm, sym, brand=True)

        # 별칭 길이 내림차순 (긴 이름 먼저 마스킹)
        self.alias_list = sorted(self.alias_to_symbol.items(), key=lambda kv: -len(kv[0]))

        # 한글 별칭은 부분 문자열 검색, 영문 다단어는 구분자 경계 정규식, 영문 단어 하나는 토큰 검색
        self.korean_aliases = [(k, s) for k, s in self.alias_list if not k.isascii()]
        self.multi_aliases = [(k, s) for k, s in self.alias_list if k.isascii() and " " in k]
        self.single_aliases = {k: s for k, s in self.alias_list if k.isascii() and " " not in k}
        self.multi_regex = [
            (re.compile(r"(?<![A-Za-z])" + re.escape(k).replace(r"\ ", r"\s+") + r"(?![A-Za-z])", re.IGNORECASE), k, s)
            for k, s in self.multi_aliases
        ]

    def add_coingecko_names(self, rows: list[tuple[str, str]]):
        """CoinGecko 상위 코인의 (symbol, name)으로 별칭 보강."""
        for csym, name in rows:
            if not name:
                continue
            nm = clean_text(name, 60)
            if not nm or len(nm) > 40:
                continue
            low = nm.lower()
            if any(x in low for x in ("xstock", "tradable", "staked", "wrapped ", " bridged", "usd.", "2x", "3x", "5x")):
                continue
            key = strip_unit_prefix(csym.upper())
            sym = self.ticker_map.get(key) or self.ticker_map.get(csym.upper())
            if not sym:
                continue
            # 자동 이름은 브랜드 성격이 뚜렷한 것만 (2단어 이상이거나 5글자 이상 & 일반어 제외)
            if " " not in nm:
                if len(nm) < 5 or low in GENERIC_NAME_WORDS:
                    continue
            # 이미 같은 별칭이 다른 심볼에 매핑돼 있으면 건드리지 않는다
            if low in self.alias_to_symbol:
                continue
            self.alias_to_symbol[low] = sym
        self.alias_list = sorted(self.alias_to_symbol.items(), key=lambda kv: -len(kv[0]))
        self.korean_aliases = [(k, s) for k, s in self.alias_list if not k.isascii()]
        self.multi_aliases = [(k, s) for k, s in self.alias_list if k.isascii() and " " in k]
        self.single_aliases = {k: s for k, s in self.alias_list if k.isascii() and " " not in k}
        self.multi_regex = [
            (re.compile(r"(?<![A-Za-z])" + re.escape(k).replace(r"\ ", r"\s+") + r"(?![A-Za-z])", re.IGNORECASE), k, s)
            for k, s in self.multi_aliases
        ]

    def match(self, text: str) -> set[str]:
        if not text:
            return set()
        found: set[str] = set()
        work = text

        # 1) $캐시태그 — Stocktwits 는 암호화폐에 $BTC.X 처럼 .X 를 붙인다.
        #    .X 가 없으면 유동성 상위(안전 티커)일 때만 인정해 $SPX·$DIA 같은 주식 ETF 티커와 구분한다.
        for m in CASHTAG_RE.finditer(work):
            key = m.group(1).upper()
            has_x = bool(m.group(2))
            if not has_x and key not in self.cashtag_safe:
                continue
            sym = self.ticker_map.get(key) or self.ticker_map.get(strip_unit_prefix(key))
            if sym:
                found.add(sym)
        work = CASHTAG_RE.sub(lambda m: " " * len(m.group(0)), work)

        # 2) 영문 다단어 이름 (Bitcoin Cash, Shiba Inu ...) — 길이 긴 것부터 마스킹
        for rx, key, sym in self.multi_regex:
            spans = []
            for m in rx.finditer(work):
                txt = m.group(0)
                if txt[0].islower() and key not in self.brand_aliases:
                    continue
                spans.append(m.span())
            if not spans:
                continue
            found.add(sym)
            chars = list(work)
            for a, b in spans:
                for i in range(a, b):
                    chars[i] = " "
            work = "".join(chars)

        # 3) 한글 이름 (부분 문자열, 긴 것부터)
        for key, sym in self.korean_aliases:
            if key in work:
                found.add(sym)
                work = work.replace(key, " " * len(key))

        # 4) 영문 토큰: 이름 별칭 / 대문자 안전 티커
        for m in LATIN_TOKEN_RE.finditer(work):
            tok = m.group(0)
            low = tok.lower()
            sym = self.single_aliases.get(low)
            if sym:
                # 일반 명사·짧은 이름은 첫 글자 대문자이거나 뚜렷한 브랜드명일 때만
                if tok[0].isupper() or low in self.brand_aliases:
                    found.add(sym)
                continue
            up = tok.upper()
            if tok == up and up in self.safe_tickers:
                sym2 = self.ticker_map.get(up)
                if sym2:
                    found.add(sym2)
        return found


# ------------------------------------------------------------------ collectors
def fetch_rss(source: dict, now: datetime, lookback_h: int) -> dict:
    t0 = time.time()
    out = {"id": source["id"], "name": source["name"], "type": "news", "ok": False,
           "items": 0, "recent_items": 0, "error": None, "elapsed_sec": 0.0}
    items: list[dict] = []
    try:
        r = None
        for attempt in range(2):
            r = S.get(source["url"], timeout=25)
            if r.status_code not in (429, 500, 502, 503, 504):
                break
            time.sleep(1.5 + attempt)
        out["http_status"] = r.status_code
        if r.status_code != 200:
            out["error"] = f"HTTP {r.status_code}" + (" (속도 제한)" if r.status_code == 429 else "")
            out["elapsed_sec"] = round(time.time() - t0, 2)
            return {"meta": out, "items": []}
        root = ET.fromstring(r.content)
        raw = root.findall(".//item")
        out["items"] = len(raw)
        cutoff = now - timedelta(hours=lookback_h)
        for it in raw:
            title = clean_text(it.findtext("title"), 240)
            link = (it.findtext("link") or "").strip()
            pub = parse_pub_date(it.findtext("pubDate") or it.findtext("{http://purl.org/dc/elements/1.1/}date"))
            desc = clean_text(it.findtext("description"), 300)
            publisher = clean_text(it.findtext("source"), 40) or source["name"]
            if not title or not pub:
                continue
            if pub < cutoff or pub > now + timedelta(hours=2):
                continue
            items.append({
                "type": "news", "source": source["id"], "source_name": source["name"],
                "publisher": publisher, "title": title, "text": (title + " " + desc).strip(),
                "url": link, "published": pub,
            })
        out["ok"] = True
        out["recent_items"] = len(items)
    except Exception as e:  # noqa: BLE001
        out["error"] = f"{type(e).__name__}: {e}"[:160]
    out["elapsed_sec"] = round(time.time() - t0, 2)
    return {"meta": out, "items": items}


def fetch_probe(source: dict, now: datetime, lookback_h: int) -> dict:
    t0 = time.time()
    out = {"id": source["id"], "name": source["name"], "type": source["type"], "ok": False,
           "items": 0, "recent_items": 0, "error": None, "elapsed_sec": 0.0}
    items: list[dict] = []
    try:
        r = S.get(source["url"], timeout=20)
        out["http_status"] = r.status_code
        if r.status_code != 200:
            out["error"] = f"HTTP {r.status_code} 차단"
            out["elapsed_sec"] = round(time.time() - t0, 2)
            return {"meta": out, "items": []}
        if source["kind"] == "reddit":
            j = r.json()
            children = (((j or {}).get("data") or {}).get("children") or [])
            cutoff = now - timedelta(hours=lookback_h)
            for ch in children:
                d = ch.get("data") or {}
                title = clean_text(d.get("title"), 240)
                created = d.get("created_utc")
                if not title or not created:
                    continue
                pub = datetime.fromtimestamp(float(created), tz=timezone.utc)
                if pub < cutoff:
                    continue
                link = "https://www.reddit.com" + (d.get("permalink") or "")
                items.append({
                    "type": "social", "source": source["id"], "source_name": source["name"],
                    "publisher": "r/" + str(d.get("subreddit") or ""), "title": title,
                    "text": (title + " " + clean_text(d.get("selftext"), 200)).strip(),
                    "url": link, "published": pub, "author": d.get("author"),
                })
            out["ok"] = True
            out["items"] = len(children)
        elif source["kind"] == "cryptocompare":
            j = r.json()
            rows = ((j or {}).get("Data") or [])
            cutoff = now - timedelta(hours=lookback_h)
            for d in rows:
                title = clean_text(d.get("title"), 240)
                ts = d.get("published_on")
                if not title or not ts:
                    continue
                pub = datetime.fromtimestamp(float(ts), tz=timezone.utc)
                if pub < cutoff:
                    continue
                items.append({
                    "type": "news", "source": source["id"], "source_name": source["name"],
                    "publisher": clean_text(d.get("source_info", {}).get("name"), 40) or source["name"],
                    "title": title, "text": (title + " " + clean_text(d.get("body"), 300)).strip(),
                    "url": d.get("url") or "", "published": pub,
                })
            out["ok"] = True
            out["items"] = len(rows)
        else:  # probe-only (코인판·BitcoinTalk) — 200 이어도 본문 파싱은 하지 않는다
            out["ok"] = False
            out["error"] = "HTTP 200 (자동 파싱 미지원 소스 — 건너뜀)"
        out["recent_items"] = len(items)
    except Exception as e:  # noqa: BLE001
        out["error"] = f"{type(e).__name__}: {e}"[:160]
    out["elapsed_sec"] = round(time.time() - t0, 2)
    return {"meta": out, "items": items}


def fetch_coingecko_trending(now: datetime) -> dict:
    t0 = time.time()
    out = {"id": "coingecko_trending", "name": "CoinGecko 트렌딩", "type": "trending", "ok": False,
           "items": 0, "recent_items": 0, "error": None, "elapsed_sec": 0.0}
    rows = []
    try:
        r = S.get(CG_TRENDING_URL, timeout=25, headers={"Accept": "application/json"})
        out["http_status"] = r.status_code
        if r.status_code != 200:
            out["error"] = f"HTTP {r.status_code}"
            out["elapsed_sec"] = round(time.time() - t0, 2)
            return {"meta": out, "trending": [], "names": []}
        j = r.json()
        coins = j.get("coins") or []
        for i, c in enumerate(coins):
            it = c.get("item") or {}
            d = it.get("data") or {}
            pc = ((d.get("price_change_percentage_24h") or {}).get("usd"))
            rows.append({
                "rank": i + 1, "id": it.get("id"), "name": it.get("name"), "cg_symbol": (it.get("symbol") or "").upper(),
                "market_cap_rank": it.get("market_cap_rank"), "price_change_24h": pc,
            })
        out["ok"] = True
        out["items"] = len(rows)
        out["recent_items"] = len(rows)
    except Exception as e:  # noqa: BLE001
        out["error"] = f"{type(e).__name__}: {e}"[:160]
    out["elapsed_sec"] = round(time.time() - t0, 2)
    return {"meta": out, "trending": rows, "names": [(x["cg_symbol"], x["name"]) for x in rows if x["name"]]}


def fetch_coingecko_names() -> list[tuple[str, str]]:
    """CoinGecko 시가총액 상위 250 코인의 (symbol, name) — 별칭 보강용."""
    try:
        r = S.get(CG_MARKETS_URL, timeout=25, headers={"Accept": "application/json"}, params={
            "vs_currency": "usd", "order": "market_cap_desc", "per_page": 250, "page": 1, "sparkline": "false"})
        if r.status_code != 200:
            return []
        return [((c.get("symbol") or "").upper(), c.get("name") or "") for c in r.json()]
    except Exception:  # noqa: BLE001
        return []


def _st_message(m: dict, force_symbol: str | None = None) -> dict | None:
    body = clean_text(m.get("body"), 260)
    created = m.get("created_at")
    if not body or not created:
        return None
    try:
        pub = _norm_time(datetime.fromisoformat(created.replace("Z", "+00:00")))
    except Exception:
        return None
    user = ((m.get("user") or {}).get("username")) or ""
    mid = m.get("id")
    url = f"https://stocktwits.com/{user}/message/{mid}" if user and mid else ""
    return {
        "type": "social", "source": "stocktwits", "source_name": "Stocktwits",
        "publisher": "@" + user if user else "Stocktwits", "title": body, "text": body,
        "url": url, "published": pub, "author": user, "force_symbol": force_symbol,
    }


def fetch_stocktwits_trending(now: datetime, max_pages: int = 60, sleep_s: float = 0.15) -> dict:
    t0 = time.time()
    out = {"id": "stocktwits_trending", "name": "Stocktwits 트렌딩 스트림", "type": "social", "ok": False,
           "items": 0, "recent_items": 0, "error": None, "elapsed_sec": 0.0, "pages": 0,
           "coverage_hours": 0.0}
    cutoff = now - timedelta(hours=24)
    items: list[dict] = []
    max_id = None
    oldest = None
    try:
        for page in range(max_pages):
            params = {"limit": 30}
            if max_id:
                params["max"] = max_id
            r = S.get(ST_TRENDING_URL, params=params, timeout=20)
            if r.status_code != 200:
                if page == 0:
                    out["error"] = f"HTTP {r.status_code}"
                    out["http_status"] = r.status_code
                    break
                break
            j = r.json()
            msgs = j.get("messages") or []
            if not msgs:
                break
            out["pages"] = page + 1
            out["items"] = out.get("items", 0) + len(msgs)
            for m in msgs:
                it = _st_message(m)
                if not it:
                    continue
                oldest = it["published"]
                if it["published"] >= cutoff:
                    items.append(it)
            if oldest and oldest < cutoff:
                break
            cur = j.get("cursor") or {}
            if not cur.get("more") or not cur.get("max"):
                break
            max_id = cur["max"]
            time.sleep(sleep_s)
        out["ok"] = out["pages"] > 0
        out["recent_items"] = len(items)
        if oldest:
            out["coverage_hours"] = round(min(24.0, (now - oldest).total_seconds() / 3600), 2)
        out["http_status"] = 200
    except Exception as e:  # noqa: BLE001
        out["error"] = f"{type(e).__name__}: {e}"[:160]
    out["elapsed_sec"] = round(time.time() - t0, 2)
    return {"meta": out, "items": items}


def fetch_stocktwits_symbol(sym: str, st_ticker: str, now: datetime, max_pages: int,
                            sleep_s: float = 0.15) -> dict:
    t0 = time.time()
    out = {"id": f"stocktwits_{st_ticker}", "name": f"Stocktwits ${st_ticker}.X", "type": "social",
           "ok": False, "items": 0, "recent_items": 0, "error": None, "elapsed_sec": 0.0,
           "pages": 0, "capped": False, "coverage_hours": 24.0, "symbol": sym}
    cutoff = now - timedelta(hours=24)
    items: list[dict] = []
    max_id = None
    oldest = None
    try:
        for page in range(max_pages):
            params = {"limit": 30}
            if max_id:
                params["max"] = max_id
            r = S.get(ST_SYMBOL_URL.format(sym=st_ticker), params=params, timeout=20)
            out["http_status"] = r.status_code
            if r.status_code == 404:
                out["error"] = "HTTP 404 (스트림 없음)"
                out["elapsed_sec"] = round(time.time() - t0, 2)
                return {"meta": out, "items": []}
            if r.status_code != 200:
                out["error"] = f"HTTP {r.status_code}"
                break
            j = r.json()
            msgs = j.get("messages") or []
            if not msgs:
                break
            out["pages"] = page + 1
            out["items"] = out.get("items", 0) + len(msgs)
            for m in msgs:
                it = _st_message(m, force_symbol=sym)
                if not it:
                    continue
                oldest = it["published"]
                if it["published"] >= cutoff:
                    items.append(it)
            if oldest and oldest < cutoff:
                break
            cur = j.get("cursor") or {}
            if not cur.get("more") or not cur.get("max"):
                break
            max_id = cur["max"]
            time.sleep(sleep_s)
        out["ok"] = out["pages"] > 0
        out["recent_items"] = len(items)
        if oldest:
            cov = (now - oldest).total_seconds() / 3600
            out["coverage_hours"] = round(min(24.0, cov), 2)
            out["capped"] = cov < 24.0
        else:
            out["capped"] = False
    except Exception as e:  # noqa: BLE001
        out["error"] = f"{type(e).__name__}: {e}"[:160]
    out["elapsed_sec"] = round(time.time() - t0, 2)
    return {"meta": out, "items": items}


# ------------------------------------------------------------------ main
def main() -> int:
    ap = argparse.ArgumentParser(description="MX 옵저빙 소셜·뉴스 언급 수집기")
    ap.add_argument("--market", default="data/market.json", help="바이낸스 종목 목록이 담긴 market.json")
    ap.add_argument("--out", default="data/social.json", help="결과 JSON 경로")
    ap.add_argument("--hours", type=int, default=24, help="언급 집계 창(시간)")
    ap.add_argument("--recent-hours", type=int, default=6, help="급증 비교 최근 창(시간)")
    ap.add_argument("--lookback-hours", type=int, default=72, help="RSS 수집 되돌아보기(시간)")
    ap.add_argument("--st-top-oi", type=int, default=20, help="Stocktwits 종목 스트림 대상: OI 상위 N")
    ap.add_argument("--st-top-vol", type=int, default=15, help="Stocktwits 종목 스트림 대상: 거래대금 상위 N")
    ap.add_argument("--st-pages", type=int, default=6, help="종목 스트림 기본 최대 페이지(30개/페이지)")
    ap.add_argument("--st-pages-heavy", type=int, default=44, help="BTC·ETH 등 초고빈도 종목 최대 페이지")
    ap.add_argument("--st-trending-pages", type=int, default=60, help="Stocktwits 트렌딩 스트림 최대 페이지")
    ap.add_argument("--no-symbol-streams", action="store_true", help="Stocktwits 종목별 스트림 생략")
    ap.add_argument("--sleep", type=float, default=0.15, help="Stocktwits 요청 간 간격(초)")
    args = ap.parse_args()

    t0 = time.time()
    now = datetime.now(timezone.utc)

    # 1) 시장 종목군
    with open(args.market, encoding="utf-8") as f:
        market = json.load(f)
    mrows = [r for r in market.get("symbols", []) if r.get("symbol")]
    symbols = [r["symbol"] for r in mrows]
    if not symbols:
        raise SystemExit("market.json 에 symbols 가 없습니다")

    top_oi = sorted(mrows, key=lambda r: -(r.get("oi_usd") or 0))[: args.st_top_oi]
    top_vol = sorted(mrows, key=lambda r: -(r.get("vol_usd") or 0))[: args.st_top_vol]
    top_tickers = {strip_unit_prefix(r["symbol"][:-4]).upper() for r in (top_oi + top_vol)}
    top_tickers |= {r["symbol"][:-4].upper() for r in (top_oi + top_vol)}

    # 2) 별칭(이름) 사전
    cg_names = fetch_coingecko_names()
    matcher = Matcher(symbols, top_tickers)
    matcher.add_coingecko_names(cg_names)

    # 3) 소스 병렬 수집: RSS 피드 + 차단 확인 + CoinGecko 트렌딩
    sources_meta: list[dict] = []
    all_items: list[dict] = []
    trending_rows: list[dict] = []
    trending_names: list[tuple[str, str]] = []
    with ThreadPoolExecutor(max_workers=6) as pool:
        futs = []
        for feed in NEWS_FEEDS:
            futs.append(pool.submit(fetch_rss, feed, now, args.lookback_hours))
        for pr in PROBE_SOURCES:
            futs.append(pool.submit(fetch_probe, pr, now, args.lookback_hours))
        futs.append(pool.submit(fetch_coingecko_trending, now))
        for fut in as_completed(futs):
            try:
                res = fut.result()
            except Exception as e:  # noqa: BLE001
                print(f"[warn] source task failed: {e}", file=sys.stderr)
                continue
            sources_meta.append(res["meta"])
            all_items.extend(res.get("items", []))
            if res.get("trending"):
                trending_rows = res["trending"]
            if res.get("names"):
                trending_names.extend(res["names"])
    if trending_names:
        matcher.add_coingecko_names(trending_names)

    # 4) Stocktwits 스트림 (순차, 예의 있게)
    st = fetch_stocktwits_trending(now, max_pages=args.st_trending_pages, sleep_s=args.sleep)
    sources_meta.append(st["meta"])
    all_items.extend(st["items"])

    # 5) Stocktwits 종목 스트림 대상: OI 상위 + 거래대금 상위 + CoinGecko 트렌딩 매칭 종목
    st_symbol_meta: list[dict] = []
    if not args.no_symbol_streams:
        targets: list[str] = []
        seen = set()
        for r in top_oi + top_vol:
            if r["symbol"] not in seen:
                seen.add(r["symbol"]); targets.append(r["symbol"])
        trending_syms = []
        for tr in trending_rows:
            key = strip_unit_prefix((tr.get("cg_symbol") or "").upper())
            sym = matcher.ticker_map.get(key) or matcher.ticker_map.get((tr.get("cg_symbol") or "").upper())
            if sym and sym not in seen:
                seen.add(sym); targets.append(sym); trending_syms.append(sym)
        heavy = {"BTCUSDT", "ETHUSDT"}
        n_req_est = 0
        for sym in targets:
            base = strip_unit_prefix(sym[:-4]).upper()
            if not is_ascii_ticker(base) or base in TICKER_STOPWORDS:
                continue
            pages = args.st_pages_heavy if sym in heavy else args.st_pages
            res = fetch_stocktwits_symbol(sym, base, now, max_pages=pages, sleep_s=args.sleep)
            st_symbol_meta.append(res["meta"])
            all_items.extend(res["items"])
            n_req_est += res["meta"].get("pages", 0)
            time.sleep(args.sleep)
        # 종목 스트림은 소스 목록에 요약 1줄로 합친다 (개별 종목 40줄은 과하므로)
        ok_cnt = sum(1 for m in st_symbol_meta if m["ok"])
        fail_cnt = sum(1 for m in st_symbol_meta if not m["ok"])
        sources_meta.append({
            "id": "stocktwits_symbols", "name": f"Stocktwits 종목 스트림 ({len(st_symbol_meta)}종목)",
            "type": "social", "ok": ok_cnt > 0, "items": sum(m["items"] for m in st_symbol_meta),
            "recent_items": sum(m["recent_items"] for m in st_symbol_meta),
            "error": None if ok_cnt else "모든 종목 스트림 실패",
            "elapsed_sec": round(sum(m["elapsed_sec"] for m in st_symbol_meta), 2),
            "streams_ok": ok_cnt, "streams_failed": fail_cnt,
            "streams_404": [m["name"] for m in st_symbol_meta if m.get("error") and "404" in m["error"]],
        })
        print(f"[info] Stocktwits symbol streams: {ok_cnt} ok / {fail_cnt} failed / {n_req_est} pages",
              file=sys.stderr)
    else:
        st_symbol_meta = []

    # 6) 매칭·집계
    cutoff_window = now - timedelta(hours=args.hours)
    cutoff_recent = now - timedelta(hours=args.recent_hours)

    # 커버리지 제한(스트림 페이지 상한) 종목
    coverage_cap: dict[str, float] = {}
    for m in st_symbol_meta:
        if m.get("ok") and m.get("capped"):
            sym = m.get("symbol")
            cov = float(m.get("coverage_hours") or 0)
            if sym:
                coverage_cap[sym] = max(coverage_cap.get(sym, 24.0), cov) if sym in coverage_cap else cov

    # 중복 기사 방지: (제목 정규화) 기준으로 뉴스 1건만
    def title_key(it: dict) -> str:
        t = re.sub(r"[^0-9a-z가-힣]+", "", it["title"].lower())
        return t[:80]

    deduped: list[dict] = []
    seen_news = set()
    social_index: dict[str, dict] = {}
    news_count = 0
    for it in all_items:
        if it["type"] == "news":
            if it["source"] == "gnews_en" or it["source"] == "gnews_kr":
                # Google News 제목의 " - 언론사" 꼬리를 떼고 중복 판정
                core = re.sub(r"\s-\s[^-]+$", "", it["title"])
                key = re.sub(r"[^0-9a-z가-힣]+", "", core.lower())[:80]
            else:
                key = title_key(it)
            if key in seen_news:
                continue
            seen_news.add(key)
            news_count += 1
            deduped.append(it)
        else:
            # 같은 소셜 글(예: 트렌딩 스트림과 종목 스트림에 동시 등장)은 한 번만 센다
            skey = it.get("url") or "|".join([it["source"], it["title"], iso_utc(it["published"])])
            fs = it.get("force_symbol")
            if skey in social_index:
                if fs:
                    social_index[skey]["force_symbols"].add(fs)
                continue
            it = dict(it)
            it["force_symbols"] = {fs} if fs else set()
            social_index[skey] = it
            deduped.append(it)

    per_coin: dict[str, dict] = {}

    def coin_bucket(sym: str) -> dict:
        b = per_coin.get(sym)
        if b is None:
            b = {"symbol": sym, "mentions_24h": 0, "mentions_6h": 0, "news_24h": 0, "social_24h": 0,
                 "items": [], "last_seen": None}
            per_coin[sym] = b
        return b

    matched_items = 0
    for it in deduped:
        syms = matcher.match(it.get("text") or it.get("title") or "")
        if it.get("force_symbols"):
            # 종목 스트림에서 가져온 글은 그 종목 언급으로 확정해서 센다
            syms = set(syms) | it["force_symbols"]
        if not syms:
            continue
        pub = it["published"]
        if pub < cutoff_window:
            continue
        matched_items += 1
        in_recent = pub >= cutoff_recent
        for sym in syms:
            b = coin_bucket(sym)
            b["mentions_24h"] += 1
            if in_recent:
                b["mentions_6h"] += 1
            if it["type"] == "news":
                b["news_24h"] += 1
            else:
                b["social_24h"] += 1
            if b["last_seen"] is None or pub > b["last_seen"]:
                b["last_seen"] = pub
            b["items"].append(it)

    # CoinGecko 트렌딩 → 심볼 매칭
    trending_by_sym: dict[str, dict] = {}
    for tr in trending_rows:
        key = strip_unit_prefix((tr.get("cg_symbol") or "").upper())
        sym = matcher.ticker_map.get(key) or matcher.ticker_map.get((tr.get("cg_symbol") or "").upper())
        if sym and sym not in trending_by_sym:
            trending_by_sym[sym] = {
                "rank": tr["rank"], "name": tr.get("name"), "cg_symbol": tr.get("cg_symbol"),
                "market_cap_rank": tr.get("market_cap_rank"), "price_change_24h": tr.get("price_change_24h"),
                "url": f"https://www.coingecko.com/en/coins/{tr.get('id')}" if tr.get("id") else "",
            }
            coin_bucket(sym)  # 트렌딩만이고 언급 0이어도 목록에 포함

    # 직전 스냅샷(있으면)과 비교
    prev_mentions: dict[str, int] = {}
    prev_generated_at = None
    try:
        if os.path.exists(args.out):
            with open(args.out, encoding="utf-8") as f:
                prev = json.load(f)
            prev_generated_at = prev.get("generated_at")
            for c in prev.get("coins", []):
                if c.get("symbol") and isinstance(c.get("mentions_24h"), int):
                    prev_mentions[c["symbol"]] = c["mentions_24h"]
    except Exception:  # noqa: BLE001
        prev_mentions = {}

    # 7) 점수 계산
    smooth = 0.2  # 언급/시간 평활화
    coins_out: list[dict] = []
    for sym, b in per_coin.items():
        recent_h = args.recent_hours
        cov = coverage_cap.get(sym, float(args.hours))
        cov = max(min(cov, float(args.hours)), float(recent_h) + 1.0)
        baseline_h = max(cov - recent_h, 1.0)
        prev_n = b["mentions_24h"] - b["mentions_6h"]
        recent_rate = b["mentions_6h"] / recent_h
        baseline_rate = prev_n / baseline_h
        surge = (recent_rate + smooth) / (baseline_rate + smooth)
        tr = trending_by_sym.get(sym)
        tr_bonus = (16 - tr["rank"]) * 1.5 if tr else 0.0
        if b["mentions_24h"] > 0:
            # 최근 속도(급증 배수) × 언급 규모 가중치 + 트렌딩 보너스
            score = surge * math.log2(2 + b["mentions_24h"]) * 10.0 + tr_bonus
        else:
            # 언급 0건인데 CoinGecko 트렌딩에만 올라온 종목 — 실제 언급 종목들 아래에만 둔다
            score = (16 - tr["rank"]) * 0.9 if tr else 0.0

        items_sorted = sorted(b["items"], key=lambda x: x["published"], reverse=True)
        # 같은 제목/링크 중복 제거 후 최근 5건
        seen_keys = set()
        items_out = []
        for it in items_sorted:
            k = it.get("url") or it["title"]
            if k in seen_keys:
                continue
            seen_keys.add(k)
            items_out.append({
                "type": it["type"], "source": it["source"], "source_name": it["source_name"],
                "publisher": it.get("publisher"), "title": it["title"], "url": it.get("url"),
                "published_at": iso_utc(it["published"]), "author": it.get("author"),
            })
            if len(items_out) >= 5:
                break

        d_prev = (b["mentions_24h"] - prev_mentions[sym]) if sym in prev_mentions else None
        coins_out.append({
            "symbol": sym, "base": sym[:-4] if sym.endswith("USDT") else sym,
            "mentions_24h": b["mentions_24h"], "mentions_6h": b["mentions_6h"],
            "mentions_prev": prev_n,
            "news_24h": b["news_24h"], "social_24h": b["social_24h"],
            "coverage_hours": round(cov, 1), "capped": sym in coverage_cap,
            "recent_rate": round(recent_rate, 3), "baseline_rate": round(baseline_rate, 3),
            "surge": round(surge, 2) if b["mentions_24h"] > 0 else None, "score": round(score, 1),
            "trending_rank": tr["rank"] if tr else None,
            "trending": tr if tr else None,
            "prev_mentions_24h": prev_mentions.get(sym),
            "delta_prev": d_prev,
            "last_seen": iso_utc(b["last_seen"]) if b["last_seen"] else None,
            "items": items_out,
        })
    coins_out.sort(key=lambda c: (-c["score"], -c["mentions_24h"], c["symbol"].lower()))

    # 트렌딩 목록(시장 유니버스 기준)
    trending_out = []
    for tr in trending_rows:
        key = strip_unit_prefix((tr.get("cg_symbol") or "").upper())
        sym = matcher.ticker_map.get(key) or matcher.ticker_map.get((tr.get("cg_symbol") or "").upper())
        trending_out.append({
            "rank": tr["rank"], "symbol": sym, "base": (sym[:-4] if sym else None),
            "name": tr.get("name"), "cg_symbol": tr.get("cg_symbol"),
            "market_cap_rank": tr.get("market_cap_rank"),
            "price_change_24h": tr.get("price_change_24h"),
            "url": f"https://www.coingecko.com/en/coins/{tr.get('id')}" if tr.get("id") else "",
            "in_universe": bool(sym),
        })

    # 소스 정렬: 성공한 뉴스 → 소셜 → 트렌딩 → 실패
    order_type = {"news": 0, "social": 1, "trending": 2}
    sources_meta.sort(key=lambda s: (0 if s["ok"] else 1, order_type.get(s["type"], 9), s["id"]))

    ok_sources = [s for s in sources_meta if s["ok"]]
    fail_sources = [s for s in sources_meta if not s["ok"]]
    with_mentions = [c for c in coins_out if c["mentions_24h"] > 0]

    elapsed = round(time.time() - t0, 2)
    out = {
        "generated_at": datetime.now(KST).isoformat(timespec="seconds"),
        "generated_at_utc": iso_utc(now),
        "generated_epoch": int(now.timestamp()),
        "market_scan_time": market.get("scan_time"),
        "window_hours": args.hours,
        "recent_hours": args.recent_hours,
        "method": ("공개 뉴스 RSS·Stocktwits 스트림·Google News 의 제목/본문에서 코인 이름·티커·$캐시태그를 "
                   "바이낸스 USDT-M 무기한 종목과 매칭. 급증 배수 = (최근 6시간 시간당 언급 + 0.2) ÷ "
                   "(그 이전 시간당 언급 + 0.2), 점수 = 급증 배수 × log2(2+24h 언급) × 10 "
                   "+ CoinGecko 트렌딩 보너스(순위별 최대 22.5)."),
        "prev_generated_at": prev_generated_at,
        "sources": sources_meta,
        "stats": {
            "universe": len(symbols),
            "sources_total": len(sources_meta), "sources_ok": len(ok_sources), "sources_failed": len(fail_sources),
            "items_collected": len(all_items), "items_deduped": len(deduped),
            "items_news": news_count, "items_matched_24h": matched_items,
            "coins_matched": len(coins_out), "coins_with_mentions": len(with_mentions),
            "trending_matched": sum(1 for t in trending_out if t["in_universe"]),
            "elapsed_sec": elapsed,
        },
        "trending": trending_out,
        "coins": coins_out,
    }

    out_path = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    tmp = out_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, out_path)

    st_out = out["stats"]
    print(f"[done] 소스 {st_out['sources_ok']}/{st_out['sources_total']} 성공 · "
          f"수집 {st_out['items_collected']}건(뉴스 {st_out['items_news']}) · 24h 매칭 {st_out['items_matched_24h']}건 · "
          f"코인 {st_out['coins_with_mentions']}종목(트렌딩 포함 {st_out['coins_matched']}) · {elapsed}s",
          file=sys.stderr)
    print(f"[done] 실패/차단 소스: " + ", ".join(f"{s['id']}({s['error']})" for s in fail_sources), file=sys.stderr)
    print(f"[done] {out_path} ({os.path.getsize(out_path)/1024:.0f} KB)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
