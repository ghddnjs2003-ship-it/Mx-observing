/* MX 옵저빙 — 정적 스크리너 (data/market.json · data/social.json 을 읽어 브라우저에서 계산)
   원본 체험판(mxo-trial.pages.dev)과 1:1 대조해 구조·문구·표·지도·필터를 맞춘 버전. */
(() => {
  'use strict';

  const DATA_URL = 'data/market.json';
  const SOCIAL_URL = 'data/social.json';
  const LS_THEME = 'mxo-theme';
  const LS_FAV = 'mxo-favs';
  const PAGE_SIZE = 100;
  const CHART_BASE = 'https://www.chartscanner.co.kr/?symbol=BINANCE%3A';

  const QUAD_LABEL = { uu: '롱 쌓임', du: '숏 쌓임', dd: '롱 청산', ud: '숏 청산' };
  const LEVELS = [null, [1, 2], [3, 5], [5, 10], [10, 20]];

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  const state = {
    market: null,
    rows: [],          // market symbols
    bySym: new Map(),
    social: null,
    socialRows: [],
    tab: 'o24',        // 'o24' | 'pc' | 'social'
    fmode: 'C',        // 'A' 4칸 요약 | 'B' 조건 조합 | 'C' 지도
    search: '',
    oiMin: 0,
    src: 'all',        // social: 'all' | 'news' | 'social'
    sort: { key: 'def', dir: 0 },
    quad: null,
    level: 0,
    cond: { pd: 'any', pa: 0, od: 'any', oa: 0 },
    point: null,
    brush: null,
    page: 0,           // pages shown: show rows up to (page+1)*PAGE_SIZE
  };

  let favs = new Set();
  try {
    const raw = JSON.parse(localStorage.getItem(LS_FAV) || '[]');
    if (Array.isArray(raw)) favs = new Set(raw.filter((s) => typeof s === 'string'));
  } catch (_) { /* ignore */ }

  /* ── 포맷 유틸 ───────────────────────────── */
  const baseOf = (sym) => String(sym || '').replace(/USDT$/, '');

  function fmtPrice(p) {
    if (!Number.isFinite(p)) return '—';
    if (p >= 1000) return p.toLocaleString('en-US', { maximumFractionDigits: 2 });
    if (p >= 1) return p.toLocaleString('en-US', { maximumFractionDigits: 4 });
    return p.toPrecision(4).replace(/0+$/, '').replace(/\.$/, '');
  }

  function fmtUsd(v) {
    if (!Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
    if (a >= 1e3) return '$' + Math.round(v / 1e3) + 'K';
    return '$' + v.toFixed(0);
  }

  function fmtPct(v, digits = 2) {
    if (!Number.isFinite(v)) return '—';
    const sign = v > 0 ? '+' : '';
    return sign + v.toFixed(digits) + '%';
  }

  function clsNum(v) {
    if (!Number.isFinite(v) || v === 0) return 'mut';
    return v > 0 ? 'pos' : 'neg';
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function parseIso(iso) {
    if (!iso) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(iso));
    if (!m) return null;
    return { y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5], text: `${+m[2]}/${+m[3]} ${pad2(+m[4])}:${pad2(+m[5])}`, hm: `${pad2(+m[4])}:${pad2(+m[5])}` };
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function quadOf(pc, o24) {
    const o = o24 > 0, p = pc > 0;
    if (o && p) return 'uu';
    if (o && !p) return 'du';
    if (!o && !p) return 'dd';
    return 'ud';
  }

  function chartUrl(sym) { return CHART_BASE + sym + '.P&interval=1D'; }
  function copyTextOf(sym) { return baseOf(sym) + 'USDT.P'; }

  /* ── 토스트 · 즐겨찾기 ───────────────────────── */
  function toast(msg, isErr = false) {
    const box = $('#toast');
    const el = document.createElement('div');
    el.className = 't' + (isErr ? ' err' : '');
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => { el.remove(); }, 2200);
  }

  function saveFavs() {
    try { localStorage.setItem(LS_FAV, JSON.stringify([...favs])); } catch (_) { /* ignore */ }
  }

  function toggleFav(sym, btn) {
    const base = baseOf(sym);
    if (favs.has(sym)) { favs.delete(sym); toast(base + ' 관심 코인 해제'); }
    else { favs.add(sym); toast(base + ' 관심 코인 추가'); }
    saveFavs();
    $$('.star[data-fav="' + CSS.escape(sym) + '"]').forEach((b) => {
      b.setAttribute('aria-pressed', favs.has(sym) ? 'true' : 'false');
      b.setAttribute('aria-label', base + (favs.has(sym) ? ' 관심 코인 해제' : ' 관심 코인 추가'));
    });
  }

  async function copySymbol(sym, btn) {
    const text = String(sym).endsWith('.P') ? String(sym) : copyTextOf(sym);
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); ok = true; }
      else {
        const ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        ok = document.execCommand('copy'); ta.remove();
      }
    } catch (_) { ok = false; }
    if (ok) {
      toast(text + ' 복사됨');
      if (btn) { btn.classList.add('done'); setTimeout(() => btn.classList.remove('done'), 900); }
    } else toast('복사하지 못했어요: ' + text, true);
  }

  /* ── 테마 ───────────────────────── */
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme === 'light' ? 'light' : 'dark');
    try { localStorage.setItem(LS_THEME, theme); } catch (_) { /* ignore */ }
  }

  /* ── 워터마크 ───────────────────────── */
  function renderWatermark() {
    const host = $('#wm');
    if (!host) return;
    const label = 'MX 옵저빙 · ' + (state.scanStamp || '');
    const fill = document.documentElement.getAttribute('data-theme') === 'light' ? '#101828' : '#e8edf6';
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="520" height="110">' +
      '<text x="8" y="62" fill="' + fill + '" font-size="13" font-weight="600" font-family="Pretendard,Apple SD Gothic Neo,Malgun Gothic,sans-serif" transform="rotate(-20 180 62)">' + escHtml(label) + '</text></svg>';
    host.style.backgroundImage = 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")';
    host.innerHTML = '';
  }

  /* ── 데이터 로드 ───────────────────────── */
  async function fetchJson(url) {
    const res = await fetch(url + '?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  async function loadData() {
    let failed = null;
    try {
      const m = await fetchJson(DATA_URL);
      if (!m || !Array.isArray(m.symbols)) throw new Error('symbols 배열이 없어요');
      state.market = m;
      state.rows = m.symbols.filter((r) => r && r.symbol);
      state.bySym = new Map(state.rows.map((r) => [r.symbol, r]));
    } catch (err) {
      failed = '시세·OI 데이터를 읽지 못했어요 (' + err.message + ')';
    }

    if (!failed) {
      try {
        const s = await fetchJson(SOCIAL_URL);
        if (s && Array.isArray(s.coins)) {
          state.social = s;
          state.socialRows = s.coins.filter((c) => c && c.symbol).map((c) => {
            const m = state.bySym.get(c.symbol) || null;
            return { sym: c.symbol, base: c.base || baseOf(c.symbol), c, m };
          });
        }
      } catch (_) { state.social = null; state.socialRows = []; }
    }
    renderAll();
    if (failed) toast(failed, true);
  }

  /* ── 아이템 만들기 (탭 데이터) ───────────────────────── */
  function makeItem(o) {
    const pc = Number.isFinite(o.pc) ? o.pc : null;
    const o24 = Number.isFinite(o.o24) ? o.o24 : null;
    const it = {
      sym: o.sym, base: o.base || baseOf(o.sym),
      pc, o24,
      price: Number.isFinite(o.price) ? o.price : null,
      oi_usd: Number.isFinite(o.oi_usd) ? o.oi_usd : null,
      vol_usd: Number.isFinite(o.vol_usd) ? o.vol_usd : null,
      mv: Math.max(Math.abs(pc || 0), Math.abs(o24 || 0)),
      q: quadOf(pc || 0, o24 || 0),
      c: o.c || null,
    };
    if (it.c) {
      const c = it.c;
      it.sx = sxInfo(c);
      it.sm = mentionCount(c, state.src);
    }
    return it;
  }

  function sxInfo(c) {
    const r = Number(c.recent_rate) || 0;
    const b = Number(c.baseline_rate) || 0;
    if (b <= 0 && r > 0) return { txt: 'New', val: Infinity, cls: 'pos' };
    if (b <= 0) return { txt: '—', val: -Infinity, cls: 'mut' };
    const g = (r - b) / b * 100;
    return { txt: fmtPct(g, 2), val: g, cls: g > 0 ? 'pos' : (g < 0 ? 'neg' : 'mut') };
  }

  function mentionCount(c, src) {
    if (src === 'news') return Number(c.news_24h) || 0;
    if (src === 'social') return Number(c.social_24h) || 0;
    return Number(c.mentions_24h) || 0;
  }

  function tabItems() {
    if (state.tab === 'social') {
      return state.socialRows.map((r) => makeItem({
        sym: r.sym, base: r.base, pc: r.m ? r.m.pc : null, o24: r.m ? r.m.o24 : null,
        price: r.m ? r.m.price : null, oi_usd: r.m ? r.m.oi_usd : null, vol_usd: r.m ? r.m.vol_usd : null,
        c: r.c,
      }));
    }
    return state.rows.map((r) => makeItem({
      sym: r.symbol, base: baseOf(r.symbol), pc: r.pc, o24: r.o24,
      price: r.price, oi_usd: r.oi_usd, vol_usd: r.vol_usd,
    }));
  }

  /* ── 필터 ───────────────────────── */
  function passStatic(it) {
    if (state.oiMin && !(Number.isFinite(it.oi_usd) && it.oi_usd >= state.oiMin)) return false;
    if (state.tab === 'social' && state.src !== 'all') {
      if (state.src === 'news' && !((it.c && it.c.news_24h) > 0)) return false;
      if (state.src === 'social' && !((it.c && it.c.social_24h) > 0)) return false;
    }
    const q = state.search.trim().toUpperCase();
    if (q && !(it.sym.toUpperCase().includes(q) || it.base.toUpperCase().includes(q))) return false;
    return true;
  }

  function condPass(it) {
    const { pd, pa, od, oa } = state.cond;
    const pc = it.pc || 0, o24 = it.o24 || 0;
    if (pd === 'up' && !(pc >= pa)) return false;
    if (pd === 'dn' && !(pc <= -pa)) return false;
    if (pd === 'flat' && !(Math.abs(pc) < pa || pa === 0)) return false;
    if (od === 'up' && !(o24 >= oa)) return false;
    if (od === 'dn' && !(o24 <= -oa)) return false;
    if (od === 'flat' && !(Math.abs(o24) < oa || oa === 0)) return false;
    return true;
  }

  function passLevel(it) {
    if (state.fmode !== 'A' || !state.level) return true;
    const [pMin, oMin] = LEVELS[state.level];
    return Math.abs(it.pc || 0) >= pMin || Math.abs(it.o24 || 0) >= oMin;
  }

  function passCross(it) {
    if (state.quad && it.q !== state.quad) return false;
    if (!passLevel(it)) return false;
    if (state.fmode === 'B' && !condPass(it)) return false;
    if (state.point && it.sym !== state.point) return false;
    if (state.brush) {
      const b = state.brush;
      const pc = it.pc || 0, o24 = it.o24 || 0;
      if (!(pc >= b.x0 && pc <= b.x1 && o24 >= b.y0 && o24 <= b.y1)) return false;
    }
    return true;
  }

  function anyCrossActive() {
    return !!(state.quad || state.level || state.point || state.brush ||
      (state.fmode === 'B' && (state.cond.pd !== 'any' || state.cond.od !== 'any')));
  }

  function resetCross() {
    state.quad = null; state.level = 0; state.point = null; state.brush = null;
    state.cond = { pd: 'any', pa: 0, od: 'any', oa: 0 };
    state.page = 0;
  }

  /* ── 정렬 ───────────────────────── */
  function defaultColKey() {
    if (state.tab === 'social') return 'sx';
    if (state.tab === 'pc') return 'pc';
    return 'o24';
  }

  function sortItems(items) {
    const arr = [...items];
    const { key, dir } = state.sort;
    if (dir === 0 || key === 'def') {
      if (state.tab === 'social') {
        arr.sort((a, b) => {
          const d = (b.sx ? b.sx.val === Infinity ? 1e12 : b.sx.val : -1e12) - (a.sx ? a.sx.val === Infinity ? 1e12 : a.sx.val : -1e12);
          if (d) return d;
          const m = (b.c.mentions_24h || 0) - (a.c.mentions_24h || 0);
          if (m) return m;
          return (b.mv - a.mv) || a.sym.localeCompare(b.sym);
        });
      } else {
        const f = state.tab === 'pc' ? (it) => Math.abs(it.pc || 0) : (it) => Math.abs(it.o24 || 0);
        arr.sort((a, b) => (f(b) - f(a)) || a.sym.localeCompare(b.sym));
      }
      return arr;
    }
    const getters = {
      s: (it) => it.base.toUpperCase(),
      o24: (it) => it.o24, pc: (it) => it.pc, p: (it) => it.price,
      u: (it) => it.oi_usd, q: (it) => it.vol_usd,
      sm: (it) => (it.sm == null ? -Infinity : it.sm),
      sx: (it) => (it.sx ? it.sx.val : -Infinity),
    };
    const g = getters[key] || ((it) => it.mv);
    arr.sort((a, b) => {
      if (key === 's') return dir > 0 ? String(g(a)).localeCompare(String(g(b))) : String(g(b)).localeCompare(String(g(a)));
      const na = Number.isFinite(g(a)) ? g(a) : -Infinity;
      const nb = Number.isFinite(g(b)) ? g(b) : -Infinity;
      return dir > 0 ? na - nb : nb - na;
    });
    return arr;
  }

  function onSortClick(col) {
    if (col === 'def') { state.sort = { key: 'def', dir: 0 }; state.page = 0; renderAll(); return; }
    const cur = state.sort;
    if (cur.key !== col || cur.dir === 0) {
      state.sort = { key: col, dir: col === 's' ? 1 : -1 };
    } else if (cur.dir === -1) {
      state.sort = { key: col, dir: 1 };
    } else {
      state.sort = { key: 'def', dir: 0 };
    }
    state.page = 0;
    renderAll();
  }

  /* ── 헤더 · 탭 카운트 ───────────────────────── */
  function renderHeader() {
    const m = state.market;
    if (!m) return;
    const t = parseIso(m.scan_time);
    state.scanIso = m.scan_time;
    state.scanStamp = t ? t.text : '';
    $('#sym-count').textContent = String(state.rows.length);
    $('#k-note').innerHTML = '<b>' + escHtml(t ? t.text : '—') + '</b> 스캔 기준';
    renderWatermark();
    renderStatus();
  }

  function renderStatus() {
    const el = $('#status-t');
    const box = $('#status');
    if (!state.scanIso) { el.textContent = '불러오는 중…'; return; }
    const d = new Date(state.scanIso);
    if (Number.isNaN(d.getTime())) { el.textContent = '—'; return; }
    const min = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
    const t = parseIso(state.scanIso);
    const rel = min < 1 ? '방금 갱신' : (min < 60 ? min + '분 전 갱신' : Math.floor(min / 60) + '시간 ' + (min % 60) + '분 전 갱신');
    el.innerHTML = escHtml(rel) + '<span class="st-long"> · ' + escHtml(t ? t.hm : '') + '</span>';
    if (box) box.classList.toggle('stale', min >= 30);
  }

  function renderTabs() {
    $$('#k-tabs .tab.k').forEach((b) => {
      const on = b.dataset.k === state.tab;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const items = tabItems();
    const topOi = [...items].sort((a, b) => Math.abs(b.o24 || 0) - Math.abs(a.o24 || 0))[0];
    const topPc = [...items].sort((a, b) => Math.abs(b.pc || 0) - Math.abs(a.pc || 0))[0];
    const setCnt = (id, html) => { const el = $(id); if (el) el.innerHTML = html; };

    if (topOi) {
      setCnt('#k-top-o24', '<b class="' + clsNum(topOi.o24) + '">' + escHtml(fmtPct(Number.isFinite(topOi.o24) ? topOi.o24 : NaN, 1)) + '</b>1위 ' + escHtml(topOi.base));
      setCnt('#k-top-pc', '<b class="' + clsNum(topPc.pc) + '">' + escHtml(fmtPct(Number.isFinite(topPc.pc) ? topPc.pc : NaN, 1)) + '</b>1위 ' + escHtml(topPc.base));
    } else {
      setCnt('#k-top-o24', '<b class="zero">—</b>');
      setCnt('#k-top-pc', '<b class="zero">—</b>');
    }

    const soc = state.tab === 'social' ? items : state.socialRows.map((r) => makeItem({
      sym: r.sym, base: r.base, pc: r.m ? r.m.pc : null, o24: r.m ? r.m.o24 : null,
      price: r.m ? r.m.price : null, oi_usd: r.m ? r.m.oi_usd : null, vol_usd: r.m ? r.m.vol_usd : null, c: r.c,
    }));
    const socSorted = [...soc].sort((a, b) => {
      const av = a.sx ? (a.sx.val === Infinity ? 1e12 : a.sx.val) : -1e12;
      const bv = b.sx ? (b.sx.val === Infinity ? 1e12 : b.sx.val) : -1e12;
      if (bv !== av) return bv - av;
      return (b.c.mentions_24h || 0) - (a.c.mentions_24h || 0);
    });
    const sTop = socSorted[0];
    if (sTop) {
      setCnt('#k-top-social', '<b class="' + sTop.sx.cls + '">' + escHtml(sTop.sx.txt) + '</b>1위 ' + escHtml(sTop.base));
    } else {
      setCnt('#k-top-social', '<b class="zero">—</b>');
    }
  }

  /* ── 필터 UI (4칸 요약 · 조건 조합 · 지도) ───────────────────────── */
  const TRI_UP = '<svg class="tri up" viewBox="0 0 10 10" fill="currentColor" aria-label="오름"><path d="M5 1 9.5 9H.5z"></path></svg>';
  const TRI_DN = '<svg class="tri dn" viewBox="0 0 10 10" fill="currentColor" aria-label="내림"><path d="M5 9 .5 1h9z"></path></svg>';

  function buildFilterUI() {
    // 4칸 요약 그리드
    const cell = (q, label, ar) => {
      return '<button type="button" class="qcell" data-q="' + q + '" aria-pressed="false">' +
        '<span class="q1"><span class="ql"><b>' + label + '</b><span class="qar">' + ar + '</span></span>' +
        '<span class="qn"><span class="qn-n">—</span><small>개</small></span></span>' +
        '<span class="qtop"></span></button>';
    };
    $('#kf-A').innerHTML =
      '<span class="qa-ax corner"></span>' +
      '<span class="qa-ax x">가격 ' + TRI_DN + ' 내림</span>' +
      '<span class="qa-ax x">가격 ' + TRI_UP + ' 오름</span>' +
      '<span class="qa-ax y">OI ' + TRI_UP + ' 늘어남</span>' +
      cell('du', '숏 쌓임', '가격 ' + TRI_DN + ' OI ' + TRI_UP) +
      cell('uu', '롱 쌓임', '가격 ' + TRI_UP + ' OI ' + TRI_UP) +
      '<span class="qa-ax y">OI ' + TRI_DN + ' 줄어듦</span>' +
      cell('dd', '롱 청산', '가격 ' + TRI_DN + ' OI ' + TRI_DN) +
      cell('ud', '숏 청산', '가격 ' + TRI_UP + ' OI ' + TRI_DN);

    // 움직임 크기 select
    $('#ka-lv').innerHTML =
      '<option value="0">움직임 크기 전체</option>' +
      '<option value="1">가격 1% · OI 2% 이상</option>' +
      '<option value="2">가격 3% · OI 5% 이상</option>' +
      '<option value="3">가격 5% · OI 10% 이상</option>' +
      '<option value="4">가격 10% · OI 20% 이상</option>';

    // 조건 조합 select
    const optP = [0, 1, 3, 5, 10, 20].map((v) => '<option value="' + v + '">' + (v === 0 ? '조금이라도' : v + '% 이상') + '</option>').join('');
    const optO = [0, 2, 5, 10, 20, 50].map((v) => '<option value="' + v + '">' + (v === 0 ? '조금이라도' : v + '% 이상') + '</option>').join('');
    $('#kb-pa').innerHTML = optP;
    $('#kb-oa').innerHTML = optO;
  }

  function renderFilterUI(staticItems) {
    const mode = state.fmode;
    $('#kf-A').hidden = mode !== 'A';
    $('#kf-B').hidden = mode !== 'B';
    $('#kf-C').hidden = mode !== 'C';
    $('#ka-lv').hidden = mode !== 'A';
    $('#kf-reset').hidden = !anyCrossActive();
    $$('#k-fmode button').forEach((b) => b.classList.toggle('on', b.dataset.f === mode));

    const hints = {
      A: '칸을 누르면 그 칸 코인만 보여요 · 한 번 더 누르면 해제',
      B: '가격과 OI 상태를 각각 고르고, 얼마나 움직였는지 정해요',
      C: '칸을 누르면 그 칸만 · 끌면 그 범위만 · 점을 누르면 그 코인만 보여요',
    };
    $('#k-fhint').textContent = hints[mode];

    if (mode === 'A') {
      const pool = staticItems.filter(passLevel);
      const groups = { du: [], uu: [], dd: [], ud: [] };
      pool.forEach((it) => groups[it.q].push(it));
      $$('#kf-A .qcell').forEach((cellEl) => {
        const q = cellEl.dataset.q;
        const arr = groups[q].sort((a, b) => b.mv - a.mv);
        cellEl.setAttribute('aria-pressed', state.quad === q ? 'true' : 'false');
        cellEl.classList.toggle('zero', arr.length === 0);
        $('.qn-n', cellEl).textContent = String(arr.length);
        const top = arr.slice(0, 3).map((it) => '<b>' + escHtml(it.base) + '</b>').join(' · ');
        $('.qtop', cellEl).innerHTML = top || '&nbsp;';
      });
      $('#ka-lv').value = String(state.level);
    }

    if (mode === 'B') {
      $$('#kb-pd button').forEach((b) => b.classList.toggle('on', b.dataset.d === state.cond.pd));
      $$('#kb-od button').forEach((b) => b.classList.toggle('on', b.dataset.d === state.cond.od));
      $('#kb-pa').hidden = state.cond.pd === 'any';
      $('#kb-oa').hidden = state.cond.od === 'any';
      $('#kb-pa').value = String(state.cond.pa);
      $('#kb-oa').value = String(state.cond.oa);
      $('#kb-sum').innerHTML = condSummaryHTML(staticItems);
    }
  }

  function condSummaryHTML(staticItems) {
    const { pd, pa, od, oa } = state.cond;
    const parts = [];
    if (pd !== 'any') {
      const amt = pa > 0 ? pa + '% 이상 ' : '조금이라도 ';
      if (pd === 'up') parts.push('가격이 ' + amt + '오르고');
      else if (pd === 'dn') parts.push('가격이 ' + amt + '내리고');
      else parts.push('가격이 ' + (pa > 0 ? pa + '% 안에서 ' : '') + '횡보하고');
    }
    if (od !== 'any') {
      const amt = oa > 0 ? oa + '% 이상 ' : '조금이라도 ';
      if (od === 'up') parts.push('OI가 ' + amt + '늘어난');
      else if (od === 'dn') parts.push('OI가 ' + amt + '줄어든');
      else parts.push('OI가 ' + (oa > 0 ? oa + '% 안에서 ' : '') + '횡보한');
    }
    if (!parts.length) return '조건을 고르면 여기에 문장으로 정리돼요. 예: 가격이 3% 이상 오르고 OI가 10% 이상 늘어난 코인';
    let sentence = parts.join(' ');
    if (!sentence.endsWith('코인')) sentence += ' 코인';
    const n = staticItems.filter((it) => condPass(it)).length;
    return '<span class="s">' + escHtml(sentence) + '</span> <span class="n">' + n + '</span>개';
  }

  /* ── 지도(SVG) ───────────────────────── */
  const MAP = { W: 1134, H: 320, X0: 46, X1: 1122, Y0: 12, Y1: 294, CX: 584, CY: 153, HW: 538, HH: 141 };
  const TICKS = [1, 3, 5, 10, 20, 30, 50];
  const mapPts = [];   // [{sym, x, y, it}]

  function mapDomain(items) {
    let mp = 0, mo = 0;
    for (const it of items) {
      mp = Math.max(mp, Math.abs(it.pc || 0));
      mo = Math.max(mo, Math.abs(it.o24 || 0));
    }
    return { dx: Math.max(mp * 1.08, 0.5), dy: Math.max(mo * 1.08, 0.5) };
  }

  function mapXY(pc, o24, dom) {
    const fx = Math.sign(pc) * Math.sqrt(Math.min(Math.abs(pc), dom.dx) / dom.dx);
    const fy = Math.sign(o24) * Math.sqrt(Math.min(Math.abs(o24), dom.dy) / dom.dy);
    return { x: MAP.CX + fx * MAP.HW, y: MAP.CY - fy * MAP.HH };
  }

  function thinTicks(domain, axis) {
    const kept = [];
    const half = axis === 'x' ? MAP.HW : MAP.HH;
    const center = axis === 'x' ? MAP.CX : MAP.CY;
    let last = center;
    for (const v of TICKS) {
      if (v > domain) continue;
      const off = Math.sqrt(v / domain) * half;
      const pos = axis === 'x' ? center + off : center - off;
      if (Math.abs(pos - last) >= 24) { kept.push({ v, pos }); last = pos; }
    }
    return kept;
  }

  function renderMap(staticItems) {
    if (!state.market) return;
    const svg = $('#sc');
    const dom = mapDomain(staticItems);
    const fx = (pc) => mapXY(pc, 0, dom).x;
    const fy = (o24) => mapXY(0, o24, dom).y;

    // 사분면별 개수(정적 필터 기준)
    const counts = { du: 0, uu: 0, dd: 0, ud: 0 };
    staticItems.forEach((it) => { counts[it.q]++; });

    const parts = [];
    parts.push('<rect x="' + MAP.X0 + '" y="' + MAP.Y0 + '" width="' + (MAP.X1 - MAP.X0) + '" height="' + (MAP.Y1 - MAP.Y0) + '" fill="transparent"></rect>');
    // 사분면 배경 (오른쪽 위 → 왼쪽 위 → 오른쪽 아래 → 왼쪽 아래)
    const qbg = (q, x, y) => '<rect class="qbg' + (state.quad === q ? ' on' : '') + '" data-q="' + q + '" x="' + x + '" y="' + y + '" width="' + MAP.HW + '" height="' + MAP.HH + '"></rect>';
    parts.push(qbg('uu', MAP.CX, MAP.Y0), qbg('du', MAP.X0, MAP.Y0), qbg('ud', MAP.CX, MAP.CY), qbg('dd', MAP.X0, MAP.CY));

    // x 눈금
    const xt = thinTicks(dom.dx, 'x');
    xt.forEach((t) => {
      const x = fx(t.v).toFixed(1);
      const xn = fx(-t.v).toFixed(1);
      parts.push('<line class="gl" x1="' + x + '" x2="' + x + '" y1="' + MAP.Y0 + '" y2="' + MAP.Y1 + '"></line>');
      parts.push('<text class="tk" x="' + x + '" y="312" text-anchor="middle">+' + t.v + '%</text>');
      parts.push('<line class="gl" x1="' + xn + '" x2="' + xn + '" y1="' + MAP.Y0 + '" y2="' + MAP.Y1 + '"></line>');
      parts.push('<text class="tk" x="' + xn + '" y="312" text-anchor="middle">-' + t.v + '%</text>');
    });
    // y 눈금
    const yt = thinTicks(dom.dy, 'y');
    yt.forEach((t) => {
      const y = fy(t.v).toFixed(1);
      const yn = fy(-t.v).toFixed(1);
      parts.push('<line class="gl" x1="' + MAP.X0 + '" x2="' + MAP.X1 + '" y1="' + y + '" y2="' + y + '"></line>');
      parts.push('<text class="tk" x="40" y="' + (Number(y) + 4).toFixed(1) + '" text-anchor="end">+' + t.v + '%</text>');
      parts.push('<line class="gl" x1="' + MAP.X0 + '" x2="' + MAP.X1 + '" y1="' + yn + '" y2="' + yn + '"></line>');
      parts.push('<text class="tk" x="40" y="' + (Number(yn) + 4).toFixed(1) + '" text-anchor="end">-' + t.v + '%</text>');
    });
    // 0선
    parts.push('<line class="zl" x1="' + MAP.CX + '" x2="' + MAP.CX + '" y1="' + MAP.Y0 + '" y2="' + MAP.Y1 + '"></line>');
    parts.push('<line class="zl" x1="' + MAP.X0 + '" x2="' + MAP.X1 + '" y1="' + MAP.CY + '" y2="' + MAP.CY + '"></line>');
    parts.push('<text class="tk" x="' + MAP.CX + '" y="312" text-anchor="middle">0</text>');
    parts.push('<text class="tk" x="40" y="' + (MAP.CY + 4) + '" text-anchor="end">0</text>');
    // 사분면 이름
    const qct = (q, x, y, anchor, text) => '<text class="qct' + (state.quad === q ? ' on' : '') + '" x="' + x + '" y="' + y + '" text-anchor="' + anchor + '">' + text + '</text>';
    parts.push(qct('du', 54, 28, 'start', '숏 쌓임 ' + counts.du + '개'));
    parts.push(qct('uu', 1114, 28, 'end', '롱 쌓임 ' + counts.uu + '개'));
    parts.push(qct('dd', 54, 286, 'start', '롱 청산 ' + counts.dd + '개'));
    parts.push(qct('ud', 1114, 286, 'end', '숏 청산 ' + counts.ud + '개'));
    // 축 제목
    parts.push('<text class="axl" x="592" y="48">↑ OI 24h</text>');
    parts.push('<text class="axl" x="1118" y="145" text-anchor="end">가격 24h →</text>');

    // 점
    mapPts.length = 0;
    for (const it of staticItems) {
      const p = mapXY(it.pc || 0, it.o24 || 0, dom);
      mapPts.push({ sym: it.sym, x: p.x, y: p.y, it });
      const sel = state.point === it.sym;
      const off = state.point && !sel;
      parts.push('<circle class="dot' + (sel ? ' sel' : off ? ' off' : '') + '" cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="4" data-sym="' + escHtml(it.sym) + '"></circle>');
    }
    // 이름표 (움직임 큰 상위 6개)
    const labelled = [...staticItems].sort((a, b) => b.mv - a.mv).slice(0, 6);
    for (const it of labelled) {
      const p = mapXY(it.pc || 0, it.o24 || 0, dom);
      const right = p.x < 1000;
      const lx = right ? p.x + 9 : p.x - 9;
      parts.push('<text class="lab" x="' + lx.toFixed(1) + '" y="' + (p.y + 4).toFixed(1) + '"' + (right ? '' : ' text-anchor="end"') + '>' + escHtml(it.base) + '</text>');
    }
    // 브러시 선택 영역
    if (state.brush) {
      const bx0 = Math.min(fx(state.brush.x0), fx(state.brush.x1));
      const bx1 = Math.max(fx(state.brush.x0), fx(state.brush.x1));
      const by0 = Math.min(fy(state.brush.y0), fy(state.brush.y1));
      const by1 = Math.max(fy(state.brush.y0), fy(state.brush.y1));
      parts.push('<rect class="brush" x="' + bx0.toFixed(1) + '" y="' + by0.toFixed(1) + '" width="' + (bx1 - bx0).toFixed(1) + '" height="' + (by1 - by0).toFixed(1) + '"></rect>');
    }
    parts.push('<circle class="hov" id="sc-hov" cx="0" cy="0" r="9" hidden></circle>');
    svg.setAttribute('viewBox', '0 0 ' + MAP.W + ' ' + MAP.H);
    svg.setAttribute('height', String(MAP.H));
    svg.innerHTML = parts.join('');
    state.mapDom = dom;
  }

  function mapEventPoint(evt) {
    const svg = $('#sc');
    const r = svg.getBoundingClientRect();
    const x = (evt.clientX - r.left) / r.width * MAP.W;
    const y = (evt.clientY - r.top) / r.height * MAP.H;
    return { x, y };
  }

  function mapInvert(x, y, dom) {
    const fxv = (x - MAP.CX) / MAP.HW;
    const fyv = (MAP.CY - y) / MAP.HH;
    const pc = Math.sign(fxv) * Math.min(1, Math.abs(fxv)) ** 2 * dom.dx;
    const o24 = Math.sign(fyv) * Math.min(1, Math.abs(fyv)) ** 2 * dom.dy;
    return { pc, o24 };
  }

  function nearestPoint(x, y, maxDist = 12) {
    let best = null, bd = maxDist * maxDist;
    for (const p of mapPts) {
      const d = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d <= bd) { bd = d; best = p; }
    }
    return best;
  }

  function showMapTip(p, evt) {
    const tip = $('#sc-tip');
    const it = p.it;
    tip.innerHTML = '<b>' + escHtml(it.base) + '</b>' +
      '<span>가격 24h ' + '<b class="' + clsNum(it.pc) + '">' + escHtml(fmtPct(it.pc)) + '</b></span>' +
      '<span>OI 24h ' + '<b class="' + clsNum(it.o24) + '">' + escHtml(fmtPct(it.o24)) + '</b></span>' +
      '<span>OI 규모 ' + escHtml(fmtUsd(it.oi_usd)) + '</span>' +
      '<span>거래대금 24h ' + escHtml(fmtUsd(it.vol_usd)) + '</span>';
    tip.hidden = false;
    const wrap = $('#sc-wrap').getBoundingClientRect();
    const svgEl = $('#sc');
    const r = svgEl.getBoundingClientRect();
    const sx = r.left - wrap.left + p.x / MAP.W * r.width;
    const sy = r.top - wrap.top + p.y / MAP.H * r.height;
    const tw = tip.offsetWidth || 170;
    const left = Math.max(4, Math.min(wrap.width - tw - 4, sx - tw / 2));
    const top = Math.max(4, sy - tip.offsetHeight - 12);
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
  }

  function hideMapTip() { const tip = $('#sc-tip'); if (tip) tip.hidden = true; }

  /* ── 표 머리 · 행 ───────────────────────── */
  const SI_SVG = '<span class="si"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 9 4-4 4 4"></path><path d="m8 15 4 4 4-4"></path></svg></span>';
  const STAR_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2.5 2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"></path></svg>';
  const COPY_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"></rect><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"></path></svg>';
  const OUT_SVG = '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"></path><path d="M8 7h9v9"></path></svg>';
  const AI_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"></path><path d="M20 3v4"></path><path d="M22 5h-4"></path><path d="M4 17v2"></path><path d="M5 18H3"></path></svg>';

  function theadCols() {
    const d = { c: 'def', label: '순위', cls: 'n', title: state.tab === 'social' ? '기본(급증 순)으로' : '기본(크기순)으로' };
    const sym = { c: 's', label: '코인', cls: '', title: '누를 때마다 오름 → 내림 → 기본' };
    const num = (c, label, cls) => ({ c, label, cls: 'n ' + (cls || ''), title: '누를 때마다 높은 순 → 낮은 순 → 기본' });
    if (state.tab === 'social') {
      return [d, sym, num('sm', '언급 24h', ''), num('sx', '언급 증가', ''), num('pc', '가격 24h', 'k-pc'), num('o24', 'OI 24h', 'k-o24'), num('u', 'OI 규모', 'c-u'), num('q', '거래대금 24h', 'c-q'), null];
    }
    return [d, sym, num('o24', 'OI 24h', 'k-o24'), num('pc', '가격 24h', 'k-pc'), num('p', '가격', ''), num('u', 'OI 규모', 'c-u'), num('q', '거래대금 24h', 'c-q'), null];
  }

  function theadHTML() {
    const cols = theadCols();
    return cols.map((c) => {
      if (!c) return '<div></div>';
      const defKey = defaultColKey();
      const isDefault = state.sort.dir === 0 || state.sort.key === 'def';
      const on = isDefault ? (c.c === 'def' || c.c === defKey) : (c.c === state.sort.key);
      const active = state.sort.dir !== 0 && state.sort.key === c.c;
      return '<div class="' + c.cls + '"' + (c.c === 's' ? ' aria-sort="none"' : (c.c === 'def' ? '' : ' aria-sort="none"')) + '>' +
        '<button type="button" class="th-s' + (on ? ' on' : '') + '" data-c="' + c.c + '"' + (active ? ' data-dir="' + (state.sort.dir > 0 ? 'asc' : 'desc') + '"' : '') + ' title="' + escHtml(c.title) + '">' +
        (c.c === 's' ? escHtml(c.label) + SI_SVG : (c.c === 'def' ? escHtml(c.label) : SI_SVG + escHtml(c.label))) +
        '</button></div>';
    }).join('');
  }

  function renderTheads() {
    $('#k-thead').hidden = state.tab === 'social';
    $('#k-thead-s').hidden = state.tab !== 'social';
    const html = theadHTML();
    if (state.tab === 'social') $('#k-thead-s').innerHTML = html;
    else $('#k-thead').innerHTML = html;
    // CSS 선택자(#k-thead, .row.krow:not(.srow))가 OI·가격 표 8칸을 잡으므로 소셜 thead에도 같은 id 사용 불가 → 클래스로 처리
  }

  function symCellHTML(it) {
    const fav = favs.has(it.sym);
    const url = chartUrl(it.sym);
    return '<div class="c-coin"><button type="button" class="star" data-fav="' + escHtml(it.sym) + '" aria-pressed="' + (fav ? 'true' : 'false') + '" aria-label="' + escHtml(it.base) + (fav ? ' 관심 코인 해제' : ' 관심 코인 추가') + '">' + STAR_SVG + '</button>' +
      '<div class="coin"><a href="' + url + '" target="_blank" rel="noopener" title="차트스캐너 차트 열기"><b>' + escHtml(it.base) + '</b></a>' +
      '<span class="coin-sym"><button type="button" class="cp" data-copy="' + escHtml(copyTextOf(it.sym)) + '" title="복사" aria-label="' + escHtml(copyTextOf(it.sym)) + ' 복사">' + COPY_SVG + '</button><small>' + escHtml(copyTextOf(it.sym)) + '</small></span></div></div>';
  }

  function tvCellHTML(it) {
    return '<div class="c-tv"><a class="tv" href="' + chartUrl(it.sym) + '" target="_blank" rel="noopener" title="차트스캐너 차트 열기" aria-label="' + escHtml(it.base) + ' 차트스캐너 차트">' + OUT_SVG + '</a></div>';
  }

  function pctSpan(v) {
    return '<span class="' + clsNum(v) + '">' + escHtml(fmtPct(Number.isFinite(v) ? v : NaN)) + '</span>';
  }

  function aiText(it) {
    const c = it.c;
    if (!c || !Array.isArray(c.items)) return null;
    const items = [...c.items].sort((a, b) => new Date(b.published_at || 0) - new Date(a.published_at || 0));
    const news = items.filter((x) => x.type === 'news' && x.title && x.title.trim().length > 10);
    const goodSocial = items.filter((x) => x.type !== 'news' && x.title && x.title.trim().length >= 16 && /[a-zA-Z가-힣]{3,}/.test(x.title) && !/^\$?[A-Z0-9.]+\s*$/.test(x.title.trim()));
    const picks = [...news, ...goodSocial].slice(0, 2);
    if (!picks.length) return null;
    let text = picks.map((p) => String(p.title).replace(/\s+/g, ' ').trim()).join(' · ');
    if (text.length > 170) text = text.slice(0, 168) + '…';
    return text;
  }

  function rowHTML(it, rank, sortedKey) {
    const onCls = (k) => (sortedKey === k ? ' on' : '');
    if (state.tab === 'social') {
      const c = it.c;
      const ai = aiText(it);
      const count = it.sm;
      const sub = state.src === 'all' ? '<small class="mut"> / 이전 18h ' + (Number(c.mentions_prev) || 0) + '</small>' : '';
      const aiBtn = ai ? '<button type="button" class="ai-b" data-aib="' + escHtml(it.sym) + '" aria-label="' + escHtml(it.base) + ' 언급 이슈 요약 보기">' + AI_SVG + '</button>' : '';
      const sx = it.sx;
      return '<div class="row krow srow" data-ai="' + escHtml(it.sym) + '">' +
        '<div class="n k-rk">' + rank + '</div>' +
        symCellHTML(it) +
        '<div class="n k-sm' + onCls('sm') + '" data-l="언급 24h">' + count + sub + aiBtn + '</div>' +
        '<div class="n k-sx' + onCls('sx') + '" data-l="언급 증가"><span class="' + sx.cls + '">' + escHtml(sx.txt) + '</span></div>' +
        '<div class="n k-pc' + onCls('pc') + '" data-l="가격 24h">' + pctSpan(it.pc) + '</div>' +
        '<div class="n k-o24' + onCls('o24') + '" data-l="OI 24h">' + pctSpan(it.o24) + '</div>' +
        '<div class="n c-u" data-l="OI 규모">' + escHtml(fmtUsd(it.oi_usd)) + '</div>' +
        '<div class="n c-q" data-l="거래대금 24h">' + escHtml(fmtUsd(it.vol_usd)) + '</div>' +
        tvCellHTML(it) + '</div>';
    }
    return '<div class="row krow">' +
      '<div class="n k-rk">' + rank + '</div>' +
      symCellHTML(it) +
      '<div class="n k-o24' + onCls('o24') + '" data-l="OI 24h">' + pctSpan(it.o24) + '</div>' +
      '<div class="n k-pc' + onCls('pc') + '" data-l="가격 24h">' + pctSpan(it.pc) + '</div>' +
      '<div class="n k-price' + onCls('p') + '" data-l="가격">' + escHtml(fmtPrice(it.price)) + '</div>' +
      '<div class="n c-u' + onCls('u') + '" data-l="OI 규모">' + escHtml(fmtUsd(it.oi_usd)) + '</div>' +
      '<div class="n c-q' + onCls('q') + '" data-l="거래대금 24h">' + escHtml(fmtUsd(it.vol_usd)) + '</div>' +
      tvCellHTML(it) + '</div>';
  }

  /* ── 목록 머리 ───────────────────────── */
  function renderListHead(total, shown) {
    const el = $('#k-head');
    if (state.tab === 'social') {
      const s = state.social;
      const t = parseIso(s ? s.generated_at : null);
      let news = 0, social = 0;
      state.socialRows.forEach((r) => { news += Number(r.c.news_24h) || 0; social += Number(r.c.social_24h) || 0; });
      const right = s ? '최근 24시간 글 뉴스 ' + news.toLocaleString('en-US') + '개 · 소셜 ' + social.toLocaleString('en-US') + '개 · ' + (t ? t.hm : '—') + ' 갱신' : '';
      el.innerHTML = '<span><b>소셜 언급</b> 급증 순 <b>' + total + '</b>개</span><span>' + escHtml(right) + '</span>';
    } else {
      const label = state.tab === 'pc' ? '가격 24시간 변화' : 'OI 24시간 변화';
      el.innerHTML = '<span><b>' + label + '</b> 큰 순 · 오르내림 합쳐 <b>' + total + '</b>개</span>';
    }
  }

  /* ── 전체 렌더 ───────────────────────── */
  let lastStatic = [];
  let lastItems = [];

  function renderAll() {
    if (!state.market) return;
    renderHeader();
    renderTabs();

    const items = tabItems();
    lastItems = items;
    const staticItems = items.filter(passStatic);
    lastStatic = staticItems;

    const srcBox = $('#k-src');
    if (srcBox) srcBox.hidden = state.tab !== 'social';
    renderFilterUI(staticItems);
    if (state.fmode === 'C') renderMap(staticItems);

    const visible0 = staticItems.filter(passCross);
    const sorted = sortItems(visible0);
    const total = sorted.length;
    const shownN = Math.min(total, (state.page + 1) * PAGE_SIZE);
    const shown = sorted.slice(0, shownN);

    renderListHead(total, shownN);
    renderTheads();

    const activeKey = (state.sort.dir === 0 || state.sort.key === 'def') ? defaultColKey() : state.sort.key;
    $('#rows').innerHTML = shown.map((it, i) => rowHTML(it, i + 1, activeKey)).join('');
    $('#k-empty').hidden = total !== 0;
    const moreBtn = $('#k-more');
    moreBtn.hidden = !(total > shownN);
    moreBtn.querySelector('button').textContent = '100개 더 보기';
    renderSortSelect();
    hideAiTip();
  }

  function renderSortSelect() {
    const sel = $('#k-sort');
    if (!sel) return;
    const cur = state.sort.dir === 0 ? 'def' : state.sort.key + ':' + (state.sort.dir > 0 ? 'asc' : 'desc');
    let opts;
    if (state.tab === 'social') {
      opts = [['def', '정렬: 기본(급증 순)'], ['sx:desc', '언급 증가 높은 순'], ['sx:asc', '언급 증가 낮은 순'], ['sm:desc', '언급 24h 많은 순'], ['sm:asc', '언급 24h 적은 순'], ['pc:desc', '가격 24h 높은 순'], ['pc:asc', '가격 24h 낮은 순'], ['o24:desc', 'OI 24h 높은 순'], ['o24:asc', 'OI 24h 낮은 순'], ['u:desc', 'OI 규모 큰 순'], ['q:desc', '거래대금 큰 순'], ['s:asc', '이름순']];
    } else {
      opts = [['def', '정렬: 기본(크기순)'], ['o24:desc', 'OI 24h 높은 순'], ['o24:asc', 'OI 24h 낮은 순'], ['pc:desc', '가격 24h 높은 순'], ['pc:asc', '가격 24h 낮은 순'], ['u:desc', 'OI 규모 큰 순'], ['q:desc', '거래대금 큰 순'], ['s:asc', '이름순']];
    }
    sel.innerHTML = opts.map(([v, l]) => '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + l + '</option>').join('');
    sel.dataset.k = 'base';
  }

  /* ── AI 요약 툴팁 ───────────────────────── */
  function showAiTip(it, anchor) {
    const tip = $('#ai-tip');
    const text = aiText(it);
    if (!text) return;
    const t = parseIso(state.social ? state.social.generated_at : null);
    const srcs = [];
    (it.c.items || []).forEach((x) => { if (x.type === 'news' && x.source_name) srcs.push(x.source_name); });
    const srcNote = srcs.length ? '뉴스 ' + Array.from(new Set(srcs)).slice(0, 2).join('·') + ' 포함 ' : '';
    tip.innerHTML = '<b>' + AI_SVG + escHtml(it.base) + ' · 언급 이슈 요약</b>' + escHtml(text) +
      '<small>최근 24시간 수집 글 제목(' + escHtml(srcNote.trim() || '소셜') + ') 기준 · ' + (t ? t.hm : '—') + ' 정리</small>';
    tip.hidden = false;
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let left, top;
    if (anchor && anchor.getBoundingClientRect) {
      const r = anchor.getBoundingClientRect();
      left = Math.min(vw - w - 8, Math.max(8, r.left));
      top = r.bottom + 8;
      if (top + h > vh - 8) top = Math.max(8, r.top - h - 8);
    } else {
      const mx = Number.isFinite(state.lastMouseX) ? state.lastMouseX : 24;
      const my = Number.isFinite(state.lastMouseY) ? state.lastMouseY : 120;
      left = Math.min(vw - w - 8, Math.max(8, mx + 14));
      top = my + 16;
      if (top + h > vh - 8) top = Math.max(8, my - h - 10);
    }
    tip.style.left = Math.max(8, left) + 'px';
    tip.style.top = Math.max(8, top) + 'px';
  }

  function hideAiTip() { const tip = $('#ai-tip'); if (tip) tip.hidden = true; }

  /* ── 이벤트 연결 ───────────────────────── */
  function bindEvents() {
    // 테마
    $('#theme').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      applyTheme(cur);
      renderWatermark();
      if (state.fmode === 'C') renderMap(lastStatic);
    });

    // 탭
    $('#k-tabs').addEventListener('click', (e) => {
      const b = e.target.closest('.tab.k');
      if (!b) return;
      if (state.tab === b.dataset.k) return;
      state.tab = b.dataset.k;
      state.sort = { key: 'def', dir: 0 };
      state.page = 0;
      state.point = null; state.brush = null; state.quad = null; state.level = 0;
      state.cond = { pd: 'any', pa: 0, od: 'any', oa: 0 };
      renderAll();
    });

    // 검색
    let sTimer = null;
    $('#kq').addEventListener('input', (e) => {
      clearTimeout(sTimer);
      sTimer = setTimeout(() => { state.search = e.target.value || ''; state.page = 0; renderAll(); }, 120);
    });

    // 소셜 출처
    $('#k-src').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-src]');
      if (!b) return;
      state.src = b.dataset.src;
      $$('#k-src button').forEach((x) => x.classList.toggle('on', x === b));
      state.page = 0;
      renderAll();
    });

    // OI 규모
    $('#k-oimin').addEventListener('change', (e) => {
      state.oiMin = Number(e.target.value) || 0;
      state.page = 0;
      renderAll();
    });

    // 모바일 정렬
    $('#k-sort').addEventListener('change', (e) => {
      const v = e.target.value;
      if (v === 'def') state.sort = { key: 'def', dir: 0 };
      else {
        const [k, d] = v.split(':');
        state.sort = { key: k, dir: d === 'asc' ? 1 : -1 };
      }
      state.page = 0;
      renderAll();
    });

    // 필터 방식
    $('#k-fmode').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-f]');
      if (!b || b.dataset.f === state.fmode) return;
      state.fmode = b.dataset.f;
      state.quad = null; state.level = 0; state.point = null; state.brush = null;
      state.cond = { pd: 'any', pa: 0, od: 'any', oa: 0 };
      state.page = 0;
      renderAll();
    });

    // 움직임 크기
    $('#ka-lv').addEventListener('change', (e) => {
      state.level = Number(e.target.value) || 0;
      state.page = 0;
      renderAll();
    });

    // 4칸 요약
    $('#kf-A').addEventListener('click', (e) => {
      const b = e.target.closest('.qcell');
      if (!b) return;
      const q = b.dataset.q;
      state.quad = state.quad === q ? null : q;
      state.point = null; state.brush = null;
      state.page = 0;
      if (state.fmode === 'C') renderMap(lastStatic);
      renderAll();
    });

    // 조건 조합
    const condClick = (groupId, field) => (e) => {
      const b = e.target.closest('button[data-d]');
      if (!b) return;
      state.cond[field] = b.dataset.d;
      state.page = 0;
      renderAll();
    };
    $('#kb-pd').addEventListener('click', condClick('#kb-pd', 'pd'));
    $('#kb-od').addEventListener('click', condClick('#kb-od', 'od'));
    $('#kb-pa').addEventListener('change', (e) => { state.cond.pa = Number(e.target.value) || 0; state.page = 0; renderAll(); });
    $('#kb-oa').addEventListener('change', (e) => { state.cond.oa = Number(e.target.value) || 0; state.page = 0; renderAll(); });

    // 필터 지우기
    $('#kf-reset').addEventListener('click', () => { resetCross(); renderAll(); });

    // 정렬 헤더 (위임)
    document.addEventListener('click', (e) => {
      const b = e.target.closest('.th-s');
      if (b && b.dataset.c) { onSortClick(b.dataset.c); }
    });

    // 더 보기
    $('#k-more').addEventListener('click', () => {
      state.page += 1;
      renderAll();
    });

    // 행 액션 (즐겨찾기 · 복사 · AI 버튼)
    $('#rows').addEventListener('click', (e) => {
      const star = e.target.closest('.star');
      if (star) { toggleFav(star.dataset.fav, star); return; }
      const cp = e.target.closest('.cp');
      if (cp) {
        copySymbol(cp.dataset.copy || (cp.getAttribute('aria-label') || '').replace(/ 복사$/, ''), cp);
        return;
      }
      const aib = e.target.closest('.ai-b');
      if (aib) {
        e.stopPropagation();
        const row = aib.closest('.srow');
        const sym = row ? row.dataset.ai : null;
        const it = lastItems.find((x) => x.sym === sym);
        if (it) {
          const tip = $('#ai-tip');
          if (!tip.hidden && tip.dataset.sym === sym) { hideAiTip(); return; }
          showAiTip(it, aib);
          tip.dataset.sym = sym;
        }
      }
    });

    // 행 호버 → AI 요약
    $('#rows').addEventListener('mouseover', (e) => {
      state.lastMouseX = e.clientX; state.lastMouseY = e.clientY;
      const row = e.target.closest('.srow');
      if (!row || !row.dataset.ai) { return; }
      const sym = row.dataset.ai;
      const it = lastItems.find((x) => x.sym === sym);
      if (!it || !aiText(it)) return;
      if (!e.target.closest('.ai-b')) {
        showAiTip(it, null);
        $('#ai-tip').dataset.sym = sym;
      }
    });
    $('#rows').addEventListener('mousemove', (e) => {
      state.lastMouseX = e.clientX; state.lastMouseY = e.clientY;
      const tip = $('#ai-tip');
      if (tip.hidden || !tip.dataset.sym) return;
      const row = e.target.closest ? e.target.closest('.srow') : null;
      if (!row || row.dataset.ai !== tip.dataset.sym) { hideAiTip(); return; }
      const it = lastItems.find((x) => x.sym === tip.dataset.sym);
      if (it && !e.target.closest('.ai-b')) showAiTip(it, null);
    });
    $('#rows').addEventListener('mouseleave', hideAiTip);

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.ai-b') && !e.target.closest('#ai-tip')) hideAiTip();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideAiTip(); });

    // 지도 인터랙션
    const svg = $('#sc');
    let drag = null;
    svg.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      drag = { x0: e.clientX, y0: e.clientY, moved: false };
    });
    svg.addEventListener('pointermove', (e) => {
      const pt = mapEventPoint(e);
      if (drag) {
        const dx = Math.abs(e.clientX - drag.x0), dy = Math.abs(e.clientY - drag.y0);
        if (dx + dy > 8) drag.moved = true;
        if (drag.moved && state.mapDom) {
          const a = mapEventPoint({ clientX: drag.x0, clientY: drag.y0 });
          const b = pt;
          const xL = Math.min(a.x, b.x), xR = Math.max(a.x, b.x);
          const yT = Math.min(a.y, b.y), yB = Math.max(a.y, b.y);
          const pcL = mapInvert(xL, 0, state.mapDom).pc;
          const pcR = mapInvert(xR, 0, state.mapDom).pc;
          const o24T = mapInvert(0, yT, state.mapDom).o24;
          const o24B = mapInvert(0, yB, state.mapDom).o24;
          state._dragRect = { x0: Math.min(pcL, pcR), x1: Math.max(pcL, pcR), y0: Math.min(o24T, o24B), y1: Math.max(o24T, o24B) };
          renderBrushGhost(xL, yT, xR - xL, yB - yT);
        }
        return;
      }
      const near = (mapPts.length ? nearestPoint(pt.x, pt.y) : null);
      const hov = $('#sc-hov');
      if (near) {
        if (hov) { hov.setAttribute('cx', near.x); hov.setAttribute('cy', near.y); hov.removeAttribute('hidden'); }
        showMapTip(near, e);
      } else {
        if (hov) hov.setAttribute('hidden', '');
        hideMapTip();
      }
    });
    svg.addEventListener('pointerup', (e) => {
      if (!drag) return;
      const wasDrag = drag.moved;
      drag = null;
      const pt = mapEventPoint(e);
      if (wasDrag) {
        state.brush = state._dragRect || null;
        state._dragRect = null;
        state.quad = null; state.point = null;
        state.page = 0;
        renderAll();
        return;
      }
      // 클릭: 점 → 코인 하나만, 사분면 → 그 칸만
      const near = mapPts.length ? nearestPoint(pt.x, pt.y) : null;
      if (near) {
        state.point = state.point === near.sym ? null : near.sym;
        state.brush = null;
        state.page = 0;
        renderAll();
        return;
      }
      if (pt.x >= MAP.X0 && pt.x <= MAP.X1 && pt.y >= MAP.Y0 && pt.y <= MAP.Y1) {
        const q = (pt.y < MAP.CY ? (pt.x >= MAP.CX ? 'uu' : 'du') : (pt.x >= MAP.CX ? 'ud' : 'dd'));
        state.quad = state.quad === q ? null : q;
        state.brush = null; state.point = null;
        state.page = 0;
        renderAll();
      }
    });
    svg.addEventListener('pointerleave', () => { hideMapTip(); const h = $('#sc-hov'); if (h) h.setAttribute('hidden', ''); });
    svg.addEventListener('pointercancel', () => { drag = null; state._dragRect = null; });

    window.addEventListener('resize', () => { clearTimeout(window.__wmT); window.__wmT = setTimeout(renderWatermark, 200); });
    setInterval(renderStatus, 30000);
  }

  function renderBrushGhost(x, y, w, h) {
    const svg = $('#sc');
    let r = svg.querySelector('.brush.ghost');
    if (!r) {
      r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      r.setAttribute('class', 'brush ghost');
      svg.appendChild(r);
    }
    r.setAttribute('x', x); r.setAttribute('y', y); r.setAttribute('width', w); r.setAttribute('height', h);
  }

  /* ── 초기화 ───────────────────────── */
  function init() {
    let theme = 'dark';
    try { theme = localStorage.getItem(LS_THEME) === 'light' ? 'light' : 'dark'; } catch (_) { /* ignore */ }
    applyTheme(theme);
    buildFilterUI();
    bindEvents();
    loadData();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
