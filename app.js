/* MX 옵저빙 — 정적 스크리너 (data/market.json 을 읽어 브라우저에서 계산) */
(() => {
  'use strict';

  const DATA_URL = 'data/market.json';
  const SOCIAL_URL = 'data/social.json';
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
    marketBySym: new Map(),
    tab: 'oi',
    view: 'quad',
    // 소셜 탭
    social: null,
    socialRows: [],
    socialSortKey: 'score',
    socialDir: -1,
    socialSearch: '',
    socialFilter: 'all',
    socialFavOnly: false,
    socialOpen: null,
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

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function escAttr(s) { return escHtml(s); }

  function fmtNum(v) {
    return Number.isFinite(v) ? v.toLocaleString('en-US') : '—';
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
    renderPriceTable();
    renderSocial();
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
  async function fetchJson(url) {
    const res = await fetch(url + '?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  async function loadData(showSpin = false) {
    if (showSpin) $('#refreshBtn').classList.add('spin');
    $('#loadError').hidden = true;
    $('#socialError').hidden = true;
    const [mRes, sRes] = await Promise.allSettled([fetchJson(DATA_URL), fetchJson(SOCIAL_URL)]);

    try {
      if (mRes.status === 'rejected') throw mRes.reason;
      const data = mRes.value;
      if (!data || !Array.isArray(data.symbols)) throw new Error('symbols 배열이 없어요');
      state.data = data;
      state.rows = data.symbols.filter((r) => r && r.symbol);
      state.marketBySym = new Map(state.rows.map((r) => [r.symbol, r]));
      // 순위 기준 미리 계산
      buildRanks();
      renderHeaderInfo();
      renderAll();
      renderPriceTable();
    } catch (err) {
      console.error(err);
      $('#loadError').hidden = false;
      $('#loadErrorMsg').textContent = 'data/market.json 을 읽지 못했어요 (' + err.message + ')';
      $('#scanTimeMarket').textContent = '불러오기 실패';
      $('#symbolTotal').textContent = '—';
    }

    if (sRes.status === 'fulfilled') {
      const s = sRes.value;
      if (!s || !Array.isArray(s.coins)) {
        showSocialError('social.json 에 coins 배열이 없어요');
      } else {
        state.social = s;
        state.socialRows = s.coins.filter((c) => c && c.symbol);
        buildSocialRank();
        renderSocialHeader();
        renderSocial();
      }
    } else {
      showSocialError(sRes.reason ? sRes.reason.message : '알 수 없는 오류');
    }
    renderScanNote();
    if (showSpin) $('#refreshBtn').classList.remove('spin');
  }

  function showSocialError(msg) {
    $('#socialError').hidden = false;
    $('#socialErrorMsg').textContent = 'data/social.json 을 읽지 못했어요 (' + msg + ')';
    $('#scanTimeSocial').textContent = '불러오기 실패';
    const tc = $('#socialTabCount');
    tc.hidden = true;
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
    updateScanTimes();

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
    renderScanNote();
    $('#footStats').textContent =
      `${total}종목 · 수집 성공 ${st.ok ?? total}` +
      (st.failed ? ` · 실패 ${st.failed}` : '') +
      (Number.isFinite(st.elapsed_sec) ? ` · 수집 ${Math.round(st.elapsed_sec)}초` : '') +
      (state.social ? ` · 소셜 ${state.socialRows.length}종목` : '');
  }

  function updateScanTimes() {
    if (state.data) {
      $('#scanTimeMarket').textContent = fmtScanTime(state.data.scan_time) + ' · ' + relTime(state.data.scan_time);
    }
    if (state.social) {
      const m = fmtScanTime(state.social.generated_at);
      $('#scanTimeSocial').textContent = m + ' · ' + relTime(state.social.generated_at);
      const st = $('#socialTime');
      if (st) st.textContent = m;
    }
  }

  function renderScanNote() {
    const note = $('#scanNote');
    if (!note) return;
    const m = state.data ? fmtScanTime(state.data.scan_time) : '—';
    const s = state.social ? fmtScanTime(state.social.generated_at) : '—';
    note.textContent = `시세·OI ${m} 갱신 · 소셜 ${s} 갱신 · 1시간 자동 갱신`;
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

  /* ── 소셜 언급 급증 ───────────────────────── */
  const socialRank = new Map();

  function buildSocialRank() {
    socialRank.clear();
    const rows = [...state.socialRows].sort((a, b) =>
      (num(b.score) - num(a.score)) || (num(b.mentions_24h) - num(a.mentions_24h)) || 0);
    rows.forEach((c, i) => socialRank.set(c.symbol, i + 1));
  }

  function renderSocialHeader() {
    const s = state.social;
    if (!s) return;
    const st = s.stats || {};
    $('#socialCoins').textContent = fmtNum(st.coins_with_mentions);
    $('#socialMentions').textContent = fmtNum(st.items_matched_24h);
    $('#socialItems').textContent = fmtNum(st.items_deduped);
    $('#socialSources').textContent = `${st.sources_ok ?? '—'} / ${st.sources_failed ?? '—'}`;
    const tc = $('#socialTabCount');
    tc.hidden = false;
    tc.textContent = `${st.coins_with_mentions ?? state.socialRows.length}종목`;
    updateScanTimes();
    if (s.method) $('#socialMethod').textContent = s.method;

    // 소스 상태 칩
    const bar = $('#sourceBar');
    const order = { news: 0, social: 1, trending: 2 };
    const list = [...(s.sources || [])].sort((a, b) => ((a.ok ? 0 : 1) - (b.ok ? 0 : 1)) || ((order[a.type] ?? 9) - (order[b.type] ?? 9)));
    bar.innerHTML = list.map((src) => {
      const cnt = src.ok
        ? `${src.recent_items != null ? src.recent_items : (src.items || 0)}건`
        : (src.error || '실패');
      const title = src.ok
        ? `${src.name || src.id} · 원문 ${src.items || 0}건 중 최근 창 ${src.recent_items || 0}건`
        : `${src.name || src.id} · 접속 불가: ${src.error || '실패'}`;
      return `<span class="src-chip ${src.ok ? 'ok' : 'fail'}" title="${escAttr(title)}">` +
        `<i class="src-dot"></i><span class="src-name">${escHtml(src.name || src.id)}</span>` +
        `<b>${escHtml(cnt)}</b></span>`;
    }).join('');

    // CoinGecko 트렌딩 스트립
    const tcard = $('#trendingCard');
    const tlist = $('#trendingList');
    const trs = Array.isArray(s.trending) ? s.trending : [];
    if (!trs.length) {
      tcard.hidden = true;
    } else {
      tcard.hidden = false;
      tlist.innerHTML = trs.map((t) => {
        const sym = t.symbol;
        const label = sym ? baseOf(sym) : (t.cg_symbol || t.name || '?');
        const pct = Number(t.price_change_24h);
        const pctTxt = Number.isFinite(pct) ? `<span class="tr-pct ${dirClass(pct)}">${fmtPct(pct, 1)}</span>` : '';
        const inner = `<span class="tr-rank">${t.rank}</span><b>${escHtml(label)}</b>` +
          `<span class="tr-name">${escHtml(t.name || '')}</span>${pctTxt}`;
        return sym
          ? `<button type="button" class="tr-chip-btn" data-trending="${escAttr(sym)}" title="${escAttr((t.name || '') + ' · CoinGecko #' + t.rank + ' 트렌딩 · 눌러서 이 코인만 보기')}">${inner}</button>`
          : `<span class="tr-chip-btn is-off" title="바이낸스 USDT-M 무기한 상장 종목이 아님">${inner}</span>`;
      }).join('');
    }
  }

  function socialFiltered() {
    const q = state.socialSearch.trim().toUpperCase();
    return state.socialRows.filter((c) => {
      if (state.socialFilter === 'news' && !(c.news_24h > 0)) return false;
      if (state.socialFilter === 'social' && !(c.social_24h > 0)) return false;
      if (state.socialFilter === 'trending' && !c.trending_rank) return false;
      if (state.socialFavOnly && !favs.has(c.symbol)) return false;
      if (q) {
        const base = baseOf(c.symbol).toUpperCase();
        if (!base.includes(q) && !String(c.symbol).toUpperCase().includes(q)) return false;
      }
      return true;
    });
  }

  function socialVal(c, key) {
    if (key === 'pc' || key === 'o24') {
      const m = state.marketBySym.get(c.symbol);
      const v = m ? Number(m[key]) : NaN;
      return Number.isFinite(v) ? v : -Infinity;
    }
    const v = Number(c[key]);
    return Number.isFinite(v) ? v : -Infinity;
  }

  function sortSocial(rows) {
    const key = state.socialSortKey;
    const dir = state.socialDir;
    return [...rows].sort((a, b) => {
      if (key === 'symbol') return baseOf(a.symbol).localeCompare(baseOf(b.symbol)) * dir;
      if (key === 'rank') return ((socialRank.get(a.symbol) || 1e9) - (socialRank.get(b.symbol) || 1e9));
      const av = socialVal(a, key);
      const bv = socialVal(b, key);
      if (av === bv) return 0;
      return (av < bv ? -1 : 1) * dir;
    });
  }

  function srcShort(it) {
    if (!it) return '';
    if (it.type === 'social') return '소셜';
    return '뉴스';
  }

  function socialRowHtml(c, idx) {
    const sym = String(c.symbol);
    const base = baseOf(sym);
    const isFav = favs.has(sym);
    const m = state.marketBySym.get(sym) || {};
    const pc = Number(m.pc);
    const o24 = Number(m.o24);
    const tr = c.trending_rank
      ? `<span class="tr-chip" title="CoinGecko 검색 트렌딩 #${c.trending_rank}">CG #${c.trending_rank}</span>` : '';
    const hasM = c.mentions_24h > 0;
    const surge = Number.isFinite(c.surge) ? c.surge : null;
    const surgeCls = surge == null ? 'flat' : (surge >= 2 ? 'hot' : surge >= 1.15 ? 'warm' : 'cool');
    const surgeTxt = surge == null ? '—' : '×' + surge.toFixed(2);
    const surgeTip = surge == null ? '최근 언급 없음'
      : `최근 6h 시간당 ${Number(c.recent_rate || 0).toFixed(2)}건 ÷ 직전 시간당 ${Number(c.baseline_rate || 0).toFixed(2)}건` +
        (c.capped ? ` · 수집 구간 ${c.coverage_hours}시간` : '');
    const items = Array.isArray(c.items) ? c.items : [];
    const top = items[0];
    let titleCell;
    if (top) {
      const url = top.url || '#';
      titleCell = `<div class="soc-title-wrap">` +
        `<a class="soc-title-link" href="${escAttr(url)}" target="_blank" rel="noopener noreferrer" title="${escAttr(top.title)}">${escHtml(top.title)}</a>` +
        `<span class="soc-meta"><span class="src-tag ${top.type === 'social' ? 'social' : 'news'}">${escHtml(top.publisher || top.source_name || srcShort(top))}</span>` +
        `<span class="muted">${relTime(top.published_at)}</span>` +
        (items.length > 1 ? `<button type="button" class="text-btn soc-more" data-act="soc-more" data-sym="${escAttr(sym)}">외 ${items.length - 1}건 ${state.socialOpen === sym ? '접기' : '보기'}</button>` : '') +
        `</span></div>`;
    } else {
      titleCell = `<div class="soc-title-wrap"><span class="muted">최근 24시간 언급 글 없음 · CoinGecko 트렌딩에만 올라옴</span></div>`;
    }
    const open = state.socialOpen === sym && items.length > 1;
    const detail = open
      ? `<tr class="social-detail-row" data-detail="${escAttr(sym)}"><td colspan="11">` +
          `<div class="soc-detail-head"><b>${escHtml(base)} 최근 24시간 언급 ${c.mentions_24h}건</b>` +
          `<span class="muted">뉴스 ${c.news_24h} · 소셜 ${c.social_24h}${c.capped ? ` · 수집 구간 ${c.coverage_hours}시간(페이지 상한)` : ''}</span>` +
          `<button type="button" class="text-btn" data-act="soc-close">닫기</button></div>` +
          `<ul class="soc-detail-list">` +
          items.map((it) => (
            `<li><span class="src-tag ${it.type === 'social' ? 'social' : 'news'}">${escHtml(it.publisher || it.source_name || srcShort(it))}</span>` +
            `<a href="${escAttr(it.url || '#')}" target="_blank" rel="noopener noreferrer">${escHtml(it.title)}</a>` +
            `<span class="muted">${relTime(it.published_at)}</span></li>`
          )).join('') +
          `</ul></td></tr>`
      : '';
    return (
      `<tr data-sym="${escAttr(sym)}" class="${isFav ? 'fav' : ''}">` +
        `<td class="c-rank" data-label="순위">${socialRank.get(sym) ?? idx + 1}</td>` +
        `<td class="c-fav"><button type="button" class="star ${isFav ? 'on' : ''}" data-act="fav" aria-pressed="${isFav}" title="즐겨찾기" aria-label="${escAttr(base)} 즐겨찾기">${isFav ? '★' : '☆'}</button></td>` +
        `<td class="c-sym" data-label="코인"><div class="sym-cell">` +
          `<a class="coin-link" href="${chartUrl(sym)}" target="_blank" rel="noopener noreferrer" title="트레이딩뷰 차트 열기">` +
            `<span class="sym-base">${escHtml(base)}</span><span class="sym-quote">USDT</span></a>${tr}` +
        `</div></td>` +
        `<td class="c-num" data-label="언급 24h"><span class="num ${hasM ? '' : 'flat'}">${fmtNum(c.mentions_24h)}</span></td>` +
        `<td class="c-num" data-label="최근 6h"><span class="num ${c.mentions_6h > 0 ? 'up' : 'flat'}">${fmtNum(c.mentions_6h)}</span></td>` +
        `<td class="c-num" data-label="급증"><span class="surge-chip ${surgeCls}" title="${escAttr(surgeTip)}">${surgeTxt}</span></td>` +
        `<td class="c-num" data-label="점수"><span class="num">${Number.isFinite(c.score) ? Number(c.score).toFixed(1) : '—'}</span></td>` +
        `<td class="c-num c-pc" data-label="가격 24h"><span class="num ${dirClass(pc)}">${Number.isFinite(pc) ? fmtPct(pc) : '—'}</span></td>` +
        `<td class="c-num c-o24" data-label="OI 24h"><span class="num ${dirClass(o24)}">${Number.isFinite(o24) ? fmtPct(o24) : '—'}</span></td>` +
        `<td class="c-title" data-label="최근 제목">${titleCell}</td>` +
        `<td class="c-act">` +
          `<button type="button" class="mini-btn copy" data-act="copy" title="${copyText(sym)} 복사">복사</button>` +
          `<a class="mini-btn" href="${chartUrl(sym)}" target="_blank" rel="noopener noreferrer" title="트레이딩뷰 차트">차트</a>` +
        `</td>` +
      `</tr>` + detail
    );
  }

  function renderSocial() {
    const body = $('#socialBody');
    if (!body) return;
    if (!state.social) return;
    const base = socialFiltered();
    const rows = sortSocial(base);
    body.innerHTML = rows.map((c, i) => socialRowHtml(c, i)).join('');
    $('#socialEmpty').hidden = rows.length > 0;
    const filtered = state.socialFilter !== 'all' || state.socialFavOnly || state.socialSearch.trim() !== '';
    $('#socialResultCount').textContent =
      `${rows.length.toLocaleString('en-US')}종목 표시 중 · 전체 ${state.socialRows.length}종목`;
    $('#socialResetBtn').hidden = !filtered;
    const table = $('#socialTable');
    $$('th[data-sort]', table).forEach((th) => {
      th.classList.remove('sorted-asc', 'sorted-desc');
      if (th.dataset.sort === state.socialSortKey) th.classList.add(state.socialDir > 0 ? 'sorted-asc' : 'sorted-desc');
    });
  }

  function resetSocialFilter() {
    state.socialSearch = '';
    const inp = $('#socialSearch');
    if (inp) inp.value = '';
    $('#socialSearchClear').hidden = true;
    state.socialFilter = 'all';
    $$('[data-soc]').forEach((b) => b.classList.toggle('is-active', b.dataset.soc === 'all'));
    state.socialFavOnly = false;
    $('#socialFavFilter').classList.remove('is-active');
    $('#socialFavFilter').setAttribute('aria-pressed', 'false');
    state.socialOpen = null;
    renderSocial();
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

    // 눈금·격자 — 격자선은 전부 긋고, 라벨은 서로 겹치지 않는 간격일 때만 표시한다.
    const ticks = [0.5, 1, 2, 3, 5, 10, 20, 30, 50, 100, 150, 200, 300, 500];
    const xTicks = ticks.filter((t) => t <= maxPc);
    const yTicks = ticks.filter((t) => t <= maxOi);
    const xLabelPos = []; // 이미 놓은 x 라벨 위치(px)
    const yLabelPos = [];
    const X_MIN_GAP = 48;
    const Y_MIN_GAP = 19;
    xTicks.forEach((t) => {
      [t, -t].forEach((v) => {
        const x = cx + tx(v);
        parts.push(`<line class="grid-line" x1="${x.toFixed(1)}" y1="${MAP.t}" x2="${x.toFixed(1)}" y2="${MAP.t + plotH}"></line>`);
        const inBounds = x > MAP.l + 24 && x < MAP.l + plotW - 24;
        const tooClose = xLabelPos.some((lx) => Math.abs(lx - x) < X_MIN_GAP);
        if (inBounds && !tooClose) {
          xLabelPos.push(x);
          parts.push(`<text x="${x.toFixed(1)}" y="${MAP.t + plotH + 18}" text-anchor="middle">${v > 0 ? '+' : ''}${v}%</text>`);
        }
      });
    });
    yTicks.forEach((t) => {
      [t, -t].forEach((v) => {
        const y = cy - ty(v); // OI 양수(+)가 위로 가도록 y축 방향 고정
        parts.push(`<line class="grid-line" x1="${MAP.l}" y1="${y.toFixed(1)}" x2="${MAP.l + plotW}" y2="${y.toFixed(1)}"></line>`);
        const inBounds = y > MAP.t + 12 && y < MAP.t + plotH - 8;
        const tooClose = yLabelPos.some((ly) => Math.abs(ly - y) < Y_MIN_GAP);
        if (inBounds && !tooClose) {
          yLabelPos.push(y);
          parts.push(`<text x="${MAP.l - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end">${v > 0 ? '+' : ''}${v}%</text>`);
        }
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
      const y = cy - ty(o24); // 가격 양수는 오른쪽, OI 양수는 위 — 사분면 배경·라벨과 방향 일치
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
        if (tab === 'social') renderSocial();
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
        return;
      }
      const more = e.target.closest('[data-act="soc-more"]');
      if (more) {
        const sym = more.dataset.sym;
        state.socialOpen = state.socialOpen === sym ? null : sym;
        renderSocial();
        return;
      }
      if (e.target.closest('[data-act="soc-close"]')) {
        state.socialOpen = null;
        renderSocial();
      }
    });

    // 소셜 탭 컨트롤
    const sSearch = $('#socialSearch');
    sSearch.addEventListener('input', () => {
      state.socialSearch = sSearch.value;
      $('#socialSearchClear').hidden = !sSearch.value;
      state.socialOpen = null;
      renderSocial();
    });
    $('#socialSearchClear').addEventListener('click', () => {
      sSearch.value = '';
      state.socialSearch = '';
      $('#socialSearchClear').hidden = true;
      state.socialOpen = null;
      sSearch.focus();
      renderSocial();
    });
    $$('[data-soc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.socialFilter = btn.dataset.soc || 'all';
        $$('[data-soc]').forEach((b) => b.classList.toggle('is-active', b === btn));
        state.socialOpen = null;
        renderSocial();
      });
    });
    $('#socialFavFilter').addEventListener('click', () => {
      state.socialFavOnly = !state.socialFavOnly;
      $('#socialFavFilter').classList.toggle('is-active', state.socialFavOnly);
      $('#socialFavFilter').setAttribute('aria-pressed', state.socialFavOnly ? 'true' : 'false');
      renderSocial();
    });
    $('#socialResetBtn').addEventListener('click', resetSocialFilter);
    $('#socialEmptyReset').addEventListener('click', resetSocialFilter);
    $('#socialRetryBtn').addEventListener('click', () => loadData(true));
    $$('#socialTable th[data-sort]').forEach((th) => th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.socialSortKey === key) state.socialDir = -state.socialDir;
      else { state.socialSortKey = key; state.socialDir = key === 'symbol' ? 1 : -1; }
      renderSocial();
    }));
    $('#trendingList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-trending]');
      if (!btn) return;
      const sym = btn.dataset.trending;
      const base = baseOf(sym);
      state.socialSearch = base;
      sSearch.value = base;
      $('#socialSearchClear').hidden = false;
      state.socialFilter = 'all';
      $$('[data-soc]').forEach((b) => b.classList.toggle('is-active', b.dataset.soc === 'all'));
      state.socialOpen = null;
      renderSocial();
      $('#socialTable').scrollIntoView({ behavior: 'smooth', block: 'start' });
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
  function initialTab() {
    let t = null;
    try { t = new URLSearchParams(location.search).get('tab'); } catch (_) { /* 무시 */ }
    if (!t) t = (location.hash || '').replace('#', '');
    return (t === 'social' || t === 'price' || t === 'oi') ? t : 'oi';
  }

  function init() {
    let theme = 'dark';
    try { theme = localStorage.getItem(LS_THEME) || 'dark'; } catch (_) { /* 무시 */ }
    applyTheme(theme === 'light' ? 'light' : 'dark');
    bind();
    loadData();
    const t = initialTab();
    if (t !== 'oi') {
      const btn = document.querySelector(`.tab[data-tab="${t}"]`);
      if (btn) btn.click();
    }
    setInterval(updateScanTimes, 60000); // '방금 · N분 전' 표시 주기 갱신
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
