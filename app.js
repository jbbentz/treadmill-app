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

  // ---------- Custom editor ----------
  let edMode = 'inc';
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
  function edRange() {
    return edMode === 'inc'
      ? { min: Treadmill.range.incMin, max: Treadmill.range.incMax, step: Treadmill.range.incStep || 1, color: 'var(--hill)', zero: 0 }
      : { min: 0.5, max: 8, step: 0.1, color: 'var(--pace)', zero: 0.5 };
  }
  function renderEditor() {
    if (mode !== 'custom') return;
    resizeCols();
    const r = edRange(), R = r.max - r.min, ed = $('ed'), lb = $('edLabels');
    ed.innerHTML = ''; lb.innerHTML = '';
    const zeroB = (r.zero - r.min) / R * 100;
    custom.cols.forEach(c => {
      const v = edMode === 'inc' ? c.inc : c.spd;
      const col = document.createElement('div'); col.className = 'col';
      const bar = document.createElement('div'); bar.className = 'bar';
      const h = Math.abs(v - r.zero) / R * 100;
      bar.style.bottom = (v >= r.zero ? zeroB : zeroB - h) + '%';
      bar.style.height = Math.max(h, 0.8) + '%';
      bar.style.background = r.color;
      if (v < 0) bar.style.opacity = '0.6';
      col.appendChild(bar); ed.appendChild(col);
    });
    if (edMode === 'inc') { const z = document.createElement('div'); z.className = 'zero'; z.style.bottom = zeroB + '%'; ed.appendChild(z); }
    const wide = ed.clientWidth / custom.cols.length >= 22;
    custom.cols.forEach((c, i) => {
      const s = document.createElement('span');
      const v = edMode === 'inc' ? c.inc : c.spd.toFixed(1);
      s.textContent = (wide || i % Math.ceil(22 / Math.max(1, ed.clientWidth / custom.cols.length)) === 0) ? v : '';
      lb.appendChild(s);
    });
    const vals = custom.cols.map(c => edMode === 'inc' ? c.inc : c.spd);
    $('edReadout').textContent = edMode === 'inc'
      ? `Incline ${r.min} to ${r.max} · drag to paint`
      : `Speed ${Math.min(...vals).toFixed(1)}–${Math.max(...vals).toFixed(1)} mph · drag to paint`;
    refreshPreview();
  }
  function paint(e) {
    const ed = $('ed'), rect = ed.getBoundingClientRect(), r = edRange();
    const i = Math.floor((e.clientX - rect.left) / rect.width * custom.cols.length);
    if (i < 0 || i >= custom.cols.length) return;
    const f = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height));
    let v = Math.round((r.min + f * (r.max - r.min)) / r.step) * r.step;
    v = Math.round(v * 10) / 10;
    if (edMode === 'inc') custom.cols[i].inc = v; else custom.cols[i].spd = v;
    renderEditor();
  }
  let painting = false;
  $('ed').addEventListener('pointerdown', e => { painting = true; $('ed').setPointerCapture(e.pointerId); paint(e); });
  $('ed').addEventListener('pointermove', e => { if (painting) paint(e); });
  ['pointerup', 'pointercancel'].forEach(ev => $('ed').addEventListener(ev, () => { if (painting) { painting = false; saveCustom(); } }));

  function setEdMode(m) { edMode = m; $('eInc').classList.toggle('on', m === 'inc'); $('eSpd').classList.toggle('on', m === 'spd'); renderEditor(); }
  $('eInc').onclick = () => setEdMode('inc');
  $('eSpd').onclick = () => setEdMode('spd');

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
    custom.cols.forEach((c, i) => { if (edMode === 'inc') c.inc = i % 2 ? 15 : 6; else c.spd = i % 2 ? 3.4 : 3.0; });
    saveCustom(); renderEditor();
  };
  $('fillAll').onclick = () => {
    const label = edMode === 'inc' ? 'Incline for every interval' : 'Speed (mph) for every interval';
    const v = parseFloat(prompt(label, edMode === 'inc' ? '6' : '3.0'));
    if (!Number.isFinite(v)) return;
    custom.cols.forEach(c => { if (edMode === 'inc') c.inc = clampInc(v); else c.spd = Math.max(0.5, Math.min(12, Math.round(v * 10) / 10)); });
    saveCustom(); renderEditor();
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
  // Draws incline as a stepped hill (top) and speed as a strip (bottom). Returns a progress setter.
  function drawProfile(svg, plan) {
    svg.innerHTML = '';
    const T = Plan.totalSec(plan);
    if (!T) return { set() {} };
    const incs = plan.segs.map(s => s.inc), spds = plan.segs.map(s => s.spd);
    const lo = Math.min(0, ...incs), hi = Math.max(15, ...incs);
    const top = 8, bottom = 182, y = v => top + (hi - v) / (hi - lo) * (bottom - top), zy = y(0);
    const sLo = Math.min(...spds), sHi = Math.max(...spds);
    const clipId = svg.id + 'Clip';
    const clip = svgEl('clipPath', { id: clipId }, svgEl('defs', {}, svg));
    const clipRect = svgEl('rect', { x: 0, y: 0, width: 0, height: 240 }, clip);
    svgEl('line', { x1: 0, x2: 1000, y1: y(15), y2: y(15), stroke: '#8d99a9', 'stroke-width': 1, 'stroke-dasharray': '6 6', opacity: 0.5 }, svg);
    const future = svgEl('g', { fill: '#1D9E75', 'fill-opacity': 0.28 }, svg);
    const done = svgEl('g', { fill: '#1D9E75', 'fill-opacity': 0.85, 'clip-path': `url(#${clipId})` }, svg);
    let t = 0;
    plan.segs.forEach(s => {
      const x = t / T * 1000, w = Math.max(s.dur / T * 1000 - 1, 0.5), vy = y(s.inc);
      const r = { x, width: w, y: Math.min(vy, zy), height: Math.max(Math.abs(vy - zy), 2) };
      svgEl('rect', r, future); svgEl('rect', r, done);
      const op = sHi > sLo ? 0.25 + 0.65 * (s.spd - sLo) / (sHi - sLo) : 0.55;
      svgEl('rect', { x, width: w, y: 196, height: 30, rx: 3, fill: '#EF9F27', 'fill-opacity': op }, svg);
      if (w > 70) {
        const tx = svgEl('text', { x: x + w / 2, y: 217, 'text-anchor': 'middle', 'font-size': 20, fill: '#e8ecf1' }, svg);
        tx.textContent = s.spd.toFixed(1);
      }
      t += s.dur;
    });
    svgEl('line', { x1: 0, x2: 1000, y1: zy, y2: zy, stroke: '#8d99a9', 'stroke-width': 1.5 }, svg);
    const now = svgEl('line', { x1: 0, x2: 0, y1: 0, y2: 230, stroke: '#ffffff', 'stroke-width': 3, opacity: 0 }, svg);
    return {
      set(sec) {
        const x = Math.min(1000, sec / T * 1000);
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
  const run = { state: 'idle', plan: null, elapsed: 0, last: 0, idx: -1, timer: null, prof: null, samples: [], startedAt: null, finishedAt: null, distStart: null, lastBeepSec: null, sampleClock: 0 };
  function currentSeg() { return run.plan && run.idx >= 0 ? run.plan.segs[run.idx] : null; }

  function show(id) { ['setup', 'run', 'done'].forEach(s => $(s).classList.toggle('hidden', s !== id)); window.scrollTo(0, 0); }

  $('btnLoad').onclick = () => {
    const plan = buildPlan();
    if (!plan.segs.length) { alert('This workout has no segments. Check the settings.'); return; }
    run.plan = plan; run.state = 'ready'; run.elapsed = 0; run.idx = -1; run.samples = []; run.startedAt = null; run.finishedAt = null;
    $('rName').textContent = plan.name;
    run.prof = drawProfile($('runSvg'), plan);
    run.prof.set(0);
    setButtons();
    paintRun();
    show('run');
    keepAwake();
    if (Treadmill.connected) Treadmill.setIncline(plan.segs[0].inc);  // pre-set the first incline while stopped
    else log('Not connected: the workout will run as a timer only', 'note');
  };

  function setButtons() {
    const s = run.state;
    $('btnStart').classList.toggle('hidden', s === 'running');
    $('btnStart').textContent = s === 'paused' ? 'Resume' : 'Start';
    $('btnPause').classList.toggle('hidden', s !== 'running');
    $('btnBack').classList.toggle('hidden', s === 'running' || s === 'paused');
  }

  function countdown(n, done) {
    const el = $('countdown'); el.classList.remove('hidden');
    const stepFn = k => {
      if (k === 0) { el.classList.add('hidden'); beep(1320, 300); done(); return; }
      el.textContent = k; beep(880, 150);
      setTimeout(() => stepFn(k - 1), 1000);
    };
    stepFn(n);
  }

  $('btnStart').onclick = () => {
    $('runMsg').textContent = '';
    const resuming = run.state === 'paused';
    countdown(3, () => {
      if (Treadmill.connected) Treadmill.start();
      if (!resuming) { run.startedAt = new Date(); run.distStart = Treadmill.live.dist; }
      beginTicking();
    });
  };
  Treadmill.onStartRefused = () => { $('runMsg').textContent = 'The treadmill would not start the belt. Press Start on the console; the workout keeps running.'; };

  function beginTicking() {
    run.state = 'running'; run.last = performance.now(); setButtons();
    clearInterval(run.timer); run.timer = setInterval(tick, 200);
    tick();
  }
  function pause(sendToBelt) {
    if (run.state !== 'running') return;
    tick();
    run.state = 'paused'; clearInterval(run.timer); setButtons();
    if (sendToBelt && Treadmill.connected) Treadmill.pause();
    $('runMsg').textContent = 'Paused';
  }
  $('btnPause').onclick = () => pause(true);

  $('btnSkip').onclick = () => {
    if (!run.plan || run.state === 'idle') return;
    const a = Plan.at(run.plan, run.elapsed);
    if (!a) return;
    run.elapsed = a.end; run.last = performance.now();
    if (run.state !== 'running') { const b = Plan.at(run.plan, run.elapsed); if (b) enterSeg(b.idx); paintRun(); run.prof.set(run.elapsed); }
    else tick();
  };
  $('btnEnd').onclick = () => {
    if (run.state === 'ready') { show('setup'); run.state = 'idle'; return; }
    if (!confirm('End the workout now?')) return;
    finish();
  };
  $('btnBack').onclick = () => { clearInterval(run.timer); run.state = 'idle'; show('setup'); };

  // Follow the console: if you stop or start the belt there, the timer follows.
  Treadmill.onStatus = op => {
    if ((op === 0x02 || op === 0x03) && run.state === 'running') { pause(false); $('runMsg').textContent = 'Belt stopped at the console. Tap Resume, or press Start on the console.'; }
    if (op === 0x04 && run.state === 'paused') { $('runMsg').textContent = ''; beginTicking(); }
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
    run.elapsed += (now - run.last) / 1000; run.last = now;
    const a = Plan.at(run.plan, run.elapsed);
    if (!a) { finish(); return; }
    if (a.idx !== run.idx) {
      const prev = currentSeg(), seg = run.plan.segs[a.idx];
      enterSeg(a.idx);
      if (run.idx > 0) beep(prev && prev.spd !== seg.spd ? 1320 : 1100, 350);
    }
    // Warning beeps in the last 5 seconds before a change.
    const left = a.end - run.elapsed, sec = Math.ceil(left);
    if (left <= 5 && a.idx < run.plan.segs.length - 1 && sec !== run.lastBeepSec) { run.lastBeepSec = sec; beep(880, 90, 0.18); }
    // One sample per second for the summary.
    if (run.elapsed - run.sampleClock >= 1) {
      run.sampleClock = run.elapsed;
      run.samples.push({ spd: Treadmill.live.spd, inc: Treadmill.live.inc ?? currentSeg().inc });
    }
    paintRun();
    run.prof.set(run.elapsed);
  }

  function paintRun() {
    const plan = run.plan, a = Plan.at(plan, run.elapsed) || { idx: plan.segs.length - 1, start: 0, end: run.elapsed };
    const seg = plan.segs[a.idx], next = plan.segs[a.idx + 1], T = Plan.totalSec(plan);
    $('rSeg').textContent = `${seg.label} · ${a.idx + 1} of ${plan.segs.length}`;
    const liveInc = Treadmill.live.inc;
    $('rInc').textContent = liveInc != null && Treadmill.connected ? liveInc : seg.inc;
    $('rIncTarget').textContent = `Target ${seg.inc}`;
    const liveSpd = Treadmill.live.spd;
    $('rSpd').textContent = liveSpd != null && Treadmill.connected ? liveSpd.toFixed(1) : seg.spd.toFixed(1);
    const card = $('spdCard');
    card.classList.remove('good', 'off');
    if (liveSpd != null && Treadmill.connected && run.state === 'running') {
      const on = Math.abs(liveSpd - seg.spd) <= 0.05;
      card.classList.add(on ? 'good' : 'off');
      $('rSpdTarget').textContent = on ? `On target ${seg.spd.toFixed(1)}` : `Set ${seg.spd.toFixed(1)}`;
    } else $('rSpdTarget').textContent = `Target ${seg.spd.toFixed(1)}`;
    const left = a.end - run.elapsed;
    $('rSegLeft').textContent = fmt(left);
    $('rTotals').textContent = `${fmt(run.elapsed)} done · ${fmt(T - run.elapsed)} left`;
    const bar = $('nextBar');
    if (next) {
      const parts = [];
      if (next.inc !== seg.inc) parts.push(`incline ${next.inc}`);
      if (next.spd !== seg.spd) parts.push(`set ${next.spd.toFixed(1)} mph`);
      $('nextText').textContent = 'Next: ' + (parts.length ? parts.join(' · ') : 'no change');
      $('nextIn').textContent = 'in ' + fmt(left);
      bar.classList.toggle('soon', left <= 10);
    } else {
      $('nextText').textContent = 'Last segment';
      $('nextIn').textContent = fmt(left) + ' to go';
      bar.classList.remove('soon');
    }
  }
  Treadmill.onLive = () => { if (run.plan && run.state !== 'idle' && !$('run').classList.contains('hidden')) paintRun(); };

  // ---------- Finish and summary ----------
  let summaryText = '';
  function finish() {
    clearInterval(run.timer);
    const wasActive = run.state === 'running' || run.state === 'paused';
    run.state = 'done'; run.finishedAt = new Date();
    if (wasActive && $('autoStop').checked && Treadmill.connected) Treadmill.stop();
    beep(660, 200); setTimeout(() => beep(990, 400), 220);
    renderSummary();
    show('done');
  }

  function renderSummary() {
    const plan = run.plan, dur = Math.round(run.elapsed);
    const spdS = run.samples.map(s => s.spd).filter(v => v != null && v > 0);
    const incS = run.samples.map(s => s.inc).filter(v => v != null);
    const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
    const avgSpd = avg(spdS), avgInc = avg(incS);
    const distM = Treadmill.live.dist != null && run.distStart != null ? Treadmill.live.dist - run.distStart : null;
    const cal = Math.round(dur / 60 * 7 * 1.065);  // Cardio: 7 cal/min plus about 6.5% afterburn
    const tm = d => d ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '–';
    $('sumHead').textContent = `${plan.name} · ${fmt(dur)}`;
    const rows = [
      ['Start', tm(run.startedAt)], ['Finish', tm(run.finishedAt)],
      ['Distance', distM != null ? (distM / 1609.344).toFixed(2) + ' mi' : '–'],
      ['Avg speed', avgSpd != null ? avgSpd.toFixed(1) + ' mph' : '–'],
      ['Avg incline', avgInc != null ? avgInc.toFixed(1) : '–'],
      ['Est. exercise cal', cal + ' (Cardio)'],
    ];
    $('sumGrid').innerHTML = '';
    rows.forEach(([k, v]) => {
      const d = document.createElement('div'); d.className = 'stat';
      d.innerHTML = `<div class="label"></div><div style="font-size:20px;font-weight:700"></div>`;
      d.children[0].textContent = k; d.children[1].textContent = v;
      $('sumGrid').appendChild(d);
    });
    const date = (run.startedAt || new Date()).toLocaleDateString('en-CA');
    summaryText = () => [
      `Treadmill workout ${date}`,
      `Workout: ${plan.name} (${plan.mode})`,
      `Start ${tm(run.startedAt)}, finish ${tm(run.finishedAt)}, duration ${fmt(dur)}`,
      `Distance ${rows[2][1]}, avg speed ${rows[3][1]}, avg incline ${rows[4][1]}`,
      `Planned: ${plan.segs.map(s => `${s.inc}@${s.spd.toFixed(1)}×${fmt(s.dur)}`).join(', ')}`,
      `Satisfaction ${$('sat').value}/10`,
      $('sumNotes').value.trim() ? `Notes: ${$('sumNotes').value.trim()}` : '',
    ].filter(Boolean).join('\n');
    const hist = store.get('history', []);
    hist.unshift({ date, name: plan.name, dur, distM, avgSpd, avgInc, start: run.startedAt, finish: run.finishedAt });
    store.set('history', hist.slice(0, 50));
  }
  $('sat').oninput = e => { $('satOut').textContent = e.target.value; };
  $('btnCopySum').onclick = () => copyText(summaryText(), $('copyMsg'), 'Summary copied. Paste it to Claude to log it.');
  $('btnNew').onclick = () => { run.state = 'idle'; show('setup'); };

  // ---------- Start ----------
  window.addEventListener('resize', () => { if (mode === 'custom') renderEditor(); });
  setMode(mode);
  log(navigator.bluetooth ? 'Ready. Tap Connect, pick a workout, then Load workout.' : 'Bluetooth not available here. Use Chrome on Android.', navigator.bluetooth ? null : 'err');
})();
