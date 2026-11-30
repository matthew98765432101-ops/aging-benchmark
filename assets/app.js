/* =========================================================================
   Aging Benchmark — static single-page app
   - Data: window.AB_DATA, set by the classic <script src="data.js"> tag
     (no fetch, so the site works from file:// and on GitHub Pages).
   - Routing: hash based (#/, #/tasks, #/tasks/<id>, #/leaderboard/<task>/<board>,
     #/side-by-side, #/submit, #/faq).
   - The submission flow is simulated in the browser; nothing is uploaded.
   ========================================================================= */
(function () {
  'use strict';

  /* ---------- Constants ---------- */
  const FM_COLORS = {
    scGPT: '#0072B2', UCE: '#D55E00', Geneformer: '#009E73', scFoundation: '#E69F00',
    GeneCompass: '#CC79A7', SCimilarity: '#56B4E9', scPRINT: '#882255'
  };
  const TYPE_LABEL = { fm: 'FM', baseline: 'Baseline', specialist: 'Specialist' };
  const TYPE_TIP = 'Method family: single-cell foundation model (FM), general baseline, or task specialist.';
  const RANK_TIP = 'Official rank on this board, by Score (higher is better). Rows always stay in this order; tied methods share a rank (for example 2.5).';
  /** Direction mark for a column header: ↑ higher is better, ↓ lower is better. */
  const dirMark = (dir) => '<span class="dir" aria-label="' + (dir === 'lower' ? 'lower is better' : 'higher is better') + '">' + (dir === 'lower' ? '↓' : '↑') + '</span>';
  const TYPE_ORDER = ['fm', 'baseline', 'specialist'];
  const TYPE_PLURAL = { fm: 'FMs', baseline: 'Baselines', specialist: 'Specialists' };
  /* Home hero copy (presentation only; all numbers come from data.js) */
  const HERO = {
    title: 'Benchmarking Foundation Models Across Aging Biology',
    lede: 'Evaluating how well single-cell foundation models capture biological aging and generalize across cohorts, cell types, and perturbation contexts.'
  };
  /* Step titles for the scoring paragraphs of data.js (same order as D.scoring) */
  const SCORING_STEPS = ['Relative score per metric', 'Negative scores are compressed', 'Aspects, units and boards', 'Ranks and the task total'];
  /* FAQ sections: questions are matched by their text; anything unmatched goes to "More questions" */
  const FAQ_GROUPS = [
    { id: 'scoring', title: 'Scoring and ranking', match: /overall winner|score of 0|confidence intervals|partial results/i },
    { id: 'data', title: 'Data and evaluation', match: /test labels|numbers come from/i },
    { id: 'prototype', title: 'This prototype', match: /submission page/i }
  ];

  const D = window.AB_DATA;
  const app = document.getElementById('main');
  const tooltip = document.getElementById('tooltip');

  /* In-memory UI state (kept across route changes, never persisted) */
  const state = {
    queries: {},          // board key -> search text
    types: {},            // board key -> method-family filter ('all' | 'fm' | 'baseline' | 'specialist')
    sbsSel: [],           // side-by-side: highlighted model rows
    lastPageKey: null,
    submit: { team: '', track: 'representation', task: null, file: null, runToken: 0, running: false, history: [] }
  };

  /* ---------- Small utilities ---------- */
  const arr = (v) => (Array.isArray(v) ? v : []);
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const has = (s) => s != null && String(s).trim() !== '';
  const decOf = (b) => (b && Number.isInteger(b.decimals) && b.decimals >= 0 && b.decimals <= 8 ? b.decimals : 3);
  const decOfMetric = (b, k, d) => { const x = obj(b && b.metric_decimals)[k]; return Number.isInteger(x) ? x : d; };

  /** Fixed-decimal number with a true minus sign; null -> em dash; strings pass through. */
  function fmt(v, d) {
    if (!isNum(v)) return has(v) ? esc(v) : '—';
    // A tiny negative keeps its sign (e.g. −0.0000) so its place below the reference line reads correctly
    const s = (v === 0 ? 0 : v).toFixed(d == null ? 3 : d);
    return s.replace(/^-/, '−');
  }
  /** Ranks: integers when whole, else one decimal. */
  function fmtRank(r) {
    if (!isNum(r)) return '—';
    return Number.isInteger(r) ? String(r) : r.toFixed(1);
  }
  /** Raw metric values: integers grouped, tiny values in exponent form. */
  function fmtRaw(v, d) {
    if (!isNum(v)) return has(v) ? esc(v) : '—';
    if (Number.isInteger(v)) return v.toLocaleString('en-US');
    if (v !== 0 && Math.abs(v) < Math.pow(10, -d)) return v.toExponential(2).replace(/^-/, '−');
    return fmt(v, d);
  }
  function fmtTau(t) {
    if (isNum(t)) return { text: t.toFixed(2), word: false };
    if (t === 'IDENTICAL_BY_CONSTRUCTION') return { text: 'same rule by construction', word: true };
    return { text: has(t) ? String(t) : '—', word: has(t) };
  }
  function fmtBytes(n) {
    if (!isNum(n)) return '';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0; let x = n;
    while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
    return (i === 0 ? x : x.toFixed(1)) + ' ' + u[i];
  }
  /** Plain text -> paragraphs (blank line separates paragraphs). */
  function paras(text) {
    if (!has(text)) return '';
    return String(text).split(/\n\s*\n/).map((p) => '<p>' + esc(p.trim()) + '</p>').join('');
  }
  function tipBtn(text) {
    return has(text) ? '<button type="button" class="tip" data-tip="' + esc(text) + '" aria-label="' + esc(text) + '">i</button>' : '';
  }
  function toast(msg) {
    const box = document.getElementById('toasts');
    if (!box) return;
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(() => t.remove(), 3200);
  }

  /* ---------- Data accessors ---------- */
  const tasks = () => arr(D && D.tasks);
  const taskById = (id) => tasks().find((t) => t && t.id === id);
  const taskName = (t) => 'Task ' + (t.number != null ? t.number : '');
  function findBoard(t, id) {
    const main = arr(t.boards).find((b) => b && b.id === id);
    if (main) return { board: main, secondary: false };
    const sec = arr(t.secondary_boards).find((b) => b && b.id === id);
    return sec ? { board: sec, secondary: true } : null;
  }
  function unitLabel(b, id) {
    const u = arr(b.units).find((x) => x && (x.id === id || x.label === id));
    return u ? (u.label || u.id) : id;
  }

  /* ---------- Shared bits of markup ---------- */
  function dot(r, noSpacer) {
    const isFm = r && (r.type === 'fm' || r.fm);
    if (!isFm && noSpacer) return '';
    const color = isFm ? (FM_COLORS[r.fm] || '#7B809A') : 'transparent';
    return '<span class="dot" style="background:' + color + '"' + (isFm ? ' title="' + esc(r.fm || 'Foundation model') + '"' : '') + ' aria-hidden="true"></span>';
  }
  function typeChip(r) {
    const t = TYPE_LABEL[r && r.type] ? r.type : null;
    if (!t) return '<span class="faint">—</span>';
    const title = t === 'fm' && r.fm ? ' title="Foundation model: ' + esc(r.fm) + '"' : '';
    return '<span class="chip chip-' + t + '"' + title + '>' + TYPE_LABEL[t] + '</span>';
  }
  function methodCell(r) {
    const adapt = has(r.adaptation) && r.adaptation !== '—' ? '<div class="madapt">' + esc(r.adaptation) + '</div>' : '';
    return '<div class="mname">' + dot(r) + '<span>' + esc(r.method || '—') + '</span></div>' + adapt;
  }
  function rankBadge(r) {
    return '<span class="rank' + (isNum(r) && r <= 3 ? ' top' : '') + '">' + fmtRank(r) + '</span>';
  }
  function infoBox(title, items) {
    const list = arr(items).filter(has);
    if (!list.length) return '';
    return '<div class="info-box">' + (title ? '<div class="ib-title">' + esc(title) + '</div>' : '') +
      '<ul>' + list.map((n) => '<li>' + esc(n) + '</li>').join('') + '</ul></div>';
  }

  /** Metric chips of a task's aspects, with the direction mark. */
  function aspectChips(t) {
    return arr(t.aspects).map((a) => '<span class="chip chip-metric" title="' + esc(a.label || a.key) + '">' + esc(a.metric || a.label || a.key) +
      (has(a.direction) ? ' ' + dirMark(/lower/.test(a.direction) ? 'lower' : 'higher') : '') + '</span>').join('');
  }

  /** Hero schematic (illustration, not data): cell states along an aging trajectory,
      in the training context and after the context changes. Deterministic scatter. */
  function heroFigure() {
    let seed = 20261130;
    const rnd = () => {   // mulberry32
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const gauss = () => { let u = 0; let v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    const COLS = ['#5366A8', '#7663B5', '#4D9A9B'];
    const CORAL = '#D87963';
    // [cx, cy, sx, sy, colour] — three cell states per context; the new context is shifted and reshaped
    const clusters = [[80, 236, 19, 13, 0], [150, 170, 17, 14, 1], [220, 104, 18, 12, 2],
      [354, 226, 23, 12, 0], [428, 180, 15, 18, 1], [492, 112, 21, 14, 2]];
    let dots = '';
    clusters.forEach((c, ci) => {
      for (let i = 0; i < 24; i++) {
        const x = c[0] + gauss() * c[2]; const y = c[1] + gauss() * c[3];
        dots += '<circle class="hf-dot" style="--d:' + (ci * 80 + i * 10) + 'ms" cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) +
          '" r="' + (2.3 + rnd() * 1.4).toFixed(2) + '" fill="' + COLS[c[4]] + '" fill-opacity="' + (0.32 + rnd() * 0.36).toFixed(2) + '"/>';
      }
    });
    const ticks = []; for (let x = 16; x <= 544; x += 66) ticks.push('M' + x + ' 325V335');
    const pt = (x, y, d, hollow) => '<circle class="hf-pt" style="--d:' + d + 'ms" cx="' + x + '" cy="' + y + '" r="' + (hollow ? 4.2 : 4.6) + '" fill="' +
      (hollow ? '#FFFFFF' : CORAL) + '" stroke="' + CORAL + '" stroke-width="' + (hollow ? 2 : 0) + '"/>';
    return '<svg viewBox="0 0 560 360" role="img" aria-label="Schematic: dots for cells in three states along an aging trajectory, in a training context and in a new context.">' +
      '<rect class="hf-panel" x="16" y="34" width="248" height="268" rx="10"/><rect class="hf-panel" x="296" y="34" width="248" height="268" rx="10"/>' +
      '<text class="hf-label" x="30" y="56">Training context</text><text class="hf-label" x="310" y="56">New context</text>' +
      '<text class="hf-small" x="30" y="290">fit here</text><text class="hf-small" x="310" y="290">evaluated here</text>' +
      dots +
      '<path class="hf-traj" d="M60 262C92 232 122 196 150 170S200 120 244 86" stroke="' + CORAL + '" stroke-width="2.6" fill="none" stroke-linecap="round"/>' +
      '<path class="hf-traj b" d="M332 252C366 228 398 200 428 180S474 132 516 96" stroke="' + CORAL + '" stroke-width="2.2" fill="none" stroke-dasharray="6 5" stroke-linecap="round" opacity=".85"/>' +
      pt(80, 236, 1500) + pt(150, 170, 1650) + '<rect class="hf-pt" style="--d:1800ms" x="239" y="81" width="10" height="10" rx="1.5" fill="' + CORAL + '"/>' +
      pt(354, 226, 2300, true) + pt(428, 180, 2450, true) + pt(492, 112, 2600, true) +
      '<path d="M270 168H288M283 163l5 5-5 5" stroke="#8A94A6" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M16 330H544" stroke="#D9DEE7" stroke-width="1.8"/><path d="' + ticks.join('') + '" stroke="#9AA5B5" stroke-width="1.8"/>' +
      '<text class="hf-small" x="16" y="352">younger</text><text class="hf-small" x="544" y="352" text-anchor="end">older</text>' +
      '</svg>';
  }

  /** Scoring figure: the shared score axis from −1 to 1 with the reference (0) and the ideal (1). */
  function scoreFigure() {
    const X = (s) => 320 + 270 * s;
    const ticks = [-1, -0.5, 0, 0.5, 1].map((s) => '<path d="M' + X(s) + ' 74V86" stroke="#9AA5B5" stroke-width="1.8"' + (s === -1 ? ' stroke-dasharray="2 2"' : '') + '/>' +
      '<text class="sf-num" x="' + X(s) + '" y="104" text-anchor="middle">' + (s < 0 ? '−' : '') + Math.abs(s) + '</text>').join('');
    return '<svg viewBox="0 0 640 150" role="img" aria-label="Score axis: 0 is the reference, 1 is the ideal, negative scores are compressed so that r = −1 becomes −0.5.">' +
      // userSpaceOnUse: a horizontal line has a zero-height bounding box, so a bounding-box gradient would not render
      '<defs><linearGradient id="sf-pos" gradientUnits="userSpaceOnUse" x1="' + X(0) + '" y1="0" x2="' + X(1) + '" y2="0">' +
      '<stop offset="0" stop-color="#AEB8DC"/><stop offset="1" stop-color="#5366A8"/></linearGradient></defs>' +
      '<path d="M' + X(-1) + ' 80H' + X(0) + '" stroke="#D9DEE7" stroke-width="6" stroke-dasharray="4 4"/>' +
      '<path d="M' + X(0) + ' 80H' + X(1) + '" stroke="url(#sf-pos)" stroke-width="6" stroke-linecap="round"/>' + ticks +
      '<circle cx="' + X(0) + '" cy="80" r="8" fill="#FFFFFF" stroke="#5366A8" stroke-width="2.4"/>' +
      '<circle cx="' + X(1) + '" cy="80" r="8" fill="#5366A8"/>' +
      '<text class="sf-cap" x="' + X(0) + '" y="50" text-anchor="middle">Reference</text>' +
      '<text class="sf-cap" x="' + X(1) + '" y="50" text-anchor="end">Ideal</text>' +
      '<text class="sf-txt" x="' + X(-0.5) + '" y="62" text-anchor="middle">r = −1 → −0.5</text>' +
      '<path d="M' + X(-0.5) + ' 66V72" stroke="#9AA5B5" stroke-width="1.2"/>' +
      '<text class="sf-txt" x="' + X(-0.5) + '" y="134" text-anchor="middle">Worse than the reference (compressed)</text>' +
      '<text class="sf-txt" x="' + X(0.5) + '" y="134" text-anchor="middle">Better than the reference</text>' +
      '</svg>';
  }

  /** Score glyph: value plus a bar on the board's own axis; the tick marks score 0. */
  function scoreAxis(values) {
    let lo = 0; let hi = 1;
    values.forEach((v) => { if (isNum(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
    return { lo: lo, hi: hi };
  }
  function scoreGlyph(v, ax, d) {
    if (!isNum(v)) return '<div class="sc"><span class="num faint">—</span></div>';
    const span = ax.hi - ax.lo || 1;
    const z = ((0 - ax.lo) / span) * 100;
    const x = ((v - ax.lo) / span) * 100;
    const left = Math.min(z, x).toFixed(2);
    const width = Math.abs(x - z).toFixed(2);
    return '<div class="sc"><span class="bar" aria-hidden="true">' +
      '<span class="fill' + (v < 0 ? ' neg' : '') + '" style="left:' + left + '%;width:' + width + '%"></span>' +
      '<span class="zero" style="left:' + z.toFixed(2) + '%"></span></span>' +
      '<span class="num">' + fmt(v, d) + '</span></div>';
  }

  /* =======================================================================
     Pages
     ======================================================================= */

  /* ---------- Home ---------- */
  function renderHome() {
    const m = obj(D.meta); const h = obj(D.home);
    const spec = has(m.spec_version) ? 'Leaderboard spec ' + esc(m.spec_version) : 'Leaderboard';

    /* Hero */
    const hero = '<section class="hero-band bleed"><div class="hero"><div>' +
      '<div class="eyebrow">' + esc(m.name || 'Aging Benchmark') + ' · ' + spec + '</div>' +
      '<h1>' + esc(HERO.title) + '</h1><p class="lede">' + esc(HERO.lede) + '</p>' +
      '<div class="btn-row"><a class="btn" href="#/leaderboard">Explore Leaderboard <span class="arr" aria-hidden="true">→</span></a>' +
      '<a class="btn secondary" href="#/tasks">Explore Tasks</a></div>' +
      '<div class="meta-line"><span>Real results from the frozen release</span><span class="sim">Submissions on this site are simulated</span></div>' +
      '</div><figure class="card hero-figure">' + heroFigure() +
      '<figcaption><b>Schematic</b><span>An illustration, not data: cell states along an aging trajectory, scored in the context a model was fit in and again after the context changes.</span></figcaption>' +
      '</figure></div></section>';

    /* A. Benchmark at a glance (values from data.js) */
    const stats = arr(h.stats).map((s) => (
      '<div class="stat"><div class="v">' + esc(s && s.value) + '</div><div class="l">' + esc(s && s.label) + '</div></div>'
    )).join('');

    /* B. Tasks */
    const cards = tasks().map((t) => {
      const nb = arr(t.boards).length;
      const chips = aspectChips(t);
      return '<a class="task-card" href="#/leaderboard/' + encodeURIComponent(t.id) + '/overall">' +
        '<div class="tc-top"><span class="tn"><i>' + esc(t.number) + '</i>' + esc(taskName(t)) + '</span>' +
        '<span class="nb">' + nb + ' board' + (nb === 1 ? '' : 's') + '</span></div>' +
        '<h3>' + esc(t.title || '') + '</h3><p class="q">' + esc(t.question || '') + '</p>' +
        (has(t.data) ? '<p class="ctx"><b>Data</b>' + esc(t.data) + '</p>' : '') +
        (chips ? '<div class="aspects">' + chips + '</div>' : '') +
        '<span class="go">View leaderboard <span class="arr" aria-hidden="true">→</span></span></a>';
    }).join('');

    /* C. Scoring framework (text of the steps is the scoring text of data.js) */
    const sc = arr(D.scoring).filter(has);
    const steps = sc.slice(0, SCORING_STEPS.length).map((p, i) => '<li><b>' + esc(SCORING_STEPS[i]) + '.</b> ' + esc(p) + '</li>').join('');
    const rest = sc.slice(SCORING_STEPS.length).map((p) => '<p>' + esc(p) + '</p>').join('');
    const scale = tasks().map((t) => (
      '<div class="scale-row"><div class="tnum">' + esc(taskName(t)) + '</div>' +
      '<div class="ttitle">' + esc(t.title || '') + '</div>' +
      '<div class="scale-line"><span class="from">' + esc(t.reference || '—') + '</span>' +
      '<span class="rail"><i></i></span><span class="to">' + esc(t.ideal || '—') + '</span></div></div>'
    )).join('');
    const scoring = '<section class="section" aria-labelledby="h-scoring"><div class="section-head"><div>' +
      '<div class="eyebrow">Scoring framework</div><h2 id="h-scoring">Every score sits between a reference and an ideal</h2>' +
      '<p>Within a task, each metric is scored against a trivial reference measured on the same test data. Scores are not combined across tasks.</p></div>' +
      '<a class="more-link" href="#/faq">Scoring rules and FAQ →</a></div>' +
      '<div class="score-grid"><div class="score-col"><div class="card score-fig"><div class="eyebrow">The score axis</div>' + scoreFigure() +
        '<div class="formulas">' +
          '<div class="formula"><span>Higher-is-better metric ' + dirMark('higher') + '</span><code>r = (m − m_ref) / (m_ideal − m_ref)</code></div>' +
          '<div class="formula"><span>Lower-is-better metric ' + dirMark('lower') + '</span><code>r = 1 − m / m_ref</code></div>' +
          '<div class="formula"><span>Negative scores</span><code>s = r / (1 + |r|)</code></div>' +
        '</div></div>' +
        (scale ? '<div class="card scale-card" aria-label="Zero point and ideal per task"><div class="eyebrow">Zero point → ideal, per task</div>' + scale + '</div>' : '') +
        '</div>' +
        (steps ? '<div class="card score-steps"><h4>From a metric to a rank</h4><ol>' + steps + '</ol>' +
          (rest ? '<div class="note">' + rest + '</div>' : '') + '</div>' : '') +
      '</div></section>';

    /* D. Key finding (text unchanged; the first sentence is set slightly brighter) */
    let finding = '';
    if (has(h.finding)) {
      const f = String(h.finding).trim(); const cut = f.indexOf('. ');
      const body = /\n\s*\n/.test(f) || cut < 0 ? paras(f)
        : '<p><span class="first-sent">' + esc(f.slice(0, cut + 1)) + '</span> <span class="rest">' + esc(f.slice(cut + 2)) + '</span></p>';
      finding = '<section class="finding-band bleed" aria-labelledby="h-finding"><div class="finding">' +
        '<div class="eyebrow" id="h-finding">Key finding<b>' + spec + '</b></div>' +
        '<div class="ftext">' + body + '<div class="fcta"><a href="#/side-by-side">Compare the models task by task →</a></div></div>' +
        '</div></section>';
    }

    /* E. Research transparency */
    const sha = obj(m.inputs_sha256);
    const prov = [['Spec', m.spec_version], ['Release job', m.release_job], ['Code', m.code_commit], ['Generated', m.generated]]
      .concat(Object.keys(sha).map((k) => [k, String(sha[k]).slice(0, 12) + '…']))
      .filter((p) => has(p[1])).map((p) => '<div><dt>' + esc(p[0]) + '</dt><dd>' + esc(p[1]) + '</dd></div>').join('');
    const linkCard = (href, k, title, text) => '<a class="card link-card" href="' + href + '"><span class="lk">' + k + '</span><h3>' + title +
      '</h3><p>' + text + '</p><span class="go">Open →</span></a>';
    const transparency = '<section class="section" aria-labelledby="h-open"><div class="section-head"><div>' +
      '<div class="eyebrow">Research transparency</div><h2 id="h-open">Methods, rules and provenance</h2>' +
      '<p>Every leaderboard number on this site is copied from one frozen release; only the Submit page’s scores are simulated. These pages document how the release was produced.</p></div></div>' +
      '<div class="links-grid">' +
        linkCard('#/tasks', 'Methodology', 'Tasks and data', 'The question, data, reference, ideal, aspects and boards of each task.') +
        linkCard('#/faq', 'Scoring rules', 'How scores and ranks are computed', 'Relative scores, aspects, partial results, rank stability and why tasks are not combined.') +
        linkCard('#/side-by-side', 'Comparison', 'Side-by-side', 'Each foundation model’s rank on each task where it is ranked, read column by column, without a total.') +
        '<div class="card link-card"><span class="lk">Provenance</span><h3>Frozen release</h3><dl class="prov">' + prov + '</dl></div>' +
      '</div></section>';

    return '<div class="page-home">' + hero +
      (stats ? '<section class="stats card" aria-label="Benchmark at a glance">' + stats + '</section>' : '') +
      (cards ? '<section class="section" aria-labelledby="h-tasks"><div class="section-head"><div>' +
        '<div class="eyebrow">Explore the tasks</div><h2 id="h-tasks">Five aging-related tasks</h2>' +
        (has(h.intro) ? paras(h.intro) : '') + '</div>' +
        '<a class="more-link" href="#/tasks">All task definitions →</a></div><div class="task-grid">' + cards + '</div></section>' : '') +
      scoring + finding + transparency + '</div>';
  }

  /* ---------- Tasks list + task detail ---------- */
  function renderTasks() {
    const items = tasks().map((t) => {
      const nb = arr(t.boards).length; const ns = arr(t.secondary_boards).length;
      const chips = aspectChips(t);
      return '<a class="task-item card" href="#/tasks/' + encodeURIComponent(t.id) + '">' +
        '<div class="tbig"><small>Task</small>' + esc(t.number) + '</div>' +
        '<div><h3>' + esc(t.title || '') + '</h3><p>' + esc(t.question || '') + '</p>' +
          (has(t.data) ? '<p class="tdata">' + esc(t.data) + '</p>' : '') +
          '<div class="cta">Task details →</div></div>' +
        '<div class="facts">' +
          '<div><span class="k">Zero point → ideal</span>' + esc(t.reference || '—') + ' → ' + esc(t.ideal || '—') + '</div>' +
          (chips ? '<div><span class="k">Aspects</span><div class="chips">' + chips + '</div></div>' : '') +
          '<div><span class="k">Boards</span><span class="meta">' + nb + ' board' + (nb === 1 ? '' : 's') + (ns ? ' · ' + ns + ' secondary' : '') + '</span></div>' +
        '</div></a>';
    }).join('');
    return '<div class="page"><header class="page-head bleed"><div class="eyebrow">Benchmark design</div><h1>Tasks</h1>' +
      '<p>Each task asks one question about aging and is scored on its own boards.</p></header>' +
      (items ? '<div class="task-list">' + items + '</div>' : '<p class="empty">No tasks in data.js.</p>') + '</div>';
  }

  function renderTaskDetail(id) {
    const t = taskById(id);
    if (!t) return notFound('No task with id “' + id + '”.');
    const total = obj(t.total);
    const counted = arr(total.boards);

    const aspects = arr(t.aspects).map((a) => (
      '<tr><td><b>' + esc(a.label || a.key) + '</b></td><td>' + esc(a.metric || '—') + '</td><td>' + (has(a.direction) ? dirMark(/lower/.test(a.direction) ? 'lower' : 'higher') + ' ' + esc(a.direction) : '—') + '</td></tr>'
    )).join('');

    const boardRow = (b, secondary) => {
      const isCounted = secondary ? false : (b.counted != null ? !!b.counted : counted.indexOf(b.id) >= 0);
      const n = b.n_units != null ? b.n_units : arr(b.units).length;
      return '<tr><td class="mono">' + esc(b.id) + '</td><td><b>' + esc(b.title || b.id) + '</b>' +
        (secondary ? '<span class="chip chip-secondary">secondary</span>' : '') + '</td>' +
        '<td class="muted">' + esc(b.description || '') + '</td><td class="r num">' + esc(n) + '</td>' +
        '<td>' + (isCounted ? 'Yes' : (secondary ? 'No (secondary)' : 'No')) + '</td></tr>';
    };
    const boards = arr(t.boards).map((b) => boardRow(b, false)).join('') +
      arr(t.secondary_boards).map((b) => boardRow(b, true)).join('');

    const scoring = arr(D.scoring).map((p) => paras(p)).join('');

    const sw = tasks().map((x) => '<a href="#/tasks/' + encodeURIComponent(x.id) + '"' + (x === t ? ' class="active" aria-current="page"' : '') + '>' +
      esc(taskName(x)) + '</a>').join('');
    const lbHref = '#/leaderboard/' + encodeURIComponent(t.id) + '/overall';

    return '<div class="page"><header class="page-head bleed"><div class="eyebrow"><a href="#/tasks">Tasks</a> / <b>' + esc(taskName(t)) + '</b></div>' +
      '<h1>' + esc(t.title || '') + '</h1>' + (has(t.question) ? '<p>' + esc(t.question) + '</p>' : '') +
      '<nav class="task-switch" aria-label="Tasks">' + sw + '</nav></header>' +
      '<div class="fact-grid">' +
        (has(t.data) ? '<div class="card fact wide"><div class="k">Data</div><div class="v">' + esc(t.data) + '</div></div>' : '') +
        '<div class="card fact"><div class="k"><span class="ring" aria-hidden="true"></span>Zero point</div><div class="v">' + esc(t.reference || '—') + '</div></div>' +
        '<div class="card fact"><div class="k"><span class="full" aria-hidden="true"></span>Ideal</div><div class="v">' + esc(t.ideal || '—') + '</div></div>' +
        (has(t.repo_id) ? '<div class="card fact"><div class="k">Repository ID</div><div class="v mono">' + esc(t.repo_id) + '</div></div>' : '') +
      '</div>' +
      (aspects ? '<section class="section"><div class="sub-head"><div><h3>Aspects</h3><p>Each board score combines these aspects.</p></div></div>' +
        '<div class="table-wrap"><table><thead><tr><th>Aspect</th><th>Metric</th><th>Direction</th></tr></thead><tbody>' +
        aspects + '</tbody></table></div></section>' : '') +
      (boards ? '<section class="section"><div class="sub-head"><div><h3>Boards</h3><p>Boards marked “counted” enter the task total on the Overall tab.</p></div>' +
        '<a href="' + lbHref + '">Open the leaderboard →</a></div>' +
        '<div class="table-wrap"><table><thead><tr><th>ID</th><th>Board</th><th>Description</th><th class="r">Units</th><th>Counted in total</th></tr></thead><tbody>' +
        boards + '</tbody></table></div></section>' : '') +
      (scoring ? '<section class="section"><div class="card" style="padding:28px 30px"><div class="eyebrow">Scoring</div><h3>How scores are computed</h3>' +
        '<div class="prose" style="margin-top:14px">' + scoring + '</div></div></section>' : '') +
      '<div class="section btn-row"><a class="btn" href="' + lbHref + '">View ' + esc(taskName(t)) + ' leaderboard <span class="arr" aria-hidden="true">→</span></a>' +
      '<a class="btn secondary" href="#/tasks">All tasks</a></div>' +
      '</div>';
  }

  /* ---------- Leaderboard ---------- */
  function renderLeaderboard(taskId, boardId) {
    const ts = tasks();
    if (!ts.length) return '<div class="page"><p class="empty">No tasks in data.js.</p></div>';
    const t = taskById(taskId) || ts[0];
    const bid = boardId || 'overall';
    const found = bid === 'overall' ? null : findBoard(t, bid);
    const base = '#/leaderboard/' + encodeURIComponent(t.id) + '/';

    const pills = ts.map((x) => (
      '<a class="pill' + (x === t ? ' active' : '') + '" href="#/leaderboard/' + encodeURIComponent(x.id) + '/overall"' +
      (x === t ? ' aria-current="page"' : '') + '><span class="pn">' + esc(taskName(x)) + '</span><span class="pt">' + esc(x.title || '') + '</span></a>'
    )).join('');

    const tab = (id, label, active, extra) => (
      '<a class="board-tab' + (active ? ' active' : '') + '" href="' + base + encodeURIComponent(id) + '"' +
      (active ? ' aria-current="page"' : '') + '>' + esc(label) + (extra || '') + '</a>');
    const tabs = tab('overall', 'Overall', bid === 'overall') +
      arr(t.boards).map((b) => tab(b.id, b.title || b.id, found && found.board === b)).join('') +
      arr(t.secondary_boards).map((b) => tab(b.id, b.title || b.id, found && found.board === b, '<span class="chip chip-secondary">secondary</span>')).join('');

    let body;
    if (bid === 'overall') body = overallView(t);
    else if (found) body = boardView(t, found.board, found.secondary);
    else body = '<p class="empty">Task ' + esc(t.number) + ' has no board “' + esc(bid) + '”. <a href="' + base + 'overall">Show Overall</a>.</p>';

    const m = obj(D.meta);
    return '<div class="page page-lb"><header class="page-head bleed">' +
      '<div class="eyebrow">Leaderboard' + (has(m.spec_version) ? ' · spec ' + esc(m.spec_version) : '') + '</div><h1>Leaderboard</h1>' +
      '<p>Official rankings for each task and board, copied unchanged from the frozen release. Scores run from the task’s reference (0) to the ideal (1); tasks are not combined.</p></header>' +
      '<nav class="pills" aria-label="Tasks">' + pills + '</nav>' +
      '<nav class="board-tabs" aria-label="Boards">' + tabs + '</nav>' + body + '</div>';
  }

  /** Toolbar: name filter, method-family filter (only when the board has more than one family), row count. */
  function searchBar(key, n, noun, rows) {
    const cur = state.types[key] || 'all';
    const counts = {};
    arr(rows).forEach((r) => { if (r && TYPE_LABEL[r.type]) counts[r.type] = (counts[r.type] || 0) + 1; });
    const present = TYPE_ORDER.filter((t) => counts[t]);
    const btn = (v, label, k) => '<button type="button" data-type-filter="' + v + '" data-board="' + esc(key) + '" aria-pressed="' + (cur === v) + '">' +
      label + ' <span class="k">' + k + '</span></button>';
    const seg = present.length > 1 ? '<div class="seg" role="group" aria-label="Filter by method family">' + btn('all', 'All', n) +
      present.map((t) => btn(t, TYPE_PLURAL[t], counts[t])).join('') + '</div>' : '';
    return '<div class="lb-toolbar"><div class="tools"><input type="search" class="input search" data-board="' + esc(key) + '" ' +
      'placeholder="Filter by method name" aria-label="Filter by method name" value="' + esc(state.queries[key] || '') + '">' + seg + '</div>' +
      '<span class="count" data-count="' + esc(key) + '">' + n + ' ' + noun + '</span></div>';
  }

  /** One main board: header, notes, ranked table, partial / excluded, "More". */
  function boardView(t, b, secondary) {
    const d = decOf(b);
    const key = t.id + '/' + b.id;
    const rows = arr(b.rows);
    const cols = arr(b.columns);
    const ncol = 5 + cols.length;
    const ax = scoreAxis(rows.map((r) => r && r.score));
    const n = b.n_units != null ? b.n_units : arr(b.units).length;

    const ul = arr(b.units);
    const chips = ul.map((u) => '<span class="chip chip-unit" title="' + esc(u.id) + '">' + esc(u.label || u.id) + '</span>').join('');
    const units = ul.length > 8 ? '<details class="units-more"><summary>Show all ' + ul.length + ' units</summary><div class="unit-chips">' + chips + '</div></details>'
      : (chips ? '<div class="unit-chips">' + chips + '</div>' : '');
    const head = '<div class="board-head"><div>' +
      '<div class="eyebrow"><b>' + esc(taskName(t)) + '</b> · ' + (secondary ? 'secondary board' : 'board') + ' ' + esc(b.id) + '</div>' +
      '<h2>' + esc(b.title || b.id) + '</h2>' + (has(b.description) ? '<p>' + esc(b.description) + '</p>' : '') +
      '<div class="board-facts"><span><b>' + esc(n) + '</b> unit' + (n === 1 ? '' : 's') + '</span>' +
      (has(b.score_label) ? '<span>Score: ' + esc(b.score_label) + '</span>' : '') + '</div>' +
      units + '</div></div>';

    const notes = (secondary && has(b.secondary_note) ? infoBox('Secondary board', [b.secondary_note]) : '') +
      infoBox('Notes and disclosures', b.notes);

    const th = '<tr><th>Rank' + tipBtn(RANK_TIP) + '</th><th>Method</th><th>Type' + tipBtn(TYPE_TIP) + '</th>' +
      '<th class="r">' + esc(b.score_header || 'Score') + ' ' + dirMark('higher') + tipBtn(b.score_tooltip || b.score_label) + '</th>' +
      cols.map((c) => '<th class="r">' + esc(c.label || c.key) + ' ' + dirMark(c.dir) + tipBtn(c.tooltip) + '</th>').join('') +
      '<th class="c"><span class="sr-only">Details</span></th></tr>';

    const refs = arr(b.references);
    let body = ''; let refDone = !refs.length;
    // Reference rows: score 0 by definition, with the reference's own raw values in the metric columns
    const refRow = () => refs.map((f) => '<tr class="refrow"><td><span class="rank ref">ref</span></td>' +
      '<td class="method"><div class="mname"><span class="ref-ring" aria-hidden="true"></span><span>' + esc(f.label) + '</span></div>' +
      (has(f.note) ? '<div class="madapt">' + esc(f.note) + '</div>' : '') + '</td><td><span class="chip chip-ref">Reference</span></td>' +
      '<td class="score r"><span class="num">' + fmt(0, d) + '</span></td>' +
      cols.map((c) => '<td class="r num">' + (arr(f.undefined).indexOf(c.key) >= 0
        ? '<span class="faint" data-tip="Undefined for a constant prediction; counts as 0 in the score." tabindex="0">undef.</span>'
        : fmt(obj(f.metrics)[c.key], c.decimals)) + '</td>').join('') + '<td></td></tr>').join('');
    rows.forEach((r, i) => {
      if (!r) return;
      if (!refDone && isNum(r.score) && r.score < 0) { body += refRow(); refDone = true; }
      const q = ((r.method || '') + ' ' + (r.adaptation || '')).toLowerCase();
      body += '<tr class="row x" data-i="' + i + '" data-q="' + esc(q) + '" data-type="' + esc(r.type || '') + '">' +
        '<td>' + rankBadge(r.rank) + '</td><td class="method">' + methodCell(r) + '</td><td>' + typeChip(r) + '</td>' +
        '<td class="score r">' + scoreGlyph(r.score, ax, d) + '</td>' +
        cols.map((c) => '<td class="r num">' + fmt(obj(r.metrics)[c.key], c.decimals) + '</td>').join('') +
        '<td class="c"><button type="button" class="expander" aria-expanded="false" aria-label="Per-unit results for ' + esc(r.method) + '">▸</button></td></tr>' +
        '<tr class="detail" data-for="' + i + '" hidden><td colspan="' + ncol + '">' + rowDetail(b, r, d) + '</td></tr>';
    });
    if (!refDone) body += refRow();
    if (!rows.length) body = '<tr><td colspan="' + ncol + '" class="faint">No ranked methods on this board.</td></tr>' + body;

    const table = searchBar(key, rows.length, rows.length === 1 ? 'ranked method' : 'ranked methods', rows) +
      '<div class="table-wrap"><table class="lb"><thead>' + th + '</thead><tbody>' + body +
      '<tr class="nomatch" hidden><td colspan="' + ncol + '" class="faint">No method matches this filter.</td></tr></tbody></table></div>';

    return head + notes + table + partialAndExcluded(b) + moreBlock(b, rows, d);
  }

  /** Expanded row: adaptation, flags, per-unit score and raw metrics. */
  function rowDetail(b, r, d) {
    const us = obj(r.unit_scores); const raw = obj(r.raw);
    const unitIds = arr(b.units).map((u) => u.id);
    Object.keys(us).concat(Object.keys(raw)).forEach((k) => { if (unitIds.indexOf(k) < 0) unitIds.push(k); });
    const labels = obj(b.metric_labels);
    const metricKeys = Object.keys(labels);
    unitIds.forEach((u) => Object.keys(obj(raw[u])).forEach((k) => { if (metricKeys.indexOf(k) < 0) metricKeys.push(k); }));
    const used = metricKeys.filter((k) => unitIds.some((u) => obj(raw[u])[k] != null));

    const flags = arr(r.flags).map((f) => {
      const text = typeof f === 'string' ? f : (f && (f.label || f.text || f.id)) || '';
      const tip = f && typeof f === 'object' ? (f.detail || f.description || '') : '';
      return has(text) ? '<span class="chip chip-flag"' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' + esc(text) + '</span>' : '';
    }).join('');

    const unitRows = unitIds.map((u) => '<tr><td>' + esc(unitLabel(b, u)) + '</td><td class="r num">' + fmt(us[u], d) + '</td>' +
      used.map((k) => '<td class="r num">' + fmtRaw(obj(raw[u])[k], decOfMetric(b, k, d)) + '</td>').join('') + '</tr>').join('');
    // Score breakdown: the aspect scores whose mean is the board score (from the release's leave-one-aspect-out variants)
    const asp = arr(b.aspects); const av = obj(r.aspects);
    const breakdown = asp.length > 1 && asp.every((a) => isNum(av[a.key])) && isNum(r.score)
      ? '<div class="breakdown"><b>Score breakdown</b> ' + asp.map((a) => '<span>' + esc(a.label) + ' <small>(' + esc(a.metric) + ')</small> <span class="num">' +
        fmt(av[a.key], d) + '</span></span>').join('<i>·</i>') + '<i>→ mean</i><span class="num"><b>' + fmt(r.score, d) + '</b></span> = Score</div>' : '';

    return '<div class="detail-inner">' +
      (has(r.adaptation) ? '<div class="adapt"><b>Adaptation:</b> ' + esc(r.adaptation) + '</div>' : '') +
      (flags ? '<div class="flags">' + flags + '</div>' : '') +
      (has(r.reference) ? '<div class="adapt"><b>Compared with:</b> ' + esc(r.reference) + ' (score 0)</div>' : '') + breakdown +
      (unitRows ? '<div style="overflow-x:auto"><table class="mini"><thead><tr><th>Unit</th><th class="r">Unit score</th>' +
        used.map((k) => '<th class="r">' + esc(labels[k] || k) + '</th>').join('') + '</tr></thead><tbody>' + unitRows + '</tbody></table></div>'
        : '<div class="faint small">No per-unit values for this method.</div>') +
      '</div>';
  }

  function partialAndExcluded(b) {
    const partial = arr(b.partial).map((p) => {
      const miss = arr(p.missing).map((m) => '<li><b>' + esc(unitLabel(b, m && m.unit)) + '</b>' + (has(m && m.reason) ? ' — ' + esc(m.reason) : '') + '</li>').join('');
      const got = Object.keys(obj(p.unit_scores)).length;
      const n = b.n_units != null ? b.n_units : arr(b.units).length;
      return '<div class="sub-item"><div class="sm">' + dot(p, true) + esc(p.method || '—') + ' ' + typeChip(p) + '</div>' +
        '<div class="sr">' + (has(p.adaptation) && p.adaptation !== '—' ? esc(p.adaptation) + ' · ' : '') +
        '<span class="mono">' + got + '/' + esc(n) + '</span> units scored' +
        arr(b.columns).map((c) => { const v = obj(p.metrics)[c.key]; const k = obj(p.metric_n)[c.key];
          return isNum(v) ? ' · ' + esc(c.label) + ' <span class="mono">' + fmt(v, c.decimals) + '</span>' + (k ? ' <small>(' + k + '/' + esc(n) + ' units)</small>' : '') : ''; }).join('') + '</div>' +
        (miss ? '<ul>' + miss + '</ul>' : '') + '</div>';
    }).join('');
    const excluded = arr(b.excluded).map((x) => (
      '<div class="sub-item"><div class="sm">' + dot(x, true) + esc(x.method || '—') + ' ' + typeChip(x) + '</div>' +
      (has(x.adaptation) && x.adaptation !== '—' ? '<div class="sr">' + esc(x.adaptation) + '</div>' : '') + (has(x.reason) ? '<div class="sr">' + esc(x.reason) + '</div>' : '') + '</div>'
    )).join('');
    if (!partial && !excluded) return '';
    return '<div class="sub-lists">' +
      (partial ? '<div class="sub-block"><h4>Partial results</h4><p>Missing at least one unit, so not ranked.</p>' + partial + '</div>' : '') +
      (excluded ? '<div class="sub-block"><h4>Not ranked</h4><p>Listed for completeness.</p>' + excluded + '</div>' : '') +
      '</div>';
  }

  /** Collapsed "More": stability variants with per-row ranks, plus appendix arms. */
  function moreBlock(b, rows, d, isTotal) {
    const variants = arr(obj(b.stability).variants);
    let stab = '';
    if (variants.length) {
      const cards = variants.map((v) => {
        const tau = fmtTau(v.tau);
        return '<div class="variant"><div>' + esc(v.label || v.key) + '</div><div class="vt' + (tau.word ? ' word' : '') + '">' +
          (tau.word ? '' : 'τ = ') + esc(tau.text) + '</div></div>';
      }).join('');
      const withStab = rows.filter((r) => r && r.stability && typeof r.stability === 'object');
      const per = withStab.length ? '<div class="table-wrap"><table><thead><tr><th>Method</th><th class="r">Rank</th>' +
        variants.map((v) => '<th class="r" title="' + esc(v.label || v.key) + '">' + esc(v.label || v.key) + '</th>').join('') + '</tr></thead><tbody>' +
        withStab.map((r) => '<tr><td>' + methodCell(r) + '</td><td class="r num">' + fmtRank(r.rank) + '</td>' +
          variants.map((v) => '<td class="r num">' + fmtRank(r.stability[v.key]) + '</td>').join('') + '</tr>').join('') +
        '</tbody></table></div>' : '';
      stab = '<div><h4>Ranking stability</h4><p class="small muted">Each variant re-ranks the methods under an alternative rule. ' +
        'τ is the rank correlation (Kendall) between the variant ranking and the ranking shown above.</p>' +
        '<div class="variants">' + cards + '</div>' + per + '</div>';
    }
    const app_ = isTotal ? [] : arr(b.appendix);
    const appx = app_.length ? '<div><h4>Appendix arms (not ranked)</h4><p class="small muted">Additional configurations reported for reference only.</p>' +
      '<div class="table-wrap"><table><thead><tr><th>Method</th><th>Adaptation</th><th class="r">Score</th><th>Note</th></tr></thead><tbody>' +
      app_.map((a) => '<tr><td><b>' + esc(a.method || '—') + '</b></td><td class="muted">' + esc(a.adaptation || '—') + '</td>' +
        '<td class="r num">' + fmt(a.score, d) + '</td><td class="muted small">' + esc(a.note || '') + '</td></tr>').join('') +
      '</tbody></table></div></div>' : '';
    if (!stab && !appx) return '';
    const what = [stab ? 'ranking stability' : '', appx ? 'appendix arms' : ''].filter(Boolean).join(', ');
    return '<details class="more"><summary>More <span>' + what + '</span></summary><div class="more-body">' + stab + appx + '</div></details>';
  }

  /** Task "Overall": mean percentile across counted boards. */
  function overallView(t) {
    const total = obj(t.total);
    const d = decOf(total);
    const key = t.id + '/overall';
    const rows = arr(total.rows);
    const ids = arr(total.boards);
    const B = total.B != null ? total.B : ids.length;
    const bTitle = (id) => { const f = findBoard(t, id); return f ? (f.board.title || id) : id; };
    const ncol = 5 + ids.length;

    const head = '<div class="board-head"><div><div class="eyebrow"><b>' + esc(taskName(t)) + '</b> · task total</div>' +
      '<h2>Overall</h2><p>Methods ordered by their mean percentile across the counted boards of this task. Lower is better.</p>' +
      '<div class="board-facts"><span><b>' + esc(B) + '</b> counted boards</span>' +
      (ids.length ? '<span>' + ids.map((id) => esc(bTitle(id))).join(' · ') + '</span>' : '') +
      (total.threshold != null ? '<span>Appearance threshold: <b>' + esc(total.threshold) + '</b> of ' + esc(B) + '</span>' : '') +
      '</div></div></div>' +
      (arr(t.secondary_boards).length ? infoBox(null, ['Secondary boards (tabs marked “secondary”) are not counted in this total.']) : '');

    const th = '<tr><th>Rank' + tipBtn('Rank by mean percentile. Tied methods share a rank.') + '</th><th>Method</th><th>Type' + tipBtn(TYPE_TIP) + '</th>' +
      '<th class="r">Mean percentile ' + dirMark('lower') + tipBtn('Mean over the counted boards the method is ranked on of its percentile p = (rank − 1) / (n − 1), n = ranked methods on that board; 0 = first on every board. Lower is better.') + '</th>' +
      '<th class="r">Appearances' + tipBtn('Counted boards on which the method is ranked.') + '</th>' +
      ids.map((id) => '<th class="r"><span data-tip="' + esc(bTitle(id)) + '" tabindex="0">' + esc(id) + '</span></th>').join('') + '</tr>';

    const body = rows.map((r) => {
      if (!r) return '';
      const q = ((r.method || '') + ' ' + (r.adaptation || '')).toLowerCase();
      const br = obj(r.board_ranks);
      return '<tr class="row" data-q="' + esc(q) + '" data-type="' + esc(r.type || '') + '"><td>' + rankBadge(r.rank) + '</td><td class="method">' + methodCell(r) + '</td>' +
        '<td>' + typeChip(r) + '</td><td class="r"><span class="num" style="font-weight:600">' + fmt(r.mean_p, d) + '</span></td>' +
        '<td class="r num">' + esc(r.appearances != null ? r.appearances : '—') + '/' + esc(B) + '</td>' +
        ids.map((id) => '<td class="r num board-rank">' + fmtRank(br[id]) + '</td>').join('') + '</tr>';
    }).join('') || '<tr><td colspan="' + ncol + '" class="faint">No methods reach the appearance threshold.</td></tr>';

    const table = searchBar(key, rows.length, rows.length === 1 ? 'ranked method' : 'ranked methods', rows) +
      '<div class="table-wrap"><table class="lb"><thead>' + th + '</thead><tbody>' + body +
      '<tr class="nomatch" hidden><td colspan="' + ncol + '" class="faint">No method matches this filter.</td></tr></tbody></table></div>';

    const ins = arr(total.insufficient).map((r) => {
      const br = obj(r.board_ranks);
      const where = Object.keys(br).map((id) => esc(id) + ' #' + fmtRank(br[id])).join(', ');
      return '<div class="sub-item"><div class="sm">' + dot(r, true) + esc(r.method || '—') + ' ' + typeChip(r) + '</div>' +
        '<div class="sr">' + (has(r.adaptation) && r.adaptation !== '—' ? esc(r.adaptation) + ' · ' : '') +
        '<span class="mono">' + esc(r.appearances != null ? r.appearances : '—') + '/' + esc(B) + '</span> appearances' +
        (where ? ' · ' + where : '') + '</div></div>';
    }).join('');
    const insBlock = ins ? '<div class="sub-lists"><div class="sub-block"><h4>Insufficient appearances</h4>' +
      '<p>Below the appearance threshold, so not ranked in the task total.</p>' + ins + '</div></div>' : '';

    return head + table + insBlock + moreBlock(total, rows, d, true);
  }

  /* ---------- Side-by-side ---------- */
  function renderSideBySide() {
    const sbs = obj(D.side_by_side);
    const cols = arr(sbs.columns);
    const rows = arr(sbs.rows);
    const headHtml = '<header class="page-head bleed"><div class="eyebrow">Comparison</div><h1>Side-by-side</h1>' +
      '<p>One row per foundation model, one column per task. Read each column on its own: values are not combined across tasks.</p></header>';
    if (!cols.length || !rows.length) return '<div class="page">' + headHtml + '<p class="empty">No side-by-side data in data.js.</p></div>';

    const head = '<tr><th class="fmh">Model</th>' + cols.map((c) => {
      const t = taskById(c.task_id);
      return '<th><span class="tl">' + esc(c.label || c.task_id) + '</span>' + (t && has(t.title) ? '<span class="ct">' + esc(t.title) + '</span>' : '') + '</th>';
    }).join('') + '</tr>';
    const body = rows.map((r) => {
      const cells = obj(r.cells);
      const label = '<span class="mname">' + dot({ type: FM_COLORS[r.fm] ? 'fm' : null, fm: r.fm }) + '<span>' + esc(r.fm || '—') + '</span></span>';
      const sel = state.sbsSel.indexOf(r.fm) >= 0;
      return '<tr data-fm="' + esc(r.fm || '') + '"' + (sel ? ' class="sel"' : '') + ' tabindex="0"><th class="fmh" scope="row">' + label + '</th>' + cols.map((c) => {
        const x = cells[c.task_id];
        if (!x) return '<td class="faint">—</td>';
        if (!isNum(x.rank)) return '<td><div class="cell-p">' + esc(has(x.status) ? 'Not ranked: ' + x.status : 'Not ranked') + '</div></td>';
        const t = taskById(c.task_id);
        const d = decOf(t && t.total);
        return '<td><div class="cell-rank"><span class="lbl">rank</span> ' + fmtRank(x.rank) + ' <span class="of">/ ' + esc(x.n != null ? x.n : '—') + '</span></div>' +
          '<div class="cell-p">mean percentile ' + fmt(x.mean_p, d) + '</div>' +
          (has(x.method) ? '<div class="cell-m">' + esc(x.method) + '</div>' : '') +
          (arr(x.flags).filter(has).length ? '<div class="flags" style="margin-top:6px">' + arr(x.flags).filter(has).map((f) => '<span class="chip chip-flag">' + esc(f) + '</span>').join(' ') + '</div>' : '') + '</td>';
      }).join('') + '</tr>';
    }).join('');

    return '<div class="page">' + headHtml +
      '<div class="sbs-hint"><span>Click rows to highlight models while you compare. Nothing is ranked across columns.</span>' +
      '<button type="button" id="sbs-clear"' + (state.sbsSel.length ? '' : ' hidden') + '>Clear highlights</button></div>' +
      '<div class="table-wrap"><table class="matrix"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
      (has(sbs.note) ? '<p class="caption">' + esc(sbs.note) + '</p>' : '') + '</div>';
  }

  /* ---------- FAQ ---------- */
  function renderFaq() {
    const groups = FAQ_GROUPS.map((g) => ({ g: g, items: [] }));
    const other = { g: { id: 'more', title: 'More questions' }, items: [] };
    arr(D.faq).filter(Boolean).forEach((f) => {
      const hit = groups.find((x) => x.g.match.test(f.q || ''));
      (hit || other).items.push(f);
    });
    const list = groups.concat([other]).filter((x) => x.items.length);
    const item = (f) => '<details><summary>' + esc(f.q) + '</summary><div class="a">' + paras(f.a) + '</div></details>';
    const head = '<header class="page-head bleed"><div class="eyebrow">Rules and methodology</div><h1>FAQ and rules</h1>' +
      '<p>How the leaderboards are scored, what the numbers mean, and what this prototype does and does not do.</p></header>';
    if (!list.length) return '<div class="page">' + head + '<p class="empty">No FAQ entries in data.js.</p></div>';
    return '<div class="page">' + head + '<div class="faq-layout">' +
      '<nav class="faq-nav" aria-label="FAQ sections">' + list.map((x) => '<a href="#/faq" data-jump="faq-' + x.g.id + '">' + esc(x.g.title) + '</a>').join('') + '</nav>' +
      '<div>' + list.map((x) => '<section class="faq-group" id="faq-' + x.g.id + '"><h2>' + esc(x.g.title) + '</h2><div class="faq">' +
        x.items.map(item).join('') + '</div></section>').join('') + '</div></div></div>';
  }

  /* ---------- Submit (simulated) ---------- */
  function renderSubmit() {
    const s = state.submit;
    const ts = tasks();
    if (!s.task || !taskById(s.task)) s.task = ts.length ? ts[0].id : null;
    const opts = ts.map((t) => '<option value="' + esc(t.id) + '"' + (t.id === s.task ? ' selected' : '') + '>' +
      esc(taskName(t) + ' · ' + (t.title || '')) + '</option>').join('');
    const track = (val, title, text) => (
      '<label class="track-opt' + (s.track === val ? ' checked' : '') + '"><input type="radio" name="track" value="' + val + '"' +
      (s.track === val ? ' checked' : '') + '><strong>' + title + '</strong>' + text + '</label>');

    return '<div class="page page-submit"><header class="page-head bleed"><div class="eyebrow">Submission portal · prototype</div><h1>Submit</h1>' +
      '<p>Walk through how a submission would work. Nothing leaves your browser.</p></header>' +
      '<div class="sim-banner" role="note"><b>Simulated</b><span>Prototype — submissions on this page are simulated in your browser. ' +
      'No file is uploaded and no real evaluation runs.</span></div>' +
      '<div class="submit-grid"><form id="sub-form" class="card form-card" novalidate><ol class="steps">' +
        '<li id="st-team"><label class="lab" for="sub-team">Team name</label><input id="sub-team" class="input" type="text" autocomplete="off" maxlength="80" ' +
          'placeholder="e.g. Lab of Cellular Aging" value="' + esc(s.team) + '"><div class="hint">No account or login. The name stays in this page.</div></li>' +
        '<li><span class="lab">Track</span><div class="track-toggle" role="radiogroup" aria-label="Track">' +
          track('representation', 'Representation track', 'Upload cell embeddings; the platform trains the standard linear read-out.') +
          track('prediction', 'Prediction track', 'Upload predictions; the platform computes the metrics.') + '</div></li>' +
        '<li><label class="lab" for="sub-task">Task</label><select id="sub-task" class="select">' + opts + '</select></li>' +
        '<li><span class="lab">Starter kit</span><button type="button" class="btn secondary" id="sub-kit">Download starter kit</button>' +
          '<div class="hint">Data loaders, ID lists and a format checker.</div></li>' +
        '<li id="st-file"><span class="lab">File</span><label class="dropzone" id="sub-drop" for="sub-file">' +
          '<input id="sub-file" type="file" hidden><span id="sub-file-text" class="dz-text">' + fileText(s.file) + '</span></label>' +
          '<div class="format" id="sub-format">' + formatText() + '</div></li>' +
        '<li><span class="lab">Submit</span><button type="submit" class="btn" id="sub-run">Submit (simulated)</button>' +
          '<div class="hint" id="sub-why"></div></li>' +
      '</ol></form>' +
      '<div class="side-panel"><div class="card status-card"><h4>Evaluation status</h4><p>A simulation that runs in this page only.</p>' +
        '<ul class="checklist" id="sub-check" aria-live="polite"><li class="faint" style="color:var(--ink-3)">Evaluation steps appear here after you submit.</li></ul></div>' +
        '<div id="sub-result"></div><div class="history" id="sub-history">' + historyHtml() + '</div></div>' +
      '</div></div>';
  }

  function fileText(f) {
    return f ? '<span class="dz-file">' + esc(f.name) + '</span><span class="faint">' + esc(fmtBytes(f.size)) + ' · click or drop to replace</span>'
      : '<b>Drop a file here</b><span class="faint">or click to choose one. Only its name and size are read.</span>';
  }
  function formatText() {
    const s = state.submit;
    const f = obj(obj(obj(D.submit).formats)[s.task])[s.track];
    return '<b>Expected format · ' + (s.track === 'representation' ? 'representation' : 'prediction') + ' track</b>' +
      (has(f) ? esc(f) : 'No format description for this task and track.');
  }
  function historyHtml() {
    const h = state.submit.history;
    if (!h.length) return '';
    return '<h4>Submission history <span class="faint small">(this page only)</span></h4><ol>' + h.map((x) => (
      '<li><span class="mono">' + esc(x.time) + '</span> · ' + esc(x.team) + ' · ' + esc(x.task) + ' · ' + esc(x.track) + ' · ' +
      '<span class="mono">' + esc(x.file) + '</span> → <span class="mono">' + esc(x.score) + '</span>' + (x.rank ? ' (#' + esc(x.rank) + ')' : '') + '</li>'
    )).join('') + '</ol>';
  }

  /** FNV-1a 32-bit hash -> [0, 1). */
  function hash01(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h / 4294967296;
  }
  function quantile(sorted, p) {
    if (!sorted.length) return null;
    const pos = (sorted.length - 1) * p; const lo = Math.floor(pos); const hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  /** Deterministic simulated score on the task's first main board (25th–75th percentile band). */
  function simulate(team, file, taskId) {
    const t = taskById(taskId);
    const b = t && arr(t.boards)[0];
    if (!b) return null;
    const scores = arr(b.rows).map((r) => r && r.score).filter(isNum).sort((x, y) => x - y);
    if (!scores.length) return { board: b, score: null };
    const q25 = quantile(scores, 0.25); const q75 = quantile(scores, 0.75);
    const score = q25 + hash01(team + '\u0000' + file.name + '\u0000' + file.size) * (q75 - q25);
    const rank = 1 + scores.filter((x) => x > score).length;
    return { board: b, score: score, rank: rank, n: scores.length + 1, d: decOf(b) };
  }

  function bindSubmit() {
    const s = state.submit;
    const $ = (id) => document.getElementById(id);
    const form = $('sub-form'); if (!form) return;
    const runBtn = $('sub-run'); const why = $('sub-why');
    const refresh = () => {
      const missing = [];
      if (!s.team.trim()) missing.push('a team name');
      if (!s.file) missing.push('a file');
      runBtn.disabled = missing.length > 0 || s.running;
      why.textContent = missing.length ? 'Add ' + missing.join(' and ') + ' to submit.' : (s.running ? 'Running the simulated evaluation…' : '');
      why.classList.toggle('warn', missing.length > 0);
      const st = (id, ok) => { const li = $(id); if (li) li.classList.toggle('ok', ok); };
      st('st-team', !!s.team.trim()); st('st-file', !!s.file);
      $('sub-format').innerHTML = formatText();
    };
    const setFile = (f) => {
      if (!f) return;
      s.file = { name: f.name, size: f.size };   // only name and size are kept; content is never read
      $('sub-file-text').innerHTML = fileText(s.file);
      refresh();
    };

    $('sub-team').addEventListener('input', (e) => { s.team = e.target.value; refresh(); });
    $('sub-task').addEventListener('change', (e) => { s.task = e.target.value; refresh(); });
    form.querySelectorAll('input[name="track"]').forEach((inp) => inp.addEventListener('change', () => {
      s.track = inp.value;
      form.querySelectorAll('.track-opt').forEach((l) => l.classList.toggle('checked', l.contains(inp)));
      refresh();
    }));
    $('sub-kit').addEventListener('click', () => toast('Starter kit download is disabled in this prototype'));
    $('sub-file').addEventListener('change', (e) => setFile(e.target.files && e.target.files[0]));
    const drop = $('sub-drop');
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault(); drop.classList.remove('over');
      setFile(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
    });
    form.addEventListener('submit', (e) => { e.preventDefault(); if (!runBtn.disabled) runSimulation(refresh); });
    refresh();
  }

  /** Animated checklist, then the SIMULATED result card. */
  function runSimulation(refresh) {
    const s = state.submit;
    const token = ++s.runToken;
    const team = s.team.trim(); const file = s.file; const track = s.track; const taskId = s.task;
    const steps = [['Validating file format', 1000], ['Checking cell / donor IDs', 1200]]
      .concat(track === 'representation' ? [['Training read-out', 1300]] : [])
      .concat([['Scoring hidden test set', 1200], ['Ranking', 800]]);
    const res = simulate(team, file, taskId);
    const live = () => token === s.runToken && document.getElementById('sub-check');
    s.running = true; refresh();
    document.getElementById('sub-result').innerHTML = '';
    document.getElementById('sub-check').innerHTML = steps.map((st) => '<li><span class="ic"></span>' + esc(st[0]) + '</li>').join('');

    let i = 0;
    const next = () => {
      if (!live()) { s.running = false; return; }
      const lis = document.querySelectorAll('#sub-check li');
      if (i > 0) { lis[i - 1].classList.remove('run'); lis[i - 1].classList.add('done'); }
      if (i < steps.length) { lis[i].classList.add('run'); const ms = steps[i][1]; i++; setTimeout(next, ms); return; }
      s.running = false;
      const t = taskById(taskId);
      const entry = {
        time: new Date().toTimeString().slice(0, 5), team: team, task: t ? taskName(t) : taskId, track: track, file: file.name,
        score: res && isNum(res.score) ? fmt(res.score, res.d) : '—', rank: res && res.rank ? res.rank + ' of ' + res.n : ''
      };
      s.history.unshift(entry);
      document.getElementById('sub-result').innerHTML = resultCard(res, team, file);
      document.getElementById('sub-history').innerHTML = historyHtml();
      refresh();
    };
    next();
  }

  function resultCard(res, team, file) {
    if (!res) return '<div class="result hairline"><span class="badge">SIMULATED</span><p class="muted">This task has no main board to compare against.</p></div>';
    const title = esc(res.board.title || res.board.id);
    if (!isNum(res.score)) return '<div class="result hairline"><span class="badge">SIMULATED</span><p class="muted">' + title + ' has no scores to simulate against.</p></div>';
    return '<div class="result hairline"><span class="badge">SIMULATED</span>' +
      '<div class="eyebrow">Simulated score · ' + title + '</div>' +
      '<div class="big">' + fmt(res.score, res.d) + '</div>' +
      '<div class="rk">Would rank about <b>#' + res.rank + '</b> of ' + res.n + ' on ' + title + '.</div>' +
      '<div class="fine">' + esc(team) + ' · ' + esc(file.name) + ' · ' + esc(fmtBytes(file.size)) + '. This number is not an evaluation: ' +
      'it is derived from the team name, file name and file size, and placed between the board’s 25th and 75th percentile scores.</div></div>';
  }

  /* ---------- Fallbacks ---------- */
  function notFound(msg) {
    return '<div class="page"><header class="page-head bleed"><h1>Page not found</h1><p>' + esc(msg || 'This address does not match a page.') +
      '</p></header><a class="btn secondary" href="#/">Go to Home</a></div>';
  }
  function missingData() {
    return '<div class="notice"><div class="eyebrow">data.js not found</div><h3>The leaderboard data is missing</h3>' +
      '<p class="muted" style="margin-top:12px">This page reads its numbers from <code>site/data.js</code>, which sets ' +
      '<code>window.AB_DATA</code>. Generate it with the export script, place it next to <code>index.html</code>, and reload.</p></div>';
  }

  /* =======================================================================
     Router
     ======================================================================= */
  function route() {
    hideTip();
    state.submit.runToken++;          // stop any simulated run from a previous render
    state.submit.running = false;
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map((p) => {
      try { return decodeURIComponent(p); } catch (e) { return p; }
    });
    const page = parts[0] || 'home';
    setMenu(false);
    document.body.setAttribute('data-page', page);
    document.querySelectorAll('[data-nav]').forEach((a) => {
      const on = a.getAttribute('data-nav') === page;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    if (!D) { app.innerHTML = missingData(); return; }

    let html; let title = '';
    switch (page) {
      case 'home': html = renderHome(); break;
      case 'tasks':
        if (parts[1]) { const t = taskById(parts[1]); html = renderTaskDetail(parts[1]); title = t ? t.title : 'Task'; }
        else { html = renderTasks(); title = 'Tasks'; }
        break;
      case 'leaderboard': html = renderLeaderboard(parts[1], parts[2]); title = 'Leaderboard'; break;
      case 'side-by-side': html = renderSideBySide(); title = 'Side-by-side'; break;
      case 'submit': html = renderSubmit(); title = 'Submit'; break;
      case 'faq': html = renderFaq(); title = 'FAQ'; break;
      default: html = notFound(); title = 'Not found';
    }
    app.innerHTML = html;
    const name = obj(D.meta).name || 'Aging Benchmark';
    document.title = title ? title + ' · ' + name : name;

    // Scroll to top only when the page or task changes (board tabs keep position)
    const pageKey = page + '/' + (page === 'leaderboard' ? (parts[1] || '') : parts.slice(1).join('/'));
    if (pageKey !== state.lastPageKey) window.scrollTo(0, 0);
    state.lastPageKey = pageKey;

    if (page === 'submit') bindSubmit();
    // Horizontally scrolling tab bars (narrow screens): bring the active task / board into view
    app.querySelectorAll('.pills, .board-tabs').forEach((bar) => {
      const a = bar.querySelector('.active');
      if (a && bar.scrollWidth > bar.clientWidth) bar.scrollLeft += a.getBoundingClientRect().left - bar.getBoundingClientRect().left - (bar.clientWidth - a.offsetWidth) / 2;
    });
    document.querySelectorAll('input.search').forEach(applyFilter);
  }

  /* ---------- Leaderboard interactions (event delegation on <main>) ---------- */
  function applyFilter(input) {
    const key = input.getAttribute('data-board');
    const q = input.value.trim().toLowerCase();
    const tf = state.types[key] || 'all';
    state.queries[key] = input.value;
    const tbody = input.closest('.lb-toolbar').nextElementSibling.querySelector('tbody');
    let shown = 0; let totalRows = 0;
    tbody.querySelectorAll('tr[data-q]').forEach((tr) => {
      totalRows++;
      const ok = (!q || tr.getAttribute('data-q').indexOf(q) >= 0) && (tf === 'all' || tr.getAttribute('data-type') === tf);
      tr.hidden = !ok;
      if (ok) shown++;
      const det = tr.hasAttribute('data-i') ? tbody.querySelector('tr.detail[data-for="' + tr.getAttribute('data-i') + '"]') : null;
      if (det) det.hidden = !ok || !tr.classList.contains('open');
    });
    const filtered = !!q || tf !== 'all';
    const nm = tbody.querySelector('tr.nomatch');
    if (nm) nm.hidden = !(filtered && shown === 0 && totalRows > 0);
    const count = document.querySelector('[data-count="' + CSS.escape(key) + '"]');
    if (count && filtered) count.textContent = shown + ' of ' + totalRows + ' shown';
    else if (count) count.textContent = totalRows + (totalRows === 1 ? ' ranked method' : ' ranked methods');
  }

  app.addEventListener('input', (e) => {
    if (e.target.matches && e.target.matches('input.search')) applyFilter(e.target);
  });
  app.addEventListener('click', (e) => {
    if (e.target.closest('.tip')) return;
    // Method-family filter buttons
    const fb = e.target.closest('[data-type-filter]');
    if (fb) {
      state.types[fb.getAttribute('data-board')] = fb.getAttribute('data-type-filter');
      fb.parentNode.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === fb)));
      const inp = fb.closest('.lb-toolbar').querySelector('input.search');
      if (inp) applyFilter(inp);
      return;
    }
    // FAQ section index
    const jump = e.target.closest('[data-jump]');
    if (jump) {
      e.preventDefault();
      const target = document.getElementById(jump.getAttribute('data-jump'));
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    // Side-by-side: highlight rows (display only)
    if (e.target.closest('#sbs-clear')) {
      state.sbsSel = [];
      app.querySelectorAll('table.matrix tr.sel').forEach((r) => r.classList.remove('sel'));
      e.target.closest('#sbs-clear').hidden = true;
      return;
    }
    const mr = e.target.closest('table.matrix tbody tr[data-fm]');
    if (mr) {
      const fm = mr.getAttribute('data-fm');
      const on = !mr.classList.contains('sel');
      mr.classList.toggle('sel', on);
      state.sbsSel = on ? state.sbsSel.concat([fm]) : state.sbsSel.filter((x) => x !== fm);
      const clr = document.getElementById('sbs-clear'); if (clr) clr.hidden = !state.sbsSel.length;
      return;
    }
    const tr = e.target.closest('tr.row.x');
    if (!tr || e.target.closest('a')) return;
    const det = tr.parentNode.querySelector('tr.detail[data-for="' + tr.getAttribute('data-i') + '"]');
    if (!det) return;
    const open = !tr.classList.contains('open');
    tr.classList.toggle('open', open);
    det.hidden = !open;
    const btn = tr.querySelector('.expander');
    if (btn) btn.setAttribute('aria-expanded', String(open));
  });

  /* ---------- Tooltips for [data-tip] (header help buttons, board ids) ---------- */
  let tipFor = null;
  function showTip(el) {
    const text = el.getAttribute('data-tip');
    if (!has(text)) return;
    tipFor = el;
    tooltip.textContent = text;
    tooltip.hidden = false;
    const r = el.getBoundingClientRect();
    const tw = tooltip.offsetWidth; const th = tooltip.offsetHeight;
    const left = Math.max(8, Math.min(r.left + r.width / 2 - tw / 2, window.innerWidth - tw - 8));
    let top = r.bottom + 8;
    if (top + th > window.innerHeight - 8) top = Math.max(8, r.top - th - 8);
    tooltip.style.left = left + 'px';
    tooltip.style.top = top + 'px';
  }
  function hideTip() { if (tooltip) tooltip.hidden = true; tipFor = null; }
  document.addEventListener('mouseover', (e) => { const el = e.target.closest && e.target.closest('[data-tip]'); if (el && el !== tipFor) showTip(el); });
  document.addEventListener('mouseout', (e) => { const el = e.target.closest && e.target.closest('[data-tip]'); if (el && !el.contains(e.relatedTarget)) hideTip(); });
  document.addEventListener('focusin', (e) => { const el = e.target.closest && e.target.closest('[data-tip]'); if (el) showTip(el); });
  document.addEventListener('focusout', hideTip);
  document.addEventListener('click', (e) => {
    const el = e.target.closest && e.target.closest('.tip');
    if (el) { e.preventDefault(); showTip(el); }
  });
  window.addEventListener('scroll', hideTip, { passive: true });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });

  /* Dropping a file outside the drop zone must not navigate away from the page */
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  /* Side-by-side rows: Enter / Space toggle the highlight like a click */
  app.addEventListener('keydown', (e) => {
    const mr = (e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('table.matrix tbody tr[data-fm]');
    if (mr) { e.preventDefault(); e.target.click(); }
  });
  /* Skip link: move focus to the content without changing the hash route */
  (function skip() {
    const a = document.querySelector('.skip-link');
    if (a) a.addEventListener('click', (e) => { e.preventDefault(); app.focus(); });
  })();

  /* ---------- Mobile menu ---------- */
  function setMenu(open) {
    const bar = document.getElementById('topbar'); const btn = document.getElementById('nav-toggle');
    if (!bar || !btn) return;
    bar.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', String(open));
  }
  (function menu() {
    const btn = document.getElementById('nav-toggle');
    if (btn) btn.addEventListener('click', () => setMenu(btn.getAttribute('aria-expanded') !== 'true'));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });
  })();

  /* ---------- Footer + start ---------- */
  (function footer() {
    const m = obj(D && D.meta);
    const v = (x) => (has(x) ? esc(x) : '—');
    const el = document.getElementById('footer-text');
    if (el) el.innerHTML = 'Leaderboard spec ' + v(m.spec_version) + ' · release job ' + v(m.release_job) + ' · code ' + v(m.code_commit);
  })();
  window.addEventListener('hashchange', route);
  route();
})();
