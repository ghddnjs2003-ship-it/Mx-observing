/* MX 옵저빙 — 정적 스크리너 (data/market.json 을 읽어 브라우저에서 계산) */
(() => {
  'use strict';

  const DATA_URL = 'data/market.json';
  const TV_BASE = 'https://kr.tradingview.com/chart/?symbol=BINANCE:';
  const LS_THEME = 'mxo-theme';
  const LS_FAV = 'mxo-favs';

  const QUADS = {
    long_buildup:     { label: '롱 쌓임', short: '롱쌓임' },
    short_buildup:    { label: '숏 쌓임', short: '숏쌓임' },
    long_liquidation: { label: '롱 청산', short: '롱청산' },
    short_covering:   { label: '숏 청산', short: '숏청산' },
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const state = {
    data: null,
    rows: [],
    tab: 'oi',
    view: 'quad',
    // OI 탭
    sortKey: 'o24',
    sortDir: -1,
    search: '',
    oiMin: 0,
    favOnly: false,
    quad: 'all',
    moveMin: 0,
    condPrice: 'any',
    condOi: 'any',
    condPct: 1,
    selected: null,
    // 가격 탭
    priceSortKey: 'pc',
    priceDir: -1,
    pMin: 0,
  };

  let favs = new Set();
  try {
    const raw = JSON.parse(localStorage.getItem(LS_FAV) || '[]');
    if (Array.isArray(raw)) favs = new Set(raw.filter((s) => typeof s === 'string'));
  } catch (_) { /* 저장값이 깨져도 빈 목록으로 시작 */ }

  /* ── 숫자·문자 포맷 ───────────────────────── */
  const baseOf = (sym) => String(sym || '').replace(/USDT$/, '');

  function fmtPrice(p) {
    if (!Number.isFinite(p)) return '—';
    if (p >= 1000) return p.toLocaleString('en-US', { maximumFractionDigits: 1 });
    if (p >= 1) return p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    if (p >= 0.01) return p.toFixed(5).replace(/0+$/, '').replace(/\.$/, '');
    return p.toPrecision(3).replace(/(\.\d*?)0+(e|$)/, '$1$2');
  }

  function fmtUsd(v) {
    if (!Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + Math.round(v / 1e3) + 'K';
    return '$' + v.toFixed(0);
  }

  function fmtPct(v, digits = 2) {
    if (!Number.isFinite(v)) return '—';
    const sign = v > 0 ? '+' : '';
    return sign + v.toFixed(digits) + '%';
  }

  function dirClass(v, eps = 0.0001) {
    if (!Number.isFinite(v) || Math.abs(v) < eps) return 'flat';
    return v > 0 ? 'up' : 'down';
  }

  function fmtScanTime(iso) {
    if (!iso) return '—';
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(iso));
    if (m) return `${Number(m[2])}/${Number(m[3])} ${m[4]}:${m[5]}`;
    return '—';
  }

  function relTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const min = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
    if (min < 1) return '방금';
    if (min < 60) return `${min}분 전`;
    const h = Math.floor(min / 60);
    if (h < 24) return `${h}시간 ${min % 60}분 전`;
    return `${Math.floor(h / 24)}일 전`;
  }

  function chartUrl(sym) {
    return TV_BASE + encodeURIComponent(String(sym) + '.P');
  }
  function copyText(sym) {
    return baseOf(sym) + 'USDT.P';
  }

  /* ── 토스트 / 즐겨찾기 ───────────────────────── */
  let toastTimer = null;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('show'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => { el.hidden = true; }, 220);
    }, 1500);
  }

  function saveFavs() {
    try { localStorage.setItem(LS_FAV, JSON.stringify([...favs])); } catch (_) { /* 저장 불가 시 무시 */ }
  }

  function toggleFav(sym) {
    if (favs.has(sym)) { favs.delete(sym); toast(copyText(sym) + ' 즐겨찾기 해제'); }
    else { favs.add(sym); toast(copyText(sym) + ' 즐겨찾기 추가'); }
    saveFavs();
    renderAll();
  }

  async function copySymbol(sym) {
    const text = copyText(sym);
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast(text + ' 복사됨');
    } catch (_) {
      toast('복사하지 못했어요: ' + text);
    }
  }

  /* ── 테마 ───────────────────────── */
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const btn = $('#themeBtn');
    btn.textContent = theme === 'dark' ? '🌙' : '☀️';
    btn.title = theme === 'dark' ? '라이트 모드로' : '다크 모드로';
    try { localStorage.setItem(LS_THEME, theme); } catch (_) { /* 무시 */ }
  }

  /* ── 데이터 로드 ───────────────────────── */
  async function loadData(showSpin = false) {
    if (showSpin) $('#refreshBtn').classList.add('spin');
    $('#loadError').hidden = true;
    try {
      const res = await fetch(DATA_URL + '?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (!data || !Array.isArray(data.symbols)) throw new Error('symbols 배열이 없어요');
      state.data = data;
      state.rows = data.symbols.filter((r) => r && r.symbol);
      // 순위 기준 미리 계산
      buildRanks();
      renderHeaderInfo();
      renderAll();
      renderPriceTable();
    } catch (err) {
      console.error(err);
      $('#loadError').hidden = false;
      $('#loadErrorMsg').textContent = 'data/market.json 을 읽지 못했어요 (' + err.message + ')';
      $('#scanTime').textContent = '불러오기 실패';
      $('#symbolTotal').textContent = '—';
    } finally {
      if (showSpin) $('#refreshBtn').classList.remove('spin');
    }
  }

  const oiRank = new Map();
  const pcRank = new Map();

  function buildRanks() {
    oiRank.clear();
    pcRank.clear();
    const rows = state.rows;
    const byOi = [...rows].sort((a, b) => num(b.o24) - num(a.o24));
    byOi.forEach((r, i) => oiRank.set(r.symbol, i + 1));
    const byPc = [...rows].sort((a, b) => num(b.pc) - num(a.pc));
    byPc.forEach((r, i) => pcRank.set(r.symbol, i + 1));
  }

  function num(v) { return Number.isFinite(v) ? v : -Infinity; }

  function renderHeaderInfo() {
    const d = state.data;
    const st = d.stats || {};
    const total = state.rows.length;
    $('#symbolTotal').textContent = total.toLocaleString('en-US');
    $('#scanTime').textContent = fmtScanTime(d.scan_time) + ' (' + relTime(d.scan_time) + ')';

    let oiTotal = 0, volTotal = 0, up = 0, down = 0;
    state.rows.forEach((r) => {
      oiTotal += Number(r.oi_usd) || 0;
      volTotal += Number(r.vol_usd) || 0;
      if (Number(r.o24) > 0) up += 1;
      else if (Number(r.o24) < 0) down += 1;
    });
    $('#sumOI').textContent = fmtUsd(oiTotal);
    $('#sumVol').textContent = fmtUsd(volTotal);
    $('#sumOIup').textContent = up.toLocaleString('en-US');
    $('#sumOIdown').textContent = down.toLocaleString('en-US');
    $('#scanNote').textContent = 'OI 24h = 24시간 전 대비 미결제약정 변화 · 자동 갱신은 3단계에서';
    $('#footStats').textContent =
      `${total}종목 · 수집 성공 ${st.ok ?? total}` +
      (st.failed ? ` · 실패 ${st.failed}` : '') +
      (Number.isFinite(st.elapsed_sec) ? ` · 수집 ${Math.round(st.elapsed_sec)}초` : '');
  }

  /* ── 필터 파이프라인 ───────────────────────── */
  function baseRows() {
    const q = state.search.trim().toUpperCase();
    return state.rows.filter((r) => {
      if (state.oiMin > 0 && !(Number(r.oi_usd) >= state.oiMin)) return false;
      if (state.favOnly && !favs.has(r.symbol)) return false;
      if (q) {
        const base = baseOf(r.symbol).toUpperCase();
        if (!base.includes(q) && !String(r.symbol).toUpperCase().includes(q)) return false;
      }
      return true;
    });
  }

  function passCond(r) {
    const pct = state.condPct;
    const pc = Number(r.pc);
    const o24 = Number(r.o24);
    if (state.condPrice !== 'any') {
      if (!Number.isFinite(pc)) return false;
      if (state.condPrice === 'up' && !(pc >= pct)) return false;
      if (state.condPrice === 'down' && !(pc <= -pct)) return false;
      if (state.condPrice === 'flat' && !(Math.abs(pc) < pct)) return false;
    }
    if (state.condOi !== 'any') {
      if (!Number.isFinite(o24)) return false;
      if (state.condOi === 'up' && !(o24 >= pct)) return false;
      if (state.condOi === 'down' && !(o24 <= -pct)) return false;
      if (state.condOi === 'flat' && !(Math.abs(o24) < pct)) return false;
    }
    return true;
  }

  function filteredRows(base) {
    return base.filter((r) => {
      if (state.quad !== 'all' && r.q !== state.quad) return false;
      if (state.moveMin > 0) {
        const m = Math.max(Math.abs(Number(r.pc) || 0), Math.abs(Number(r.o24) || 0));
        if (!(m >= state.moveMin)) return false;
      }
      return passCond(r);
    });
  }

  function sortRows(rows) {
    const key = state.sortKey;
    const dir = state.sortDir;
    const sorted = [...rows].sort((a, b) => {
      if (key === 'symbol') return baseOf(a.symbol).localeCompare(baseOf(b.symbol)) * dir;
      if (key === 'rank') return (oiRank.get(a.symbol) || 1e9) - (oiRank.get(b.symbol) || 1e9);
      return (num(a[key]) - num(b[key])) * dir;
    });
    return sorted;
  }

  /* ── 렌더: 요약·카드·표 ───────────────────────── */
  function renderAll() {
    if (!state.data) return;
    const base = baseRows();

    // 4칸 카드 카운트
    const counts = { long_buildup: 0, short_buildup: 0, long_liquidation: 0, short_covering: 0 };
    base.forEach((r) => { if (r.q && counts[r.q] !== undefined) counts[r.q] += 1; });
    const totalQ = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
    $$('.quad-card').forEach((card) => {
      const q = card.dataset.quad;
      const c = counts[q];
      $('.quad-count', card).textContent = c.toLocaleString('en-US');
      $('.quad-share', card).textContent = Math.round((c / totalQ) * 100) + '% · OI 24h 기준';
      card.classList.toggle('is-active', state.quad === q);
      card.setAttribute('aria-pressed', state.quad === q ? 'true' : 'false');
    });

    const rows = sortRows(filteredRows(base));
    renderTable(rows, base.length);
    if (state.view === 'map') renderMap(base, rows);
    else renderMapDetail();
  }

  function rowHtml(r, idx, rankMap) {
    const q = r.q && QUADS[r.q] ? r.q : null;
    const qLabel = q ? QUADS[q].label : '경계';
    const sym = String(r.symbol);
    const base = baseOf(sym);
    const isFav = favs.has(sym);
    const pc = Number(r.pc);
    const o24 = Number(r.o24);
    const qClass = q ? 'q-' + q : '';
    return (
      `<tr data-sym="${sym}" class="${isFav ? 'fav' : ''}">` +
        `<td class="c-rank" data-label="순위">${rankMap.get(sym) ?? idx + 1}</td>` +
        `<td class="c-fav"><button type="button" class="star ${isFav ? 'on' : ''}" data-act="fav" aria-pressed="${isFav}" title="즐겨찾기" aria-label="${base} 즐겨찾기">${isFav ? '★' : '☆'}</button></td>` +
        `<td class="c-sym" data-label="코인">` +
          `<div class="sym-cell">` +
            `<a class="coin-link" href="${chartUrl(sym)}" target="_blank" rel="noopener noreferrer" title="트레이딩뷰 차트 열기">` +
              `<span class="sym-base">${base}</span><span class="sym-quote">USDT</span>` +
            `</a>` +
            `<span class="q-chip ${qClass}">${qLabel}</span>` +
          `</div>` +
        `</td>` +
        `<td class="c-num price-cell" data-label="가격">${fmtPrice(Number(r.price))}</td>` +
        `<td class="c-num" data-label="가격 24h"><span class="num ${dirClass(pc)}">${fmtPct(pc)}</span></td>` +
        `<td class="c-num" data-label="OI 24h"><span class="num ${dirClass(o24)}">${fmtPct(o24)}</span></td>` +
        `<td class="c-num" data-label="OI 규모">${fmtUsd(Number(r.oi_usd))}</td>` +
        `<td class="c-num c-vol" data-label="거래대금 24h">${fmtUsd(Number(r.vol_usd))}</td>` +
        `<td class="c-act">` +
          `<button type="button" class="mini-btn copy" data-act="copy" title="${copyText(sym)} 복사">복사</button>` +
          `<a class="mini-btn" href="${chartUrl(sym)}" target="_blank" rel="noopener noreferrer" title="트레이딩뷰 차트">차트</a>` +
        `</td>` +
      `</tr>`
    );
  }

  function renderTable(rows, baseCount) {
    const body = $('#gridBody');
    body.innerHTML = rows.map((r, i) => rowHtml(r, i, oiRank)).join('');
    $('#emptyState').hidden = rows.length > 0;
    const filtered = rows.length !== baseCount || state.quad !== 'all' || state.moveMin > 0 ||
      state.condPrice !== 'any' || state.condOi !== 'any' || state.search.trim() !== '' ||
      state.oiMin > 0 || state.favOnly;
    $('#resultCount').textContent = `${rows.length.toLocaleString('en-US')}종목 표시 중 · 전체 ${state.rows.length}종목`;
    $('#resetBtn').hidden = !filtered;
    updateSortIndicators($('#gridTable'), state.sortKey, state.sortDir);
  }

  function renderPriceTable() {
    if (!state.data) return;
    const list = state.rows.filter((r) => {
      if (state.pMin > 0 && !(Math.abs(Number(r.pc) || 0) >= state.pMin)) return false;
      return true;
    });
    const key = state.priceSortKey;
    const dir = state.priceDir;
    const sorted = [...list].sort((a, b) => {
      if (key === 'symbol') return baseOf(a.symbol).localeCompare(baseOf(b.symbol)) * dir;
      if (key === 'rank') return (pcRank.get(a.symbol) || 1e9) - (pcRank.get(b.symbol) || 1e9);
      return (num(a[key]) - num(b[key])) * dir;
    });
    $('#gridBodyPrice').innerHTML = sorted.map((r, i) => rowHtml(r, i, pcRank)).join('');
    $('#emptyStatePrice').hidden = sorted.length > 0;
    $('#resultCountPrice').textContent = `${sorted.length.toLocaleString('en-US')}종목 · 전체 ${state.rows.length}종목`;
    updateSortIndicators($('#gridTablePrice'), key, dir);
  }

  function updateSortIndicators(table, key, dir) {
    $$('th[data-sort]', table).forEach((th) => {
      th.classList.remove('sorted-asc', 'sorted-desc');
      if (th.dataset.sort === key) th.classList.add(dir > 0 ? 'sorted-asc' : 'sorted-desc');
    });
  }

  /* ── 지도 (SVG 산점도) ───────────────────────── */
  const MAP = { w: 860, h: 540, l: 66, r: 26, t: 24, b: 54 };
  const K = 0.6; // 0 근처를 넓게, 큰 값은 로그로 압축

  function renderMap(base, shown) {
    const svg = $('#mapSvg');
    const rows = base.filter((r) => Number.isFinite(Number(r.pc)) && Number.isFinite(Number(r.o24)));
    if (!rows.length) { svg.innerHTML = ''; return; }

    const plotW = MAP.w - MAP.l - MAP.r;
    const plotH = MAP.h - MAP.t - MAP.b;
    const cx = MAP.l + plotW / 2;
    const cy = MAP.t + plotH / 2;

    const maxPc = Math.max(5, ...rows.map((r) => Math.abs(Number(r.pc)))) * 1.06;
    const maxOi = Math.max(5, ...rows.map((r) => Math.abs(Number(r.o24)))) * 1.06;
    const lp = Math.log1p(maxPc / K);
    const lo = Math.log1p(maxOi / K);
    const tx = (v) => (Math.sign(v) * Math.log1p(Math.abs(v) / K) / lp) * (plotW / 2);
    const ty = (v) => (Math.sign(v) * Math.log1p(Math.abs(v) / K) / lo) * (plotH / 2);

    const maxOiUsd = Math.max(...rows.map((r) => Number(r.oi_usd) || 0), 1);
    const shownSet = new Set(shown.map((r) => r.symbol));

    const parts = [];
    // 사분면 배경
    const quads = [
      { q: 'long_buildup', x: cx, y: MAP.t, w: plotW / 2, h: plotH / 2 },
      { q: 'short_buildup', x: MAP.l, y: MAP.t, w: plotW / 2, h: plotH / 2 },
      { q: 'long_liquidation', x: MAP.l, y: cy, w: plotW / 2, h: plotH / 2 },
      { q: 'short_covering', x: cx, y: cy, w: plotW / 2, h: plotH / 2 },
    ];
    quads.forEach((d) => {
      parts.push(
        `<rect class="quad-bg" data-q="${d.q}" x="${d.x}" y="${d.y}" width="${d.w}" height="${d.h}" ` +
        `style="fill:var(--q-${d.q})" fill-opacity="0.035"></rect>`
      );
    });
    // 사분면 라벨
    const lbl = {
      long_buildup: [cx + 14, MAP.t + 22, 'start'],
      short_buildup: [cx - 14, MAP.t + 22, 'end'],
      long_liquidation: [cx - 14, MAP.h - MAP.b - 12, 'end'],
      short_covering: [cx + 14, MAP.h - MAP.b - 12, 'start'],
    };
    Object.entries(lbl).forEach(([q, [x, y, anchor]]) => {
      parts.push(`<text class="quad-label" x="${x}" y="${y}" text-anchor="${anchor}">${QUADS[q].label}</text>`);
    });

    // 눈금·격자
    const ticks = [0.5, 1, 2, 3, 5, 10, 20, 30, 50, 100, 150, 200, 300];
    const xTicks = ticks.filter((t) => t <= maxPc);
    const yTicks = ticks.filter((t) => t <= maxOi);
    xTicks.forEach((t) => {
      [t, -t].forEach((v) => {
        const x = cx + tx(v);
        parts.push(`<line class="grid-line" x1="${x.toFixed(1)}" y1="${MAP.t}" x2="${x.toFixed(1)}" y2="${MAP.t + plotH}"></line>`);
        parts.push(`<text x="${x.toFixed(1)}" y="${MAP.t + plotH + 18}" text-anchor="middle">${v > 0 ? '+' : ''}${v}%</text>`);
      });
    });
    yTicks.forEach((t) => {
      [t, -t].forEach((v) => {
        const y = cy + ty(v);
        parts.push(`<line class="grid-line" x1="${MAP.l}" y1="${y.toFixed(1)}" x2="${MAP.l + plotW}" y2="${y.toFixed(1)}"></line>`);
        parts.push(`<text x="${MAP.l - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end">${v > 0 ? '+' : ''}${v}%</text>`);
      });
    });
    parts.push(`<line class="zero-line" x1="${cx}" y1="${MAP.t}" x2="${cx}" y2="${MAP.t + plotH}"></line>`);
    parts.push(`<line class="zero-line" x1="${MAP.l}" y1="${cy}" x2="${MAP.l + plotW}" y2="${cy}"></line>`);
    parts.push(`<text class="axis-title" x="${MAP.l + plotW / 2}" y="${MAP.h - 12}" text-anchor="middle">가격 24h 변화 (%)</text>`);
    parts.push(
      `<text class="axis-title" transform="translate(18 ${MAP.t + plotH / 2}) rotate(-90)" text-anchor="middle">OI 24h 변화 (%)</text>`
    );

    // 점 (OI 큰 코인일수록 위로 그려 겹침 완화)
    const points = [...rows].sort((a, b) => (Number(a.oi_usd) || 0) - (Number(b.oi_usd) || 0));
    points.forEach((r) => {
      const pc = Number(r.pc);
      const o24 = Number(r.o24);
      const x = cx + tx(pc);
      const y = cy + ty(o24);
      const rad = 2.1 + 3.1 * Math.sqrt((Number(r.oi_usd) || 0) / maxOiUsd);
      const q = r.q && QUADS[r.q] ? r.q : null;
      const fill = q ? `var(--q-${q})` : 'var(--flat)';
      const cls = 'pt' + (shownSet.has(r.symbol) ? '' : ' dim') + (state.selected === r.symbol ? ' sel' : '');
      parts.push(
        `<circle class="${cls}" data-sym="${r.symbol}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${rad.toFixed(2)}" ` +
        `style="fill:${fill};stroke:${fill}" fill-opacity="0.85" stroke-opacity="0.5" stroke-width="0.8"></circle>`
      );
    });

    svg.innerHTML = parts.join('');
    renderMapDetail();
  }

  function mapPointData(sym) {
    return state.rows.find((r) => r.symbol === sym) || null;
  }

  function renderMapDetail() {
    const box = $('#mapDetail');
    const r = state.selected ? mapPointData(state.selected) : null;
    if (!r || state.view !== 'map') { box.hidden = true; box.innerHTML = ''; return; }
    const q = r.q && QUADS[r.q] ? QUADS[r.q].label : '경계';
    box.hidden = false;
    box.innerHTML =
      `<span class="md-sym">${baseOf(r.symbol)}<span class="sym-quote">USDT</span> <span class="q-chip ${r.q ? 'q-' + r.q : ''}">${q}</span></span>` +
      `<span class="md-item">가격<b>${fmtPrice(Number(r.price))}</b></span>` +
      `<span class="md-item">가격 24h<b class="num ${dirClass(Number(r.pc))}">${fmtPct(Number(r.pc))}</b></span>` +
      `<span class="md-item">OI 24h<b class="num ${dirClass(Number(r.o24))}">${fmtPct(Number(r.o24))}</b></span>` +
      `<span class="md-item">OI 규모<b>${fmtUsd(Number(r.oi_usd))}</b></span>` +
      `<span class="md-item">거래대금 24h<b>${fmtUsd(Number(r.vol_usd))}</b></span>` +
      `<span class="md-actions">` +
        `<a class="mini-btn" href="${chartUrl(r.symbol)}" target="_blank" rel="noopener noreferrer">트레이딩뷰 차트 ↗</a>` +
        `<button type="button" class="mini-btn copy" data-act="copy" data-sym="${r.symbol}">${copyText(r.symbol)} 복사</button>` +
        `<button type="button" class="mini-btn" data-act="clear-sel">닫기</button>` +
      `</span>`;
  }

  function showTip(evt, r) {
    const tip = $('#mapTip');
    const box = $('#mapBox');
    const rect = box.getBoundingClientRect();
    const q = r.q && QUADS[r.q] ? QUADS[r.q].label : '경계';
    tip.innerHTML =
      `<b>${baseOf(r.symbol)}</b> <span class="muted">${q}</span><br>` +
      `<div class="tip-row"><span>가격 24h</span><span>${fmtPct(Number(r.pc))}</span></div>` +
      `<div class="tip-row"><span>OI 24h</span><span>${fmtPct(Number(r.o24))}</span></div>` +
      `<div class="tip-row"><span>OI 규모</span><span>${fmtUsd(Number(r.oi_usd))}</span></div>`;
    tip.hidden = false;
    const x = evt.clientX - rect.left;
    const y = evt.clientY - rect.top;
    tip.style.left = Math.min(Math.max(x, 80), rect.width - 80) + 'px';
    tip.style.top = y + 'px';
  }

  /* ── 이벤트 연결 ───────────────────────── */
  function bind() {
    // 탭
    $$('.tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        state.tab = tab;
        $$('.tab').forEach((b) => {
          const on = b === btn;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        $('#panel-oi').hidden = tab !== 'oi';
        $('#panel-price').hidden = tab !== 'price';
        $('#panel-social').hidden = tab !== 'social';
        if (tab === 'price') {
          state.priceSortKey = 'pc';
          state.priceDir = -1;
          renderPriceTable();
        }
        if (tab === 'oi') renderAll();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });

    // 보기 전환
    $$('.vtab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view = btn.dataset.view;
        $$('.vtab').forEach((b) => {
          const on = b === btn;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        ['quad', 'cond', 'map'].forEach((v) => { $('#view-' + v).hidden = v !== state.view; });
        if (state.view === 'map') renderAll();
      });
    });

    // 검색
    const search = $('#searchInput');
    search.addEventListener('input', () => {
      state.search = search.value;
      $('#searchClear').hidden = !search.value;
      renderAll();
    });
    $('#searchClear').addEventListener('click', () => {
      search.value = '';
      state.search = '';
      $('#searchClear').hidden = true;
      search.focus();
      renderAll();
    });

    // OI 규모
    $$('[data-oimin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.oiMin = Number(btn.dataset.oimin) || 0;
        $$('[data-oimin]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderAll();
      });
    });

    // 즐겨찾기만
    $('#favFilter').addEventListener('click', () => {
      state.favOnly = !state.favOnly;
      $('#favFilter').classList.toggle('is-active', state.favOnly);
      $('#favFilter').setAttribute('aria-pressed', state.favOnly ? 'true' : 'false');
      renderAll();
    });

    // 4칸 필터
    $('#quadGrid').addEventListener('click', (e) => {
      const card = e.target.closest('.quad-card');
      if (!card) return;
      const q = card.dataset.quad;
      state.quad = state.quad === q ? 'all' : q;
      renderAll();
    });

    // 움직임 크기
    $('#moveSelect').addEventListener('change', (e) => {
      state.moveMin = Number(e.target.value) || 0;
      renderAll();
    });

    // 조건 조합
    $$('[data-condp]').forEach((btn) => btn.addEventListener('click', () => {
      state.condPrice = btn.dataset.condp;
      $$('[data-condp]').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderAll();
    }));
    $$('[data-condo]').forEach((btn) => btn.addEventListener('click', () => {
      state.condOi = btn.dataset.condo;
      $$('[data-condo]').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderAll();
    }));
    $$('[data-pct]').forEach((btn) => btn.addEventListener('click', () => {
      state.condPct = Number(btn.dataset.pct) || 1;
      $$('[data-pct]').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderAll();
    }));

    // 정렬
    $$('#gridTable th[data-sort]').forEach((th) => th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.sortKey === key) state.sortDir = -state.sortDir;
      else { state.sortKey = key; state.sortDir = key === 'symbol' ? 1 : -1; }
      renderAll();
    }));
    $$('#gridTablePrice th[data-sort]').forEach((th) => th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.priceSortKey === key) state.priceDir = -state.priceDir;
      else { state.priceSortKey = key; state.priceDir = key === 'symbol' ? 1 : -1; }
      renderPriceTable();
    }));

    // 가격 변화 필터
    $$('[data-pchange]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.pMin = Number(btn.dataset.pchange) || 0;
        $$('[data-pchange]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderPriceTable();
      });
    });

    // 표 안 동작 (위임)
    document.addEventListener('click', (e) => {
      const star = e.target.closest('[data-act="fav"]');
      if (star) {
        const tr = star.closest('tr');
        if (tr) toggleFav(tr.dataset.sym);
        return;
      }
      const copy = e.target.closest('[data-act="copy"]');
      if (copy) {
        let sym = copy.dataset.sym;
        if (!sym) {
          const tr = copy.closest('tr');
          sym = tr ? tr.dataset.sym : null;
        }
        if (sym) copySymbol(sym);
        return;
      }
      if (e.target.closest('[data-act="clear-sel"]')) {
        state.selected = null;
        renderAll();
      }
    });

    // 지도 상호작용
    const svg = $('#mapSvg');
    svg.addEventListener('mousemove', (e) => {
      const pt = e.target.closest('.pt');
      if (!pt) { $('#mapTip').hidden = true; return; }
      const r = mapPointData(pt.dataset.sym);
      if (r) showTip(e, r);
    });
    svg.addEventListener('mouseleave', () => { $('#mapTip').hidden = true; });
    svg.addEventListener('click', (e) => {
      const pt = e.target.closest('.pt');
      if (pt) {
        state.selected = state.selected === pt.dataset.sym ? null : pt.dataset.sym;
        renderAll();
        return;
      }
      const bg = e.target.closest('.quad-bg');
      if (bg) {
        state.quad = state.quad === bg.dataset.q ? 'all' : bg.dataset.q;
        renderAll();
        return;
      }
      if (state.selected) { state.selected = null; renderAll(); }
    });
    // 모바일 탭(터치)에서 점 선택
    svg.addEventListener('touchstart', (e) => {
      const pt = e.target.closest('.pt');
      if (!pt) return;
      state.selected = state.selected === pt.dataset.sym ? null : pt.dataset.sym;
      renderAll();
    }, { passive: true });

    // 초기화
    const reset = () => {
      state.search = ''; $('#searchInput').value = ''; $('#searchClear').hidden = true;
      state.oiMin = 0; $$('[data-oimin]').forEach((b) => b.classList.toggle('is-active', b.dataset.oimin === '0'));
      state.favOnly = false; $('#favFilter').classList.remove('is-active'); $('#favFilter').setAttribute('aria-pressed', 'false');
      state.quad = 'all';
      state.moveMin = 0; $('#moveSelect').value = '0';
      state.condPrice = 'any'; state.condOi = 'any'; state.condPct = 1;
      $$('[data-condp]').forEach((b) => b.classList.toggle('is-active', b.dataset.condp === 'any'));
      $$('[data-condo]').forEach((b) => b.classList.toggle('is-active', b.dataset.condo === 'any'));
      $$('[data-pct]').forEach((b) => b.classList.toggle('is-active', b.dataset.pct === '1'));
      state.selected = null;
      renderAll();
    };
    $('#resetBtn').addEventListener('click', reset);
    $('#emptyReset').addEventListener('click', reset);

    // 테마
    $('#themeBtn').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme') || 'dark';
      applyTheme(cur === 'dark' ? 'light' : 'dark');
    });

    // 새로 고침
    $('#refreshBtn').addEventListener('click', () => loadData(true));
    $('#retryBtn').addEventListener('click', () => loadData(true));

    // 키보드
    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && document.activeElement !== search) {
        e.preventDefault();
        search.focus();
      } else if (e.key === 'Escape' && document.activeElement === search && search.value) {
        search.value = '';
        state.search = '';
        $('#searchClear').hidden = true;
        renderAll();
      }
    });
  }

  /* ── 시작 ───────────────────────── */
  function init() {
    let theme = 'dark';
    try { theme = localStorage.getItem(LS_THEME) || 'dark'; } catch (_) { /* 무시 */ }
    applyTheme(theme === 'light' ? 'light' : 'dark');
    bind();
    loadData();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
