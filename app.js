(() => {
  const $ = id => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const fmt = Plan.fmt;

  // ---------- Log ----------
  const logLines = [];
  function log(msg, cls) {
    const t = new Date().toLocaleTimeString([], { hour12: false });
    logLines.push(`${t}  ${msg}`);
    const d = document.createElement('div');
    if (cls) d.className = cls;
    d.textContent = `${t}  ${msg}`;
    $('log').prepend(d);
  }
  $('btnCopyLog').onclick = () => copyText(logLines.join('\n'), $('logMsg'), 'Log copied');

  async function copyText(text, msgEl, okMsg) {
    try { await navigator.clipboard.writeText(text); msgEl.textContent = okMsg; }
    catch (e) { msgEl.textContent = 'Copy failed. Long-press to select instead.'; }
    setTimeout(() => { msgEl.textContent = ''; }, 3000);
  }

  // ---------- Storage (per device) ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('tm_' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('tm_' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
  };

  const DEFAULTS = {
    intervals: { total: 30, len: 2, ratio: 1, easyInc: 6, hardInc: 15, easySpd: 3.0, hardSpd: 3.0 },
    push: { hardLen: 12, cycles: 2, hardInc: 15, stepLen: 1, up: '6, 7, 8', down: '6, 4, 2, 0', easySpd: 3.0, hardSpd: 3.0 },
  };
  const settings = {
    intervals: { ...DEFAULTS.intervals, ...store.get('intervals', {}) },
    push: { ...DEFAULTS.push, ...store.get('push', {}) },
  };
  let custom = store.get('custom', null) || { len: 1, by: 'count', count: 10, total: 10, cols: [] };
  let mode = store.get('mode', 'intervals');

  // ---------- Connection ----------
  Treadmill.onLog = log;
  Treadmill.onConn = (on, reconnected) => {
    $('connPill').textContent = on ? 'Connected' : 'Not connected';
    $('connPill').className = 'pill' + (on ? ' on' : '');
    $('btnConnect').textContent = on ? 'Disconnect' : 'Connect';
    if (run.plan) setView();
    if (on && reconnected && run.state === 'running') {
      const seg = currentSeg();
      if (seg) Treadmill.setIncline(seg.inc);  // re-apply after a dropped link
    }
    renderEditor();
  };
  $('btnConnect').onclick = () => Treadmill.connected ? Treadmill.disconnect() : Treadmill.connect();

  // ---------- Setup: built-in forms ----------
  function bindForm(name) {
    const form = $('f-' + name);
    form.querySelectorAll('[data-k]').forEach(inp => {
      const k = inp.dataset.k;
      inp.value = settings[name][k];
      inp.addEventListener('input', () => {
        const v = inp.type === 'text' ? inp.value : parseFloat(inp.value);
        if (inp.type !== 'text' && !Number.isFinite(v)) return;
        settings[name][k] = v;
        store.set(name, settings[name]);
        refreshPreview();
      });
    });
  }
  bindForm('intervals'); bindForm('push');

  function setMode(m) {
    mode = m; store.set('mode', m);
    document.querySelectorAll('.tabs [data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
    ['intervals', 'push', 'custom'].forEach(n => $('f-' + n).classList.toggle('hidden', n !== m));
    if (m === 'custom') renderEditor();
    refreshPreview();
  }
  document.querySelectorAll('.tabs [data-mode]').forEach(b => b.onclick = () => setMode(b.dataset.mode));

  const clampInc = v => Treadmill.clampIncline(v);

  function buildPlan() {
    if (mode === 'intervals') {
      const o = settings.intervals;
      const p = Plan.intervals({ ...o, easyInc: clampInc(o.easyInc), hardInc: clampInc(o.hardInc) });
      $('hardLenOut').value = fmt(o.len * o.ratio * 60);
      return p;
    }
    if (mode === 'push') {
      const o = settings.push;
      const p = Plan.push(o);
      p.segs.forEach(s => s.inc = clampInc(s.inc));
      return p;
    }
    const extra = custom.by === 'total' ? Math.max(0, custom.total * 60 - custom.cols.length * custom.len * 60) : 0;
    return Plan.custom({ len: custom.len, cols: custom.cols, extra, name: custom.name });
  }

  function refreshPreview() {
    const p = buildPlan();
    const s = Plan.stats(p);
    $('pvStats').textContent = p.segs.length ? `${fmt(s.total)} · ${s.segments} segments · avg incline ${s.avgInc}` : 'Nothing to run yet';
    drawProfile($('pvSvg'), p);
  }

  // ---------- Custom editor: one row per interval, steppers for incline and speed ----------
  function saveCustom() { store.set('custom', custom); }
  function customCount() {
    if (custom.by === 'total') return Math.max(1, Math.floor((custom.total * 60) / (custom.len * 60)));
    return Math.max(1, Math.min(90, Math.round(custom.count)));
  }
  function resizeCols() {
    const n = customCount();
    while (custom.cols.length < n) {
      const last = custom.cols[custom.cols.length - 1];
      custom.cols.push(last ? { ...last } : { inc: 6, spd: 3.0 });
    }
    custom.cols.length = n;
    saveCustom();
  }
  const r1 = v => Math.round(v * 10) / 10;
  const clampSpd = v => Math.max(0.5, Math.min(12, r1(v)));
  const rowInputs = [];  // [{ inc: input, spd: input }] per row, for in-place updates

  function stepper(value, onStep, onType, dec) {
    const wrap = document.createElement('div'); wrap.className = 'stp';
    const minus = document.createElement('button'); minus.textContent = '−';
    const plus = document.createElement('button'); plus.textContent = '+';
    const inp = document.createElement('input'); inp.type = 'number'; inp.inputMode = 'decimal'; inp.step = dec ? '0.1' : '1';
    inp.value = dec ? value.toFixed(1) : value;
    minus.onclick = () => onStep(-1); plus.onclick = () => onStep(1);
    inp.onchange = () => { const v = parseFloat(inp.value); if (Number.isFinite(v)) onType(v); else onType(null); };
    inp.onfocus = () => inp.select();
    wrap.append(minus, inp, plus);
    return { wrap, inp };
  }

  function showRow(i) {
    const c = custom.cols[i], f = rowInputs[i];
    if (f) { f.inc.value = c.inc; f.spd.value = c.spd.toFixed(1); }
  }

  function renderEditor() {
    if (mode !== 'custom') return;
    resizeCols();
    const box = $('rows'); box.innerHTML = ''; rowInputs.length = 0;
    const lenSec = custom.len * 60;
    custom.cols.forEach((c, i) => {
      const row = document.createElement('div'); row.className = 'crow';
      const n = document.createElement('div'); n.className = 'n'; n.textContent = i + 1;
      n.title = fmt(i * lenSec);
      const incS = stepper(c.inc,
        d => { c.inc = clampInc(c.inc + d); showRow(i); saveCustom(); refreshPreview(); },
        v => { c.inc = v == null ? c.inc : clampInc(v); showRow(i); saveCustom(); refreshPreview(); }, false);
      const spdS = stepper(c.spd,
        d => { c.spd = clampSpd(c.spd + d * 0.1); showRow(i); saveCustom(); refreshPreview(); },
        v => { c.spd = v == null ? c.spd : clampSpd(v); showRow(i); saveCustom(); refreshPreview(); }, true);
      const fd = document.createElement('button'); fd.className = 'fd'; fd.textContent = '⤓'; fd.title = 'Copy this row down to every row below';
      fd.onclick = () => { for (let j = i + 1; j < custom.cols.length; j++) custom.cols[j] = { ...c }; saveCustom(); custom.cols.forEach((_, j) => showRow(j)); refreshPreview(); };
      rowInputs.push({ inc: incS.inp, spd: spdS.inp });
      row.append(n, incS.wrap, spdS.wrap, fd);
      box.appendChild(row);
    });
    const n = custom.cols.length;
    $('rbFrom').max = $('rbTo').max = n;
    if (!$('rbFrom').value) $('rbFrom').value = 1;
    if (!$('rbTo').value || +$('rbTo').value > n) $('rbTo').value = n;
    refreshPreview();
  }

  $('rbApply').onclick = () => {
    const n = custom.cols.length;
    let from = parseInt($('rbFrom').value, 10), to = parseInt($('rbTo').value, 10);
    if (!Number.isFinite(from)) from = 1; if (!Number.isFinite(to)) to = n;
    from = Math.max(1, Math.min(n, from)); to = Math.max(from, Math.min(n, to));
    const inc = parseFloat($('rbInc').value), spd = parseFloat($('rbSpd').value);
    for (let i = from - 1; i < to; i++) {
      if (Number.isFinite(inc)) custom.cols[i].inc = clampInc(inc);
      if (Number.isFinite(spd)) custom.cols[i].spd = clampSpd(spd);
      showRow(i);
    }
    saveCustom(); refreshPreview();
  };

  $('cLen').value = String(custom.len);
  $('cBy').value = custom.by;
  $('cCount').value = custom.count;
  $('cTotal').value = custom.total;
  function syncBy() {
    $('cCountWrap').classList.toggle('hidden', custom.by !== 'count');
    $('cTotalWrap').classList.toggle('hidden', custom.by !== 'total');
  }
  syncBy();
  $('cLen').onchange = e => { custom.len = parseFloat(e.target.value); saveCustom(); renderEditor(); };
  $('cBy').onchange = e => { custom.by = e.target.value; syncBy(); saveCustom(); renderEditor(); };
  $('cCount').oninput = e => { const v = parseInt(e.target.value, 10); if (v > 0) { custom.count = v; renderEditor(); } };
  $('cTotal').oninput = e => { const v = parseFloat(e.target.value); if (v > 0) { custom.total = v; renderEditor(); } };

  $('fillAlt').onclick = () => {
    custom.cols.forEach((c, i) => { c.inc = i % 2 ? 15 : 6; });
    saveCustom(); custom.cols.forEach((_, j) => showRow(j)); refreshPreview();
  };

  // ---------- Templates (stored on this device for now) ----------
  let templates = store.get('templates', []);
  function renderTemplates() {
    const list = $('tplList'); list.innerHTML = '';
    if (!templates.length) { list.innerHTML = '<div class="muted">No templates yet. Design a workout above and save it.</div>'; return; }
    templates.forEach((t, i) => {
      const row = document.createElement('div'); row.className = 'tpl';
      const name = document.createElement('span');
      name.textContent = `${t.name} · ${t.cols.length} × ${t.len < 1 ? t.len * 60 + ' sec' : t.len + ' min'}`;
      const load = document.createElement('button'); load.className = 'small'; load.textContent = 'Load';
      load.onclick = () => {
        custom = { ...custom, len: t.len, by: 'count', count: t.cols.length, cols: t.cols.map(c => ({ ...c })), name: t.name };
        $('cLen').value = String(t.len); $('cBy').value = 'count'; $('cCount').value = t.cols.length; syncBy();
        $('tplName').value = t.name; saveCustom(); renderEditor();
        $('tplMsg').style.color = 'var(--good)'; $('tplMsg').textContent = `Loaded "${t.name}"`;
      };
      const del = document.createElement('button'); del.className = 'small'; del.textContent = 'Delete';
      del.onclick = () => { if (!confirm(`Delete template "${t.name}"?`)) return; templates.splice(i, 1); store.set('templates', templates); renderTemplates(); };
      row.append(name, load, del); list.appendChild(row);
    });
  }
  $('tplName').oninput = () => { $('tplMsg').textContent = ''; };
  $('tplSave').onclick = () => {
    const name = $('tplName').value.trim();
    if (!name) { $('tplMsg').style.color = 'var(--bad)'; $('tplMsg').textContent = 'Enter a name first'; return; }
    const t = { name, len: custom.len, cols: custom.cols.map(c => ({ ...c })) };
    const i = templates.findIndex(x => x.name.toLowerCase() === name.toLowerCase());
    if (i >= 0) templates[i] = t; else templates.push(t);
    store.set('templates', templates);
    custom.name = name; saveCustom();
    $('tplMsg').style.color = 'var(--good)'; $('tplMsg').textContent = i >= 0 ? `Updated "${name}"` : `Saved "${name}"`;
    renderTemplates();
  };
  renderTemplates();

  // ---------- Hill profile ----------
  function svgEl(tag, attrs, parent) {
    const el = document.createElementNS(NS, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(el);
    return el;
  }
  // Draws incline as a stepped hill (top) and speed as a strip (bottom), sized to the element in real pixels
  // so text never stretches. Redraws itself when the element changes size. Returns a progress setter.
  const drawnPlans = new Map();
  const resizeObs = window.ResizeObserver ? new ResizeObserver(entries => entries.forEach(en => {
    const svg = en.target, plan = drawnPlans.get(svg);
    if (!plan) return;
    const p = drawProfile(svg, plan);
    if (svg.id === 'runSvg' && run.prof) { run.prof = p; p.set(run.elapsed); }
  })) : null;
  function drawProfile(svg, plan) {
    if (resizeObs && !drawnPlans.has(svg)) resizeObs.observe(svg);
    drawnPlans.set(svg, plan);
    svg.innerHTML = '';
    const W = svg.clientWidth || 1000, H = svg.clientHeight || 240;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const T = Plan.totalSec(plan);
    if (!T) return { set() {} };
    const fs = Math.round(Math.max(13, Math.min(26, H * 0.06)));
    const stripH = Math.max(24, Math.round(H * 0.11)), stripY = H - stripH;
    const top = fs + 10, bottom = stripY - 10;
    const incs = plan.segs.map(s => s.inc), spds = plan.segs.map(s => s.spd);
    const lo = Math.min(0, ...incs), hi = Math.max(15, ...incs);
    const y = v => top + (hi - v) / (hi - lo) * (bottom - top), zy = y(0);
    const sLo = Math.min(...spds), sHi = Math.max(...spds);
    const clipId = svg.id + 'Clip';
    const clip = svgEl('clipPath', { id: clipId }, svgEl('defs', {}, svg));
    const clipRect = svgEl('rect', { x: 0, y: 0, width: 0, height: H }, clip);
    svgEl('line', { x1: 0, x2: W, y1: y(15), y2: y(15), stroke: '#8d99a9', 'stroke-width': 1, 'stroke-dasharray': '6 6', opacity: 0.5 }, svg);
    const future = svgEl('g', { fill: '#1D9E75', 'fill-opacity': 0.28 }, svg);
    const done = svgEl('g', { fill: '#1D9E75', 'fill-opacity': 0.9, 'clip-path': `url(#${clipId})` }, svg);
    const text = (x, yy, str, size) => { const t = svgEl('text', { x, y: yy, 'text-anchor': 'middle', 'font-size': size, 'font-weight': 600, fill: '#e8ecf1' }, svg); t.textContent = str; };
    let t = 0;
    plan.segs.forEach((s, i) => {
      const x = t / T * W, w = Math.max(s.dur / T * W - 1.5, 0.5), vy = y(s.inc);
      const r = { x, width: w, y: Math.min(vy, zy), height: Math.max(Math.abs(vy - zy), 2), rx: 2 };
      svgEl('rect', r, future); svgEl('rect', r, done);
      const op = sHi > sLo ? 0.3 + 0.6 * (s.spd - sLo) / (sHi - sLo) : 0.55;
      svgEl('rect', { x, width: w, y: stripY, height: stripH, rx: 3, fill: '#EF9F27', 'fill-opacity': op }, svg);
      const prev = plan.segs[i - 1];
      // Label a value only where it changes, and only if there is room.
      if ((!prev || prev.inc !== s.inc) && w >= fs * 1.6) text(x + w / 2, Math.min(vy, zy) - 6, s.inc, fs);
      if ((!prev || prev.spd !== s.spd) && w >= fs * 2.2) text(x + w / 2, stripY + stripH / 2 + fs * 0.36, s.spd.toFixed(1), fs);
      t += s.dur;
    });
    svgEl('line', { x1: 0, x2: W, y1: zy, y2: zy, stroke: '#8d99a9', 'stroke-width': 1.5 }, svg);
    const now = svgEl('line', { x1: 0, x2: 0, y1: 0, y2: H, stroke: '#ffffff', 'stroke-width': 3, opacity: 0 }, svg);
    return {
      set(sec) {
        const x = Math.min(W, sec / T * W);
        clipRect.setAttribute('width', x);
        now.setAttribute('x1', x); now.setAttribute('x2', x); now.setAttribute('opacity', 1);
      },
    };
  }

  // ---------- Sound ----------
  let audio = null;
  function beep(freq = 880, ms = 120, vol = 0.25) {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = freq; g.gain.value = vol;
      o.connect(g); g.connect(audio.destination);
      o.start(); o.stop(audio.currentTime + ms / 1000);
    } catch (e) { /* no audio */ }
  }

  // ---------- Wake lock ----------
  let wake = null;
  async function keepAwake() {
    try { if ('wakeLock' in navigator && !wake) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch (e) { /* not allowed */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && run.state !== 'idle') keepAwake(); });

  // ---------- Run engine ----------
  const run = { state: 'idle', plan: null, elapsed: 0, last: 0, idx: -1, timer: null, prof: null, samples: [], startedAt: null, finishedAt: null, distStart: null, lastBeepSec: null, sampleClock: 0, sid: null, hardSec: 0, pausedSec: 0, pauseStart: null, draftId: null };
  const HARD_INC = 8;  // same threshold as planner_settings.treadmill_hiit_min_incline
  const newId = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  function currentSeg() { return run.plan && run.idx >= 0 ? run.plan.segs[run.idx] : null; }

  function show(id) {
    ['setup', 'run', 'done'].forEach(s => $(s).classList.toggle('hidden', s !== id));
    if (id !== 'run') document.body.classList.remove('running');
    window.scrollTo(0, 0);
  }

  function setView() {
    const s = run.state;
    $('ready').classList.toggle('hidden', s !== 'ready');
    $('active').classList.toggle('hidden', !(s === 'running' || s === 'paused'));
    $('pausedPanel').classList.toggle('hidden', s !== 'paused');
    $('manualCtl').classList.toggle('hidden', !(s === 'running' && !Treadmill.connected));
    const active = s === 'running' || s === 'paused';
    document.body.classList.toggle('running', active);
    if (active && run.plan) { run.prof = drawProfile($('runSvg'), run.plan); run.prof.set(run.elapsed); }
  }

  // The clock card cycles through three views on tap; the choice is remembered.
  const CLOCK_MODES = [
    { k: 'next', label: 'Next change' },
    { k: 'interval', label: 'Interval left' },
    { k: 'total', label: 'Workout left' },
  ];
  let clockMode = store.get('clockMode', 'next');
  $('clockCard').onclick = () => {
    const i = CLOCK_MODES.findIndex(m => m.k === clockMode);
    clockMode = CLOCK_MODES[(i + 1) % CLOCK_MODES.length].k;
    store.set('clockMode', clockMode);
    if (run.plan) paintRun();
  };

  // When the next segment with a different incline or speed starts, and what it is.
  function nextChange(idx) {
    const segs = run.plan.segs, cur = segs[idx];
    let t = 0;
    for (let i = 0; i < segs.length; i++) {
      if (i > idx && (segs[i].inc !== cur.inc || segs[i].spd !== cur.spd)) return { at: t, seg: segs[i] };
      t += segs[i].dur;
    }
    return null;
  }

  $('btnLoad').onclick = () => {
    const plan = buildPlan();
    if (!plan.segs.length) { alert('This workout has no segments. Check the settings.'); return; }
    Object.assign(run, { plan, state: 'ready', elapsed: 0, idx: -1, samples: [], startedAt: null, finishedAt: null, lastBeepSec: null, sampleClock: 0, sid: null, hardSec: 0, pausedSec: 0, pauseStart: null, draftId: null });
    const st = Plan.stats(plan);
    $('rdName').textContent = plan.name;
    $('rdStats').textContent = `${fmt(st.total)} · ${st.segments} segments · avg incline ${st.avgInc}` + (Treadmill.connected ? '' : ' · not connected, timer only');
    $('runMsg').textContent = '';
    setView(); show('run'); keepAwake();
    drawProfile($('rdSvg'), plan);
    run.prof = drawProfile($('runSvg'), plan);
    run.prof.set(0);
    if (Treadmill.connected) Treadmill.setIncline(plan.segs[0].inc);  // pre-set the first incline while stopped
    else log('Not connected: the workout will run as a timer only', 'note');
  };

  function countdown(n, done) {
    const el = $('countdown'); el.classList.remove('hidden');
    const stepFn = k => {
      if (k === 0) { el.classList.add('hidden'); beep(1320, 300); done(); return; }
      el.textContent = k; beep(880, 150);
      setTimeout(() => stepFn(k - 1), 1000);
    };
    stepFn(n);
  }

  function startOrResume() {
    $('runMsg').textContent = '';
    const resuming = run.state === 'paused';
    countdown(3, () => {
      if (Treadmill.connected) Treadmill.start();
      if (!resuming) { run.startedAt = new Date(); run.distStart = Treadmill.live.dist; run.sid = newId(); }
      beginTicking();
    });
  }
  let worn = store.get('worn', { pack: 0, ankle: 0 });
  $('wPack').value = worn.pack; $('wAnkle').value = worn.ankle;
  const readWorn = () => {
    worn = { pack: Math.max(0, parseFloat($('wPack').value) || 0), ankle: Math.max(0, parseFloat($('wAnkle').value) || 0) };
    store.set('worn', worn);
  };
  $('wPack').onchange = $('wAnkle').onchange = readWorn;
  $('btnStart').onclick = () => { readWorn(); run.worn = { ...worn }; startOrResume(); };
  $('btnResume').onclick = startOrResume;
  $('btnEndWorkout').onclick = () => finish();
  $('btnManualPause').onclick = () => pause('Timer paused');
  $('btnBack').onclick = () => { run.state = 'idle'; show('setup'); };
  Treadmill.onStartRefused = () => { $('runMsg').textContent = 'The treadmill would not start the belt. Press Start on the console; the workout keeps running.'; };

  function beginTicking() {
    if (run.pauseStart) { run.pausedSec += (Date.now() - run.pauseStart) / 1000; run.pauseStart = null; }
    run.state = 'running'; run.last = performance.now(); setView();
    clearInterval(run.timer); run.timer = setInterval(tick, 200);
    tick();
  }
  function pause(msg) {
    if (run.state !== 'running') return;
    tick();
    run.state = 'paused'; run.pauseStart = Date.now(); clearInterval(run.timer); setView();
    $('pausedMsg').textContent = msg || 'Paused';
  }

  // Follow the console: stopping the belt there pauses the workout; starting it again resumes.
  Treadmill.onStatus = op => {
    if ((op === 0x02 || op === 0x03) && run.state === 'running') pause('Belt stopped. Press Start on the console or tap Resume to carry on.');
    if (op === 0x04 && run.state === 'paused') beginTicking();
  };

  function enterSeg(i) {
    run.idx = i;
    const seg = run.plan.segs[i];
    if (Treadmill.connected) Treadmill.setIncline(seg.inc);
    log(`Segment ${i + 1}: ${seg.label} · incline ${seg.inc} · speed ${seg.spd.toFixed(1)}`);
  }

  function tick() {
    if (run.state !== 'running') return;
    const now = performance.now();
    const dt = (now - run.last) / 1000;
    run.elapsed += dt; run.last = now;
    // Time actually spent at hard incline (belt running only; pauses never reach this line).
    const cs = currentSeg() || run.plan.segs[0];
    const effInc = Treadmill.connected && Treadmill.live.inc != null ? Treadmill.live.inc : cs.inc;
    if (effInc >= HARD_INC) run.hardSec += dt;
    const a = Plan.at(run.plan, run.elapsed);
    if (!a) { finish(); return; }
    if (a.idx !== run.idx) {
      const prev = currentSeg(), seg = run.plan.segs[a.idx];
      enterSeg(a.idx);
      if (prev && (prev.inc !== seg.inc || prev.spd !== seg.spd)) beep(prev.spd !== seg.spd ? 1320 : 1100, 350);
    }
    // Warning beeps in the last 5 seconds before a real change.
    const nc = nextChange(a.idx);
    if (nc) {
      const left = nc.at - run.elapsed, sec = Math.ceil(left);
      if (left <= 5 && sec !== run.lastBeepSec) { run.lastBeepSec = sec; beep(880, 90, 0.18); }
    }
    // One sample per second for the summary.
    if (run.elapsed - run.sampleClock >= 1) {
      run.sampleClock = run.elapsed;
      run.samples.push({ spd: Treadmill.live.spd, inc: Treadmill.live.inc ?? currentSeg().inc });
    }
    paintRun();
    run.prof.set(run.elapsed);
  }

  function paintRun() {
    const plan = run.plan, T = Plan.totalSec(plan);
    const a = Plan.at(plan, run.elapsed) || { idx: plan.segs.length - 1, start: 0, end: T };
    const seg = plan.segs[a.idx], nc = nextChange(a.idx);
    const toNext = nc ? nc.at - run.elapsed : null, soon = toNext != null && toNext <= 10;
    const live = Treadmill.connected;

    $('rInc').textContent = live && Treadmill.live.inc != null ? Treadmill.live.inc : seg.inc;
    $('rIncSub').textContent = soon && nc.seg.inc !== seg.inc ? `Next ${nc.seg.inc} in ${Math.ceil(toNext)}` : `Target ${seg.inc}`;

    const liveSpd = Treadmill.live.spd, card = $('spdCard');
    $('rSpd').textContent = live && liveSpd != null ? liveSpd.toFixed(1) : seg.spd.toFixed(1);
    card.classList.remove('good', 'off', 'soon');
    if (soon && nc.seg.spd !== seg.spd) {
      card.classList.add('soon');
      $('rSpdSub').textContent = `Set ${nc.seg.spd.toFixed(1)} in ${Math.ceil(toNext)}`;
    } else if (live && liveSpd != null && run.state === 'running') {
      const on = Math.abs(liveSpd - seg.spd) <= 0.05;
      card.classList.add(on ? 'good' : 'off');
      $('rSpdSub').textContent = on ? `On target` : `Set ${seg.spd.toFixed(1)}`;
    } else $('rSpdSub').textContent = `Target ${seg.spd.toFixed(1)}`;

    let v, sub = '';
    if (clockMode === 'total') v = T - run.elapsed;
    else if (clockMode === 'interval') { v = a.end - run.elapsed; sub = `Interval ${a.idx + 1} of ${plan.segs.length}`; }
    else if (toNext != null) v = toNext;
    else { v = T - run.elapsed; sub = 'No more changes'; }
    $('clockLabel').textContent = CLOCK_MODES.find(m => m.k === clockMode).label;
    $('rClock').textContent = fmt(v);
    $('rClockSub').textContent = sub || 'Tap to switch';
  }
  Treadmill.onLive = () => { if (run.plan && (run.state === 'running' || run.state === 'paused')) paintRun(); };

  // ---------- Finish and summary ----------
  let summaryText = () => '';
  function finish() {
    clearInterval(run.timer);
    const wasActive = run.state === 'running' || run.state === 'paused';
    run.finishedAt = run.state === 'paused' && run.pauseStart ? new Date(run.pauseStart) : new Date();
    run.state = 'done';
    if (wasActive && $('autoStop').checked && Treadmill.connected) Treadmill.stop();
    beep(660, 200); setTimeout(() => beep(990, 400), 220);
    renderSummary();
    show('done');
  }

  // ISO timestamp with the local UTC offset, for example 2026-12-01T14:39:05-05:00
  function isoLocal(d) {
    const p = n => String(Math.abs(n)).padStart(2, '0'), off = -d.getTimezoneOffset();
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
      `${off >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
  }
  const round1 = v => Math.round(v * 10) / 10, round2 = v => Math.round(v * 100) / 100;

  // Time-weighted planned incline over the time actually run (used when the treadmill reported no incline).
  function plannedAvgInc(plan, upTo) {
    let t = 0, sum = 0;
    for (const s of plan.segs) { const d = Math.max(0, Math.min(s.dur, upTo - t)); sum += s.inc * d; t += s.dur; if (t >= upTo) break; }
    return upTo > 0 ? sum / upTo : plan.segs[0].inc;
  }

  function renderSummary() {
    const plan = run.plan, dur = Math.round(run.elapsed);
    const spdS = run.samples.map(s => s.spd).filter(v => v != null && v > 0);
    const incS = run.samples.map(s => s.inc).filter(v => v != null);
    const avg = x => x.length ? x.reduce((p, q) => p + q, 0) / x.length : null;
    const avgSpd = avg(spdS);                              // speed as reported by the treadmill, sampled once a second
    const avgInc = incS.length ? avg(incS) : plannedAvgInc(plan, run.elapsed);
    const distM = Treadmill.live.dist != null && run.distStart != null ? Treadmill.live.dist - run.distStart : null;
    const cal = Math.round(dur / 60 * 7 * 1.065);          // app's own estimate: 7 cal/min plus 6.5%, whatever the type
    const hardMin = run.hardSec / 60;
    const w = run.worn || { pack: 0, ankle: 0 };
    const tm = d => d ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '–';
    const date = (run.startedAt || new Date()).toLocaleDateString('en-CA');

    $('sumHead').textContent = `${plan.name} · ${fmt(dur)}`;
    const rows = [
      ['Start', tm(run.startedAt)], ['Finish', tm(run.finishedAt)],
      ['Distance', distM != null ? (distM / 1609.344).toFixed(2) + ' mi' : '–'],
      ['Avg speed', avgSpd != null ? avgSpd.toFixed(1) + ' mph' : '–'],
      ['Avg incline', avgInc.toFixed(1)],
      [`At ${HARD_INC}%+ incline`, fmt(run.hardSec)],
      ['Exercise cal', cal + ' (estimate)'],
      ['Weight worn', w.pack || w.ankle ? `${w.pack} lb pack, ${w.ankle} lb ankle` : 'None'],
    ];
    $('sumGrid').innerHTML = '';
    const calEl = [];
    rows.forEach(([k, v]) => {
      const d = document.createElement('div'); d.className = 'stat';
      d.innerHTML = `<div class="label"></div><div style="font-size:20px;font-weight:700"></div>`;
      d.children[0].textContent = k; d.children[1].textContent = v;
      if (k === 'Exercise cal') calEl.push(d);
      $('sumGrid').appendChild(d);
    });
    run.calCard = calEl[0];

    const base = {
      client_session_id: run.sid,
      name: plan.name,
      started_at: isoLocal(run.startedAt),
      finished_at: isoLocal(run.finishedAt),
      avg_incline_pct: Math.max(-6, Math.min(15, round1(avgInc))),
      pack_lbs: Math.max(0, Math.min(100, w.pack)),
      ankle_lbs: Math.max(0, w.ankle),
      hard_minutes: round1(hardMin),
      interval_plan: plan.segs.map(s => ({ minutes: round2(s.dur / 60), incline: s.inc, speed_hint: s.spd })),
      est_cal_physics: cal,
      location: 'Home',
    };
    if (avgSpd != null) base.avg_speed_mph = Math.min(12, round1(avgSpd));
    if (distM != null && distM >= 0) base.distance_mi = round2(distM / 1609.344);
    run.payload = base;
    run.pausedNote = run.pausedSec >= 30 ? `Paused about ${Math.round(run.pausedSec / 60)} min (not counted in the workout time).` : '';

    summaryText = () => {
      const e = run.draftId && Cloud.find(run.draftId), sv = e && e.sync && e.sync.status === 'saved' ? e.sync : null;
      return [
        `Treadmill workout ${date}`,
        `Workout: ${plan.name} (${plan.mode})`,
        `Start ${tm(run.startedAt)}, finish ${tm(run.finishedAt)}, duration ${fmt(dur)}`,
        `Distance ${rows[2][1]}, avg speed ${rows[3][1]}, avg incline ${rows[4][1]}, time at ${HARD_INC}%+ ${rows[5][1]}`,
        `Planned: ${plan.segs.map(s => `${s.inc}@${s.spd.toFixed(1)}×${fmt(s.dur)}`).join(', ')}`,
        `Weight worn: pack ${w.pack} lb, ankle weights ${w.ankle} lb`,
        `Satisfaction ${$('sat').value}/10`,
        $('sumNotes').value.trim() ? `Notes: ${$('sumNotes').value.trim()}` : '',
        sv ? `Saved to Supabase: workout ${sv.workout_id}, ${sv.type}, ${sv.exercise_cal} cal` : '',
      ].filter(Boolean).join('\n');
    };

    // Keep the finished session on the phone right away, as a draft, so closing the page never loses it.
    if (run.elapsed >= 60 && run.sid) {
      run.draftId = run.sid;
      Cloud.add({ id: run.sid, date, name: plan.name, savedAt: new Date().toISOString(), payload: base, sync: { status: 'draft' } });
      $('btnSave').classList.remove('hidden');
      showSaveState();
    } else {
      run.draftId = null;
      $('btnSave').classList.add('hidden');
      setSaveMsg('Under a minute, so nothing was saved.');
    }
    $('sat').value = 7; $('satOut').textContent = '7'; $('sumNotes').value = '';
  }

  function setSaveMsg(t, cls) { const el = $('saveMsg'); el.textContent = t; el.className = 'savemsg' + (cls ? ' ' + cls : ''); }

  // Show where the current session stands, and swap in the database's calorie number once saved.
  function showSaveState() {
    const e = run.draftId && Cloud.find(run.draftId);
    if (!e) return;
    const s = e.sync || {};
    if (s.status === 'saved') {
      setSaveMsg(`Saved · ${s.type} · ${s.exercise_cal} cal${s.duplicate ? ' (was already saved)' : ''}`, 'ok');
      $('btnSave').classList.add('hidden');
      if (run.calCard) { run.calCard.children[0].textContent = `Exercise cal (${s.type})`; run.calCard.children[1].textContent = s.exercise_cal + ' (logged)'; run.calCard.classList.add('good'); }
    } else if (s.status === 'error') setSaveMsg('Not saved: ' + s.error, 'bad');
    else if (s.status === 'pending') setSaveMsg(Cloud.configured() ? `Waiting to save${s.error ? ' (' + s.error + ')' : ''}. It retries automatically.` : 'Cloud save is not set up. Open Cloud save on the setup screen. The workout is kept on this phone.', 'warn');
    else setSaveMsg('Rate it, then tap Save workout.');
  }

  // Commit the session with the rating and notes, then try to save it.
  async function commitAndSave() {
    if (!run.draftId) return;
    const sat = parseInt($('sat').value, 10), notes = [$('sumNotes').value.trim(), run.pausedNote].filter(Boolean).join(' ');
    Cloud.update(run.draftId, e => {
      if (e.sync.status !== 'draft') return;
      e.payload.satisfaction_pct = sat * 10;
      if (notes) e.payload.notes = notes;
      e.sync.status = 'pending';
    });
    setSaveMsg('Saving…');
    await Cloud.flush(true);
    showSaveState();
  }
  $('btnSave').onclick = commitAndSave;
  $('sat').oninput = e => { $('satOut').textContent = e.target.value; };
  $('btnCopySum').onclick = () => copyText(summaryText(), $('copyMsg'), 'Summary copied. Paste it to Claude if you need it logged by hand.');
  $('btnNew').onclick = () => {
    const e = run.draftId && Cloud.find(run.draftId);
    if (e && e.sync.status === 'draft') commitAndSave();  // leaving the summary saves it with the rating shown
    run.state = 'idle'; show('setup');
  };

  // ---------- Cloud save: settings, badge, backup ----------
  function refreshCloudUi() {
    const n = Cloud.unsynced(), pill = $('syncPill');
    pill.classList.toggle('hidden', n === 0);
    pill.textContent = n === 1 ? '1 unsynced' : n + ' unsynced';
    $('cloudStatus').textContent = Cloud.configured() ? 'Set up on this phone.' : 'Not set up. Enter the publishable key and your access code below.';
    $('cloudStatus').className = 'muted ' + (Cloud.configured() ? 'okc' : '');
  }
  Cloud.onChange = refreshCloudUi;
  Cloud.onLog = log;
  $('cfgSave').onclick = () => {
    Cloud.setConfig({ key: $('cfgKey').value, token: $('cfgToken').value });
    $('cfgKey').value = ''; $('cfgToken').value = '';
    $('cfgMsg').textContent = 'Saved on this phone only.';
    setTimeout(() => { $('cfgMsg').textContent = ''; }, 3000);
    Cloud.flush(true).then(() => { refreshCloudUi(); if (run.draftId) showSaveState(); });
  };
  $('cfgClear').onclick = () => { if (confirm('Remove the access code and key from this phone?')) Cloud.clearConfig(); };
  $('syncPill').onclick = () => Cloud.flush(true).then(() => { refreshCloudUi(); if (run.draftId) showSaveState(); });
  $('cfgTest').onclick = async () => {
    $('cfgMsg').textContent = 'Testing…'; $('cfgMsg').className = 'muted';
    const r = await Cloud.test();
    $('cfgMsg').textContent = r.text; $('cfgMsg').className = r.ok ? 'okc' : 'errc';
  };
  $('btnExport').onclick = () => copyText(Cloud.exportJson(), $('exportMsg'), `Copied ${Cloud.history().length} sessions as JSON.`);

  // Keep trying quietly: on open, when the phone comes back online, and every minute.
  const quietFlush = () => { if (Cloud.unsynced()) Cloud.flush(false).then(() => { refreshCloudUi(); if (run.draftId && !$('done').classList.contains('hidden')) showSaveState(); }); };
  window.addEventListener('online', quietFlush);
  setInterval(quietFlush, 60000);

  // ---------- Start ----------
  window.addEventListener('resize', () => { if (mode === 'custom') renderEditor(); });
  setMode(mode);
  Cloud.commitDrafts();   // anything finished but never saved last time goes into the queue
  refreshCloudUi(); quietFlush();
  log('Version 1796222374');
  log(navigator.bluetooth ? 'Ready. Tap Connect, pick a workout, then Load workout.' : 'Bluetooth not available here. Use Chrome on Android.', navigator.bluetooth ? null : 'err');
})();
