// Break Shuffle: rearrange a break step by step, like a sample-offset envelope.
// The break is the audio clip on the first selected track, over the selected range (or the
// whole clip). It is cut into 8, 16 or 32 slices; the grid says which slice plays on each step.
// "Create new track" builds the result on a new track and never touches the original:
//   1. a copy of the clip in place on the new track, trimmed to the range (the steps in order);
//   2. a second copy further along, cut into slices: the reference;
//   3. for each step that plays another slice: its own piece goes, a copy of the reference
//      slice takes its place (LUNA's own clip copy, so warps and gain come along);
//   4. the reference goes, and short fades go on every cut.
// Steps that are pitched or reversed are rendered in the page (the same recipe Listen plays)
// and go in as new files. "Undo" deletes the track it made.

(() => {
  const $ = (id) => document.getElementById(id);
  const VERSION = '0.3.0';
  const KEY = 'com.fedetrillo.breakshuffle.';
  const C = window.ShuffleCore;
  const I18N = window.BS_I18N;
  for (const [c, v] of Object.entries({ es: { close: 'Vale' }, en: { close: 'OK' }, ca: { close: 'D’acord' }, fr: { close: 'OK' }, de: { close: 'OK' }, it: { close: 'OK' }, pt: { close: 'OK' } })) Object.assign(I18N[c], v);
  const store = {
    get: (k) => { try { return JSON.parse(localStorage.getItem(KEY + k)); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(KEY + k, JSON.stringify(v)); } catch { /* not fatal */ } },
  };
  let lang = store.get('lang') ?? (() => { for (const l of navigator.languages ?? [navigator.language]) { const c = String(l || '').slice(0, 2).toLowerCase(); if (I18N[c]) return c; } return 'en'; })();
  if (!I18N[lang]) lang = 'en';
  const t = (k, v = {}) => String(I18N[lang][k] ?? I18N.en[k] ?? k).replace(/\{(\w+)\}/g, (m, x) => (x in v ? String(v[x]) : m));
  let statusTimer;
  const say = (key, vars = {}, kind = '', ms = 0) => { clearTimeout(statusTimer); $('status').textContent = key ? t(key, vars) : ''; $('status').className = `status grow ${kind}`; if (ms) statusTimer = setTimeout(() => say(null), ms); };
  const log = [];
  const note = (what, extra = {}) => { log.push({ t: new Date().toISOString().slice(11, 23), what, ...extra }); if (log.length > 300) log.shift(); };
  const errText = (e) => String(e?.message || e);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---- Settings and the pattern ------------------------------------------------------------
  const opts = { n: 16, by: 'grid', fade: 2, ...(store.get('opts') ?? {}) };
  if (![8, 16, 32].includes(opts.n)) opts.n = 16;
  if (!['grid', 'hits'].includes(opts.by)) opts.by = 'grid';
  if (![0, 2, 5, 10].includes(opts.fade)) opts.fade = 2;
  if (![2, 5, 7, 12].includes(opts.span)) opts.span = 5;
  if (typeof opts.cons !== 'boolean') opts.cons = true;
  let map = store.get(`map${opts.n}`);
  if (!C.valid(map, opts.n)) map = C.patterns.straight(opts.n);
  let pitch = store.get(`pitch${opts.n}`);
  if (!C.validPitch(pitch, opts.n)) pitch = C.resizePitch(null, opts.n);
  let rev = store.get(`rev${opts.n}`);
  if (!Array.isArray(rev) || rev.length !== opts.n) rev = C.range(opts.n).map(() => false);
  const save = () => { store.set('opts', opts); store.set(`map${opts.n}`, map); store.set(`pitch${opts.n}`, pitch); store.set(`rev${opts.n}`, rev); };
  const setMap = (m) => { map = m; save(); paintPattern(); };
  const setPitch = (p) => { pitch = p; save(); paintPitch(); paintStrips(); };
  const setRev = (r) => { rev = r; save(); paintPitch(); paintStrips(); };
  const player = window.BSAudio.create();

  // ---- Look: theme, colour, language -------------------------------------------------------
  let theme = store.get('theme') === 'grey' ? 'grey' : 'dark';
  const COLORS = ['yellow', 'orange', 'red', 'green', 'blue', 'pink', 'purple'];
  let color = COLORS.includes(store.get('color')) ? store.get('color') : 'green';
  const closeColors = () => { $('colorMenu').hidden = true; $('colorBtn').classList.remove('open'); };
  $('colorBtn').onclick = (ev) => { ev.stopPropagation(); const open = $('colorMenu').hidden; $('colorMenu').hidden = !open; $('colorBtn').classList.toggle('open', open); };
  document.addEventListener('mousedown', (ev) => { if (!ev.target.closest?.('.colors')) closeColors(); });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeColors(); });

  let view = null;        // { name, track, from, to, r0, r1, env, edges, newName, whole }
  let busy = false, made = null;
  let paintTop = () => {};

  function paintStatic() {
    document.documentElement.lang = lang;
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.color = color;
    $('ver').textContent = `v${VERSION}`;
    $('ver').title = t('betaTip'); $('beta').title = t('betaTip');
    $('help').title = t('help'); $('help').setAttribute('aria-label', t('help'));
    { const q = document.createElement('b'); q.textContent = '?'; const sp = document.createElement('span'); sp.textContent = t('helpBtn'); $('help').replaceChildren(q, sp); }
    $('colorBtn').title = t('color');
    $('colorMenu').replaceChildren(...COLORS.map((c) => {
      const b = document.createElement('button'); b.className = c === color ? 'on' : '';
      b.innerHTML = `<i class="sw" data-color="${c}" data-theme="${theme}"></i><span></span><svg viewBox="0 0 12 12"><path d="M2.5 6.5L5 9L9.5 3.5"/></svg>`;
      b.querySelector('span').textContent = t(`c${c[0].toUpperCase()}${c.slice(1)}`);
      b.onclick = () => { color = c; store.set('color', c); closeColors(); paintStatic(); };
      return b;
    }));
    for (const [id, name] of [['tDark', 'dark'], ['tGrey', 'grey']]) { $(id).classList.toggle('on', theme === name); $(id).title = t(name); }
    $('lang').replaceChildren(...Object.keys(I18N).map((c) => Object.assign(document.createElement('option'), { value: c, textContent: I18N[c]._name })));
    $('lang').value = lang;
    $('stepsLabel').textContent = t('steps');
    $('steps').replaceChildren(...[8, 16, 32].map((n) => { const b = document.createElement('button'); b.textContent = n; b.className = opts.n === n ? 'on' : ''; b.onclick = () => setSteps(n); return b; }));
    $('byLabel').textContent = t('by');
    $('by').replaceChildren(...[['grid', 'bGrid'], ['hits', 'bHits']].map(([v, k]) => { const b = document.createElement('button'); b.textContent = t(k); b.title = t(k + 'T'); b.className = opts.by === v ? 'on' : ''; b.onclick = () => { opts.by = v; save(); paintStatic(); recut(); }; return b; }));
    $('cons').checked = opts.cons; $('consLabel').textContent = t('cons'); $('consBox').title = t('consT');
    $('fadeLabel').textContent = t('fade'); $('fadeLabel').title = t('fadeT'); $('fade').title = t('fadeT'); $('fade').value = String(opts.fade);
    for (const [id, k] of [['pStraight', 'pStraight'], ['pReverse', 'pReverse'], ['pStutter', 'pStutter']]) { $(id).textContent = t(k); $(id).title = t(k + 'T'); }
    $('pRandom').innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" style="display:inline-block;vertical-align:-2px;margin-right:5px"><rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="5" cy="5" r="1.3" fill="currentColor"/><circle cx="11" cy="11" r="1.3" fill="currentColor"/><circle cx="8" cy="8" r="1.3" fill="currentColor"/></svg>';
    $('pRandom').append(t('pRandom')); $('pRandom').title = t('pRandomT');
    $('pLeft').title = t('pLeftT'); $('pLeft').setAttribute('aria-label', t('pLeftT'));
    $('pRight').title = t('pRightT'); $('pRight').setAttribute('aria-label', t('pRightT'));
    $('apply').textContent = t('apply'); $('undo').textContent = t('undo');
    paintListen();
    $('pitchTitle').textContent = t('pitchTitle'); $('pitchLabel').textContent = t('pitch'); $('pitchHint').textContent = t('pitchHint'); $('revLabel').textContent = t('revRow');
    $('pitchRandom').textContent = t('pitchRandom'); $('pitchRandom').title = t('pitchRandomT');
    $('pitchSpan').title = t('pitchSpanT'); $('pitchSpan').value = String(opts.span); $('pitchZero').title = t('pitchZeroT');
    $('revRandom').textContent = t('revRandom'); $('revRandom').title = t('revRandomT');
    $('revClear').textContent = t('revClear'); $('revClear').title = t('revClearT');
    $('tip').textContent = t('tip'); $('safe').textContent = t('safe');
    $('origNote').textContent = t('origNote');
    paintTop(); paintView(); paintPattern();
  }
  $('lang').onchange = () => { lang = $('lang').value; store.set('lang', lang); paintStatic(); };
  for (const b of [$('tDark'), $('tGrey')]) b.onclick = () => { theme = b.dataset.t; store.set('theme', theme); paintStatic(); };
  $('fade').onchange = () => { opts.fade = Number($('fade').value); save(); };
  $('cons').onchange = () => { opts.cons = $('cons').checked; save(); };
  $('pitchSpan').onchange = () => { opts.span = Number($('pitchSpan').value); save(); };
  $('pitchRandom').onclick = () => setPitch(C.randomPitch(opts.n, opts.span));
  $('pitchZero').onclick = () => setPitch(C.range(opts.n).map(() => 0));
  $('revRandom').onclick = () => setRev(C.range(opts.n).map(() => Math.random() < 0.2));
  $('revClear').onclick = () => setRev(C.range(opts.n).map(() => false));

  function setSteps(n) {
    if (n === opts.n) return;
    const saved = store.get(`map${n}`);
    const sp = store.get(`pitch${n}`), sr = store.get(`rev${n}`);
    const keepP = pitch, keepR = rev, m = keepR.length;
    map = C.valid(saved, n) ? saved : C.resize(map, n);
    pitch = C.validPitch(sp, n) ? sp : C.resizePitch(keepP, n);
    rev = Array.isArray(sr) && sr.length === n ? sr : C.range(n).map((i) => !!keepR[Math.floor((i * m) / n)]);
    opts.n = n; save(); paintStatic(); recut();
  }
  $('pStraight').onclick = () => setMap(C.patterns.straight(opts.n));
  $('pReverse').onclick = () => setMap(C.patterns.reverse(opts.n));
  $('pStutter').onclick = () => setMap(C.patterns.stutter(map));
  $('pRandom').onclick = () => setMap(C.patterns.random(opts.n));
  $('pLeft').onclick = () => setMap(C.patterns.left(map));
  $('pRight').onclick = () => setMap(C.patterns.right(map));

  // ---- The grid: click or drag to set each step's slice -------------------------------------
  const grid = $('grid');
  let painting = false;
  const cellAt = (ev) => {
    const r = grid.getBoundingClientRect(), n = opts.n;
    const c = Math.floor(((ev.clientX - r.left) / r.width) * n), row = Math.floor(((ev.clientY - r.top) / r.height) * n);
    return c >= 0 && c < n && row >= 0 && row < n ? [c, row] : null;
  };
  const paintAt = (ev) => { const h = cellAt(ev); if (!h || map[h[0]] === h[1]) return; const m = map.slice(); m[h[0]] = h[1]; setMap(m); };
  grid.addEventListener('pointerdown', (ev) => { painting = true; grid.setPointerCapture?.(ev.pointerId); paintAt(ev); });
  grid.addEventListener('pointermove', (ev) => { if (painting) paintAt(ev); });
  const stop = () => { painting = false; };
  grid.addEventListener('pointerup', stop); grid.addEventListener('pointercancel', stop);

  function paintPattern() {
    const n = opts.n, cols = `repeat(${n}, minmax(0, 1fr))`;
    document.body.classList.toggle('dense', n === 32);
    $('stepNums').style.gridTemplateColumns = cols;
    $('stepNums').replaceChildren(...map.map((v, i) => { const s = document.createElement('span'); s.textContent = n === 32 && i % 2 ? '' : i + 1; s.className = v === i ? '' : 'moved'; return s; }));
    grid.style.gridTemplateColumns = cols; grid.style.gridTemplateRows = `repeat(${n}, minmax(0, 1fr))`;
    $('rowNames').style.gridTemplateRows = `repeat(${n}, minmax(0, 1fr))`;
    $('rowNames').replaceChildren(...C.range(n).map((i) => { const s = document.createElement('span'); s.textContent = n === 32 && i % 4 ? '' : t('slice', { n: i + 1 }); return s; }));
    const frag = document.createDocumentFragment(), beat = n / 4;
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      const i = document.createElement('i');
      i.className = map[c] === r ? 'on' : r === c ? 'diag' : c % beat === 0 ? 'beat' : '';
      if (map[c] === r) i.title = t('cell', { s: c + 1, n: r + 1 });
      frag.append(i);
    }
    grid.replaceChildren(frag);
    const die = '<svg viewBox="0 0 16 16"><rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="5" cy="5" r="1.4" fill="currentColor"/><circle cx="11" cy="11" r="1.4" fill="currentColor"/></svg>';
    $('dice').style.gridTemplateColumns = cols;
    $('dice').replaceChildren(...C.range(n).map((i) => { const b = document.createElement('button'); b.innerHTML = die; b.title = t('diceT', { s: i + 1 }); b.setAttribute('aria-label', b.title); b.onclick = () => { const m = map.slice(); m[i] = C.randomStep(n); setMap(m); }; return b; }));
    paintPitch();
    paintStrips();
    markNow(nowStep);
  }
  // The step Listen is playing: its column is outlined.
  let nowStep = -1;
  function markNow(i) {
    nowStep = i;
    const n = opts.n;
    grid.querySelectorAll('i.now').forEach((x) => x.classList.remove('now'));
    $('stepNums').querySelectorAll('.now').forEach((x) => x.classList.remove('now'));
    if (i < 0 || i >= n) return;
    $('stepNums').children[i]?.classList.add('now');
    const cell = grid.children[map[i] * n + i]; cell?.classList.add('now');
  }

  // ---- Pitch lane and reverse row ------------------------------------------------------------
  const lane = $('pitch');
  const MAXP = 12;
  function paintPitch() {
    const n = opts.n, cols = `repeat(${n}, minmax(0, 1fr))`;
    lane.style.gridTemplateColumns = cols; $('revRow').style.gridTemplateColumns = cols;
    lane.replaceChildren(...pitch.map((v, i) => {
      const c = document.createElement('div'); c.className = 'pc'; c.title = t('pitchCell', { s: i + 1, v: v > 0 ? `+${v}` : v });
      if (v) {
        const b = document.createElement('div'); b.className = 'pb';
        const h = (Math.min(MAXP, Math.abs(v)) / MAXP) * 50;
        if (v > 0) { b.style.bottom = '50%'; b.style.height = `${h}%`; } else { b.style.top = '50%'; b.style.height = `${h}%`; }
        const lab = document.createElement('div'); lab.className = 'pv'; lab.textContent = v > 0 ? `+${v}` : v;
        if (v > 0) lab.style.top = '1px'; else lab.style.bottom = '1px';
        if (n < 32) c.append(lab);
        c.append(b);
      }
      return c;
    }));
    const arrow = '<svg viewBox="0 0 10 10"><path d="M7.5 1.5L3 5l4.5 3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    $('revRow').replaceChildren(...rev.map((on, i) => { const b = document.createElement('button'); b.className = on ? 'on' : ''; b.innerHTML = arrow; b.title = t('revCell', { s: i + 1 }); b.setAttribute('aria-pressed', on ? 'true' : 'false'); b.onclick = () => { const r = rev.slice(); r[i] = !r[i]; setRev(r); }; return b; }));
  }
  let dragP = null;
  const pitchAt = (ev) => {
    const r = lane.getBoundingClientRect(), n = opts.n;
    const i = Math.floor(((ev.clientX - r.left) / r.width) * n);
    const v = Math.round((0.5 - (ev.clientY - r.top) / r.height) * 2 * MAXP);
    return i >= 0 && i < n ? [i, Math.max(-MAXP, Math.min(MAXP, v))] : null;
  };
  lane.addEventListener('pointerdown', (ev) => { dragP = true; lane.setPointerCapture?.(ev.pointerId); const h = pitchAt(ev); if (h && pitch[h[0]] !== h[1]) { const p = pitch.slice(); p[h[0]] = h[1]; setPitch(p); } });
  lane.addEventListener('pointermove', (ev) => { if (!dragP) return; const h = pitchAt(ev); if (h && pitch[h[0]] !== h[1]) { const p = pitch.slice(); p[h[0]] = h[1]; setPitch(p); } });
  for (const e of ['pointerup', 'pointercancel']) lane.addEventListener(e, () => { dragP = null; });
  lane.addEventListener('dblclick', (ev) => { const h = pitchAt(ev); if (h) { const p = pitch.slice(); p[h[0]] = 0; setPitch(p); } });

  // ---- Listen ------------------------------------------------------------------------------
  let listen = () => {};
  function paintListen() {
    const on = player.playing;
    $('listen').classList.toggle('on', on);
    $('listen').innerHTML = on ? '<svg viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7" rx="1" fill="currentColor"/></svg>' : '<svg viewBox="0 0 10 10"><path d="M2 1.2v7.6L8.8 5z" fill="currentColor"/></svg>';
    $('listen').append(t(on ? 'listenStop' : 'listen'));
    $('listen').title = t('listenT');
  }
  $('listen').onclick = () => { if (player.playing) { player.stop(); paintListen(); } else void listen(); };

  // ---- Waveform strips --------------------------------------------------------------------
  function slicePath(env, a, b) {
    // env: peaks at even ticks over the range; a, b: indices. Drawn in a 52 x 40 box.
    const W = 52, H = 40, M = H / 2, pts = 26;
    let top = '', bot = '';
    for (let k = 0; k <= pts; k++) {
      const x = (k / pts) * W, i0 = Math.floor(a + ((b - a) * k) / pts), i1 = Math.max(i0 + 1, Math.floor(a + ((b - a) * (k + 1)) / pts));
      let v = 0; const end = Math.min(i1, Math.floor(b), env.length); for (let q = i0; q < end || q === i0; q++) v = Math.max(v, env[q] ?? 0);
      const h = Math.max(0.6, Math.min(1, v) * (M - 2));
      top += `${k ? 'L' : 'M'}${x.toFixed(1)} ${(M - h).toFixed(1)}`; bot = `L${x.toFixed(1)} ${(M + h).toFixed(1)}` + bot;
    }
    return top + bot + 'Z';
  }
  function paintStrips() {
    const n = opts.n, cols = `repeat(${n}, minmax(0, 1fr))`;
    $('orig').style.gridTemplateColumns = cols; $('res').style.gridTemplateColumns = cols;
    $('origTitle').textContent = t('orig', { n });
    $('resTitle').textContent = t('res');
    $('resNote').textContent = view ? t('resNote', { name: view.newName }) : '';
    if (!view?.edges) { $('orig').replaceChildren(); $('res').replaceChildren(); return; }
    const { env, edges, r0, r1 } = view, P = env.length;
    const idx = (tick) => ((tick - r0) / (r1 - r0)) * (P - 1);
    const used = new Set(map);
    const paths = C.range(n).map((j) => slicePath(env, idx(edges[j]), idx(edges[j + 1])));
    $('orig').replaceChildren(...paths.map((d, j) => {
      const el = document.createElement('div'); el.className = `sl${used.has(j) ? ' on' : ''}`;
      el.innerHTML = `<svg viewBox="0 0 52 40" preserveAspectRatio="none"><path class="wf" d="${d}"/></svg><span class="n">${n === 32 && j % 2 ? '' : j + 1}</span>`;
      return el;
    }));
    $('res').replaceChildren(...map.map((j, i) => {
      const el = document.createElement('div'); el.className = 'sl';
      const tf = rev[i] ? 'translate(52 0) scale(-1 1)' : '';
      el.innerHTML = `<svg viewBox="0 0 52 40" preserveAspectRatio="none"><g transform="${tf}"><path class="wf" d="${paths[j]}"/></g></svg>`;
      return el;
    }));
  }
  function paintView() {
    const has = !!view;
    $('empty').hidden = has;
    for (const id of ['origCard', 'gridCard', 'resCard']) $(id).hidden = !has;
    if (!has) { $('clipName').textContent = ''; $('clipInfo').textContent = ''; $('per').textContent = ''; return; }
    $('clipName').textContent = view.name;
    $('clipInfo').textContent = t('clipInfo', { track: view.track, from: view.from, to: view.to });
    const stepTicks = (view.r1 - view.r0) / opts.n, nv = C.noteValue(stepTicks, view.whole);
    $('per').textContent = nv ? t('per', { v: nv }) : t('perMs', { v: Math.round(view.stepMs) });
  }
  let recut = () => {};
  paintStatic();

  // ---- LUNA --------------------------------------------------------------------------------
  let luna, built;
  async function build() {
    const s = luna.sessions.current();
    if (s === built) return;
    built = s;
    if (!s) { view = null; $('empty').textContent = t('noSession'); paintView(); return; }
    await s.ready(); if (s !== built) return;
    await s.musical.ready();
    const tl = s.musical.timeline, ctx = s.context;
    const WHOLE = 4 * Luna.TICKS_PER_BEAT;
    const cache = new Luna.Waveforms({ maxPages: 1024 });
    let seq = 0;
    let src = null;   // { tk, lane, clip, r0, r1 }

    const empty = (key, vars) => { view = null; src = null; $('empty').textContent = t(key, vars); paintView(); paintTop(); };
    // The break: the first selected audio track, its clip under the range start (or its first
    // clip), over the range clamped to that clip, or the whole clip.
    async function pick() {
      const ids = ctx.selectionTracks.value ?? [];
      const tk = ids.map((id) => s.tracks.byId(id)).find((x) => x && x.trackType?.value === 'audio');
      if (!tk) return { why: 'none' };
      const lane = s.playlistFor(tk);
      if (!lane) return { why: 'noClip' };
      await lane.clips.load();
      const S = ctx.selectionStart.value, E = ctx.selectionStop.value;
      const ranged = typeof S === 'number' && typeof E === 'number' && E > S;
      const clips = lane.clips.items.filter((c) => (c.clipType?.value ?? 'audio') === 'audio' && c.stop.value > c.start.value).sort((a, b) => a.start.value - b.start.value);
      const clip = ranged ? clips.find((c) => c.start.value <= S && c.stop.value > S) ?? clips.find((c) => c.start.value >= S && c.start.value < E) : clips[0];
      if (!clip) return { why: 'noClip' };
      const r0 = ranged ? Math.max(S, clip.start.value) : clip.start.value, r1 = ranged ? Math.min(E, clip.stop.value) : clip.stop.value;
      return { tk, lane, clip, r0, r1 };
    }
    // Peaks at evenly spaced ticks over the range, about every 2 ms, 0 to 1.
    async function envelope(lane, clip, r0, r1) {
      await lane.compiledClips?.load?.().catch(() => undefined);
      await s.sources?.load?.().catch(() => undefined);
      const secs = tl.seconds(r1) - tl.seconds(r0);
      const P = Math.max(256, Math.min(20000, Math.round(secs * 500)));
      const env = new Float32Array(P);
      const segs = (lane.compiledClips?.inOrder?.() ?? []).filter((g) => g.clipUid?.value === clip.id && g.stop.value > r0 && g.start.value < r1);
      let got = 0;
      for (const g of segs) {
        const audio = Luna.compiledClipAudio(tl, g, clip, s.sources);
        if (!audio) continue;
        const a = Math.max(r0, g.start.value), b = Math.min(r1, g.stop.value);
        const nsA = Math.max(audio.startNs, Luna.audioNsAtTick(tl, g, audio, a)), nsB = Math.min(audio.stopNs, Luna.audioNsAtTick(tl, g, audio, b));
        if (!(nsB > nsA)) continue;
        let rg; try { rg = await cache.range(audio.source, nsA, nsB, 'fine'); } catch (e) { note('overview', { e: errText(e) }); continue; }
        if (!rg?.count) continue;
        const per = Math.max(1, Math.round((2e6) / rg.pairNs));
        for (let k = 0; k < P; k++) {
          const tick = r0 + ((r1 - r0) * k) / (P - 1);
          if (tick < a || tick > b) continue;
          const p0 = Math.floor(Luna.audioNsAtTick(tl, g, audio, tick) / rg.pairNs) - rg.index;
          let pk = 0;
          for (let p = p0; p < p0 + per; p++) { if (p < 0 || p >= rg.count) continue; for (const ch of rg.channels) pk = Math.max(pk, Math.abs(ch.min[p]), Math.abs(ch.max[p])); }
          env[k] = pk; got++;
        }
      }
      return got ? env : null;
    }
    // ---- The audio, for Listen and for pitched or reversed steps -----------------------------
    // Source seconds at a tick of the original clip (follows its warps and offset).
    const srcSecAt = (tick) => {
      const segs = src?.segs ?? [];
      const g = segs.find((x) => x.start.value <= tick && x.stop.value >= tick) ?? segs[0];
      const audio = g && Luna.compiledClipAudio(tl, g, src.clip, s.sources);
      return audio ? Luna.audioNsAtTick(tl, g, audio, tick) / 1e9 : null;
    };
    let audioFor = null, audioT0 = 0, audioErr = null;
    const ADD_ON_ID = 'com.fedetrillo.breakshuffle';
    const readBytes = (url) => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest(); xhr.open('GET', url); xhr.responseType = 'arraybuffer';
      xhr.onload = () => (xhr.response && xhr.status < 400 ? resolve(xhr.response) : reject(new Error(`cannot read the file (${xhr.status})`)));
      xhr.onerror = () => reject(new Error('cannot read the file')); xhr.send();
    });
    async function loadAudio() {
      const key = `${src?.clip?.id}:${view?.r0}:${view?.r1}`;
      if (audioFor === key && player.buffer) return true;
      say('loadingAudio');
      try {
        let bytes = window.__bsTestBytes ?? null;
        if (!bytes) {
          const uid = src.clip.sourceUid.value;
          const path = s.sourcePath(uid);
          if (!path) throw new Error('the file of this clip was not found');
          const url = await luna.gui.serveMediaFile(ADD_ON_ID, path);
          bytes = await readBytes(url);
        }
        const sr = s.sources?.byId?.(src.clip.sourceUid.value)?.sampleRate?.value;
        const full = await player.decode(bytes, sr || undefined);
        // Keep only what the range can reach: from its first slice to well past its end.
        const a = Math.max(0, Math.min(...view.edges.map((x) => srcSecAt(x) ?? 0)) - 0.02);
        const regionSec = tl.seconds(view.r1) - tl.seconds(view.r0);
        const b = Math.min(full.duration, (srcSecAt(view.r1) ?? a + regionSec) + Math.max(2, 2.2 * regionSec));
        const i0 = Math.floor(a * full.sampleRate), i1 = Math.max(i0 + 1, Math.ceil(b * full.sampleRate));
        const crop = new AudioBuffer({ numberOfChannels: full.numberOfChannels, length: i1 - i0, sampleRate: full.sampleRate });
        for (let c = 0; c < full.numberOfChannels; c++) crop.copyToChannel(full.getChannelData(c).subarray(i0, i1), c);
        player.setBuffer(crop); audioT0 = i0 / full.sampleRate; audioFor = key; audioErr = null;
        note('audio', { sr: full.sampleRate, ch: full.numberOfChannels, secs: Math.round(crop.duration * 10) / 10 });
        say(null);
        return true;
      } catch (err) { audioErr = errText(err); note('audio failed', { e: audioErr }); say('noPreview', { e: audioErr }, 'bad', 9000); return false; }
    }
    // The recipe for step i (see player.js), from the current pattern.
    function stepRecipe(i, e) {
      const j = map[i];
      const dur = tl.seconds(e[i + 1]) - tl.seconds(e[i]);
      const sa = srcSecAt(e[j]) ?? 0, sb = srcSecAt(e[j + 1]) ?? sa + dur;
      const w = (sb - sa) / Math.max(1e-6, tl.seconds(e[j + 1]) - tl.seconds(e[j]));
      const gain = 10 ** ((Number(src?.clip?.gain?.value) || 0) / 20);
      return { dur, off: sa - audioT0, w, semis: pitch[i] || 0, rev: !!rev[i], gain };
    }
    listen = async () => {
      if (!src || !view?.edges || busy) return;
      if (!(await loadAudio())) return;
      player.play(() => (view?.edges ? { steps: C.range(opts.n).map((i) => stepRecipe(i, view.edges)), fade: Math.max(0.0005, opts.fade / 1000) } : null), (i) => markNow(i));
      paintListen();
    };

    recut = () => {
      if (!view) return;
      view.edges = C.edges(view.r0, view.r1, opts.n, opts.by === 'hits' ? view.env : null);
      view.stepMs = ((tl.seconds(view.r1) - tl.seconds(view.r0)) * 1000) / opts.n;
      paintView(); paintStrips();
    };
    async function refresh() {
      const my = ++seq;
      const p = await pick();
      if (my !== seq) return;
      if (p.why) { empty(p.why); return; }
      if ((p.r1 - p.r0) / 32 < WHOLE / 128) { empty('tooShort', { n: 32 }); return; }
      src = p;
      const name = p.clip.name?.value || p.tk.name.value;
      view = { name, track: p.tk.name.value, from: tl.formatBarBeat(p.r0), to: tl.formatBarBeat(p.r1), r0: p.r0, r1: p.r1, whole: WHOLE, env: new Float32Array(256), newName: `${p.tk.name.value} Shuffle` };
      recut(); paintTop();
      say('reading');
      const env = await envelope(p.lane, p.clip, p.r0, p.r1);
      if (my !== seq) return;
      p.segs = (p.lane.compiledClips?.inOrder?.() ?? []).filter((g) => g.clipUid?.value === p.clip.id);
      if (player.playing) { player.stop(); paintListen(); }
      if (env) { view.env = env; say(null); } else say('noOverview', {}, '', 6000);
      recut();
      note('picked', { track: view.track, clip: name, from: view.from, to: view.to, peaks: env?.length ?? 0 });
    }

    paintTop = () => {
      $('apply').disabled = busy || !src;
      $('undo').disabled = busy || !made;
      $('undo').title = made ? t('undoT', { name: made.name }) : '';
      for (const id of ['pStraight', 'pReverse', 'pStutter', 'pRandom', 'pLeft', 'pRight', 'listen']) $(id).disabled = busy || (id === 'listen' && !src);
    };

    // ---- Create the new track ---------------------------------------------------------------
    async function waitFor(fn, ms = 4000) { for (let k = 0; k < ms / 50; k++) { const v = await fn(); if (v) return v; await sleep(50); } return null; }
    async function clipsOn(lane, a, b) { await lane.clips.load(); return lane.clips.items.filter((c) => c.stop.value > a && c.start.value < b).sort((x, y) => x.start.value - y.start.value); }
    async function apply() {
      if (busy || !src || !view?.edges) return;
      busy = true; paintTop();
      const keep = { S: ctx.selectionStart.value, E: ctx.selectionStop.value, T: [...(ctx.selectionTracks.value ?? [])] };
      const { tk, clip, r0, r1 } = src, n = opts.n, e = view.edges.slice(), pattern = map.slice();
      const moves = C.plan(pattern, e, pitch.map((v, i) => (rev[i] ? v || 1e-9 : v)));
      const special = (m) => !!(pitch[m.step] || rev[m.step]);
      if (player.playing) { player.stop(); paintListen(); }
      if (moves.some(special) && !(await loadAudio())) { busy = false; paintTop(); say('needAudio', { e: audioErr }, 'bad', 9000); return; }
      let track = null;
      note('apply', { n, by: opts.by, fade: opts.fade, map: pattern.join(','), pitch: pitch.join(','), rev: rev.map((x) => (x ? 1 : 0)).join(''), moves: moves.length });
      try {
        say('creating');
        const name = view.newName;
        [track] = await s.newTrack({ name, trackType: 'audio', stemFormat: tk.stemFormat?.value || 'stereo', makeNameUnique: true });
        made = { id: track.id, name: track.name.value ?? name }; paintTop();
        const lane = await waitFor(() => s.playlistFor(track));
        if (!lane) throw new Error('the new track has no playlist');
        // 1. The steps in order: a copy of the clip in place, trimmed to the range.
        let base = await s.insertClip({ trackUid: track.id, copyOf: clip, startTick: clip.start.value, stopTick: clip.stop.value });
        if (base.start.value < r0 || base.stop.value > r1) { await base.trim(r0, r1); }
        // 2. The reference, past the range on the same track, cut into slices.
        const D = Math.ceil((r1 - r0) / WHOLE) * WHOLE + WHOLE;
        note('step', { at: 'base', start: base.start.value, stop: base.stop.value });
        // A copy made with insert_clip (copyOf): same audio, warps and gain, at the new place.
        const copyAt = (c, at) => s.insertClip({ trackUid: track.id, copyOf: c, startTick: at, stopTick: at + (c.stop.value - c.start.value) });
        const refWhole = await copyAt(base, r0 + D);
        note('step', { at: 'reference' });
        const inner = (x) => e.slice(1, -1).map((v) => v + x);
        if (n > 1) await refWhole.split(inner(D));
        const ref = await clipsOn(lane, r0 + D, r1 + D);
        note('step', { at: 'slices', n: ref.length });
        // 3. The steps that play another slice: their piece goes, a copy of that slice comes.
        if (moves.length) {
          const changed = (k) => pattern[k] !== k || !!pitch[k] || !!rev[k];
          const cut = e.slice(1, -1).filter((v, i) => changed(i) || changed(i + 1));
          if (cut.length) await base.split(cut);
          let i = 0;
          for (const m of moves) {
            say('placing', { i: ++i, n: moves.length });
            const here = (await clipsOn(lane, m.at, e[m.step + 1])).filter((c) => c.start.value >= m.at - 2 && c.stop.value <= e[m.step + 1] + 2 && c.start.value < r0 + D);
            for (const c of here) await c.delete();
            if (special(m)) {
              // Pitched or reversed: rendered here, the way Listen plays it, and put in as a file.
              say('rendering', { i, n: moves.length });
              const out = await player.renderStep(stepRecipe(m.step, e));
              const file = await s.uploadFile({ bytes: window.BSAudio.wav(out), name: `${made.name} ${m.step + 1}${rev[m.step] ? ' rev' : ''}${pitch[m.step] ? ` ${pitch[m.step] > 0 ? '+' : ''}${pitch[m.step]}` : ''}.wav` });
              await s.insertClip({ trackUid: track.id, sourceUid: file.id, startTick: m.at, stopTick: e[m.step + 1], sourceStartNs: 0, sourceStopNs: Math.round(out.duration * 1e9) });
              continue;
            }
            const from = ref.find((c) => Math.abs(c.start.value - (e[m.slice] + D)) < 4);
            if (!from) { note('slice not found', { slice: m.slice }); continue; }
            const copy = await copyAt(from, m.at);
            // Longer than its step: trimmed to it (it lies on top until then, nothing is cut).
            if (copy.stop.value > m.stop + 2) await copy.trim(m.at, m.stop);
            // Shorter than its step (cut by hits): let the slice ring on, as a sample offset does.
            else if (copy.stop.value < e[m.step + 1] - 2) { try { await copy.trim(m.at, e[m.step + 1]); } catch (err) { note('extend failed', { e: errText(err) }); } }
          }
        }
        note('step', { at: 'placed' });
        // 4. Tidy up and fade every cut.
        say('cleaning');
        for (const c of await clipsOn(lane, r1, r1 + 3 * D)) { if (c.start.value >= r1) await c.delete(); }
        if (opts.fade > 0 && n > 1) { say('fading'); try { await lane.addFades({ startTick: r0, stopTick: r1, lengthNs: opts.fade * 1e6 }); } catch (err) { note('fades failed', { e: errText(err) }); } }
        // 5. One clip: LUNA's own Consolidate over the range, on the new track alone.
        if (opts.cons) {
          say('consolidating');
          try {
            await s.selectTimeline({ tracks: [track], startTick: r0, stopTick: r1 });
            await ctx.consolidate();
            const until = performance.now() + (window.__bsConsMaxMs ?? 90000);
            for (let k = 0; (await clipsOn(lane, r0, r1)).length > 1 && performance.now() < until; k++) await sleep(250);
            note('consolidated', { clips: (await clipsOn(lane, r0, r1)).length });
          } catch (err) { note('consolidate failed', { e: errText(err) }); }
        }
        const left = await clipsOn(lane, r0, r1 + D + WHOLE);
        note('done', { track: made.name, clips: left.length });
        say('done', { name: made.name, n }, 'ok', 9000);
      } catch (err) {
        note('apply failed', { e: errText(err), stack: String(err?.stack || '').split('\n').slice(0, 4).join(' | ') });
        say('failed', { e: errText(err) }, 'bad', 9000);
      }
      try { await ctx.selectionTracks.set(keep.T); if (typeof keep.S === 'number') { await ctx.selectionStart.set(keep.S); await ctx.selectionStop.set(keep.E); } } catch (err) { note('selection not restored', { e: errText(err) }); }
      busy = false; paintTop();
    }
    $('apply').onclick = () => void apply();
    $('undo').onclick = async () => {
      if (!made || busy) return;
      busy = true; paintTop();
      try { await s.deleteTracks([made.id]); say('undone', { name: made.name }, 'ok', 6000); note('undone', { track: made.name }); made = null; }
      catch (err) { note('undo failed', { e: errText(err) }); say('failed', { e: errText(err) }, 'bad', 9000); }
      busy = false; paintTop();
    };

    // ---- Report: Alt-click on the version ---------------------------------------------------
    let toastTimer;
    const toast = (key) => { clearTimeout(toastTimer); $('toast').textContent = t(key); $('toast').hidden = false; toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4000); };
    $('ver').onclick = async (ev) => {
      if (!ev.altKey) return;
      const text = JSON.stringify({ addOn: 'Break Shuffle', version: VERSION, luna: luna?.version?.value ?? luna?.engineVersion?.value ?? null, platform: navigator.platform, lang, opts, map, view: view && { track: view.track, from: view.from, to: view.to }, log }, null, 2);
      try { if (await AddOnCopy(text)) toast('report'); } catch { toast('reportFail'); }
    };

    let timer;
    const later = () => { if (busy) return; clearTimeout(timer); timer = setTimeout(() => { if (!busy) void refresh(); }, 200); };
    for (const p of [ctx.selectionStart, ctx.selectionStop, ctx.selectionTracks]) p?.onChange?.(later);
    await refresh();
  }

  (async () => {
    for (;;) { try { luna = await Luna.connect(); break; } catch { say('waiting'); await sleep(1500); } }
    Luna.bindShortcuts(luna, { onError: () => undefined });
    await luna.sessions.ready();
    luna.sessions.focused.onChange(() => void build());
    await build();
    window.AddOnTour?.attach({
      button: $('help'), key: `${KEY}tourSeen`,
      labels: () => ({ next: t('tNext'), back: t('tBack'), skip: t('tSkip'), done: t('tDone') }),
      language: {
        sel: '#lang',
        list: () => Object.keys(I18N).map((c) => [c, I18N[c]._name]),
        current: () => lang,
        set: (c) => { $('lang').value = c; $('lang').dispatchEvent(new Event('change')); },
        title: () => t('langT'), text: () => t('langX'),
      },
      steps: () => [
        { sel: '#pill', title: () => t('g1t'), text: () => t('g1') },
        { sel: '#settings', title: () => t('g2t'), text: () => t('g2') },
        { sel: '#gridCard', title: () => t('g3t'), text: () => t('g3') },
        { sel: '#pRandom', title: () => t('g4t'), text: () => t('g4') },
        { sel: '#pitchCard', title: () => t('g6t'), text: () => t('g6') },
        { sel: '#revRow', title: () => t('g8t'), text: () => t('g8') },
        { sel: '#listen', title: () => t('g7t'), text: () => t('g7') },
        { sel: '#apply', title: () => t('g5t'), text: () => t('g5') },
        { sel: '#help', title: () => t('zt'), text: () => t('z') },
      ],
    });
  })();
})();
