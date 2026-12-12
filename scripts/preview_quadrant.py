#!/usr/bin/env python3
"""
data/market.json → 4분면 산점도 PNG 미리보기.
  python3 scripts/preview_quadrant.py [--in data/market.json] [--out data/quadrant_preview.png]
"""
from __future__ import annotations

import argparse
import json
import os

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib import font_manager  # noqa: E402

COLORS = {
    "long_buildup": "#e8453c",     # 롱 쌓임
    "short_buildup": "#2f6fd0",    # 숏 쌓임
    "long_liquidation": "#8a8f98",  # 롱 청산
    "short_covering": "#18a058",   # 숏 청산
}
LABELS = {
    "long_buildup": "롱 쌓임 (가격↑ OI↑)",
    "short_buildup": "숏 쌓임 (가격↓ OI↑)",
    "long_liquidation": "롱 청산 (가격↓ OI↓)",
    "short_covering": "숏 청산 (가격↑ OI↓)",
}


def pick_font():
    for name in ("NanumGothic", "Noto Sans CJK KR", "Noto Sans KR", "Malgun Gothic",
                 "AppleGothic", "DejaVu Sans"):
        if any(name.lower() in f.name.lower() for f in font_manager.fontManager.ttflist):
            return name
    return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="src", default="data/market.json")
    ap.add_argument("--out", default="data/quadrant_preview.png")
    ap.add_argument("--clip", type=float, default=40.0, help="축 표시 범위 ±%")
    args = ap.parse_args()

    d = json.load(open(args.src, encoding="utf-8"))
    rows = [r for r in d["symbols"] if r.get("pc") is not None and r.get("o24") is not None]

    font = pick_font()
    if font:
        plt.rcParams["font.family"] = font
    plt.rcParams["axes.unicode_minus"] = False

    fig, ax = plt.subplots(figsize=(11, 8), dpi=150)
    ax.axhline(0, color="#444", lw=0.8)
    ax.axvline(0, color="#444", lw=0.8)
    ax.set_xlim(-args.clip, args.clip)
    ax.set_ylim(-args.clip, args.clip)
    ax.set_xlabel("24h 가격 변화율 (%)")
    ax.set_ylabel("24h OI 변화율 (%)")

    for q, color in COLORS.items():
        pts = [r for r in rows if r.get("q") == q]
        pts.sort(key=lambda r: abs(r["pc"]) + abs(r["o24"]))
        ax.scatter([r["pc"] for r in pts], [r["o24"] for r in pts],
                   s=14, c=color, alpha=0.65, edgecolors="none",
                   label=f"{LABELS[q]}  {len(pts)}개")

    # 사분면 모서리 라벨
    span = args.clip * 0.93
    for x, y, q, ha, va in ((span, span, "long_buildup", "right", "top"),
                            (-span, span, "short_buildup", "left", "top"),
                            (-span, -span, "long_liquidation", "left", "bottom"),
                            (span, -span, "short_covering", "right", "bottom")):
        ax.text(x, y, LABELS[q], color=COLORS[q], fontsize=9, ha=ha, va=va, alpha=0.9)

    # 눈에 띄는 종목 이름 표시 (OI 변화 큰 순, 축 범위 안)
    shown = 0
    for r in sorted(rows, key=lambda r: abs(r["o24"]), reverse=True):
        if -args.clip < r["pc"] < args.clip and -args.clip < r["o24"] < args.clip:
            ax.annotate(r["symbol"], (r["pc"], r["o24"]), fontsize=7, alpha=0.85,
                        xytext=(3, 3), textcoords="offset points")
            shown += 1
            if shown >= 12:
                break

    s = d.get("summary", {})
    quad = s.get("quadrants", {})
    ax.set_title(
        f"바이낸스 USDT-M 무기한 선물 {d['stats']['symbols']}종목 · "
        f"{d['scan_time'][:16].replace('T', ' ')} KST\n"
        f"롱쌓임 {quad.get('long_buildup', 0)} · 숏쌓임 {quad.get('short_buildup', 0)} · "
        f"롱청산 {quad.get('long_liquidation', 0)} · 숏청산 {quad.get('short_covering', 0)}"
        f"  (축은 ±{args.clip:.0f}%로 자름)",
        fontsize=11)
    ax.grid(alpha=0.15)
    ax.legend(loc="lower right", fontsize=8, framealpha=0.9)
    fig.tight_layout()
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    fig.savefig(args.out)
    print(f"saved {args.out} ({os.path.getsize(args.out)/1024:.0f} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
