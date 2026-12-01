// Bluetooth FTMS treadmill link. Confirmed on the 2025 Sole TT8:
// incline, start and stop work; speed commands are ignored (speed stays manual).

const Treadmill = (() => {
  const FTMS = 0x1826, DATA = 0x2acd, CTRL = 0x2ad9, STATUS = 0x2ada, SPD_RANGE = 0x2ad4, INC_RANGE = 0x2ad5;
  const KMH_PER_MPH = 1.609344;
  const OPS = { 0x00: 'Request control', 0x03: 'Set incline', 0x07: 'Start', 0x08: 'Stop/pause' };
  const RESULTS = { 1: 'Success', 2: 'Not supported', 3: 'Invalid value', 4: 'Failed', 5: 'Control not permitted' };
  const STATUS_OPS = { 0x01: 'Reset', 0x02: 'Belt stopped/paused', 0x03: 'Stopped by safety key', 0x04: 'Belt started', 0x06: 'Incline changed', 0xff: 'Control lost' };
  const MAX_RETRIES = 2, RETRY_DELAY = 1500;

  const t = {
    connected: false,
    live: { spd: null, inc: null, dist: null },  // mph, incline, meters
    range: { incMin: -6, incMax: 15, incStep: 1, spdMin: 0.5, spdMax: 12 },
    onLive: () => {}, onStatus: () => {}, onConn: () => {}, onLog: () => {}, onStartRefused: () => {},
  };
  let device = null, ctrl = null, queue = Promise.resolve(), manual = false;
  const pending = {};  // opcode -> { bytes, tries }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const log = (m, cls) => t.onLog(m, cls);

  function write(bytes) {
    queue = queue.then(async () => {
      if (!ctrl) return;
      try { await ctrl.writeValueWithResponse(new Uint8Array(bytes)); }
      catch (e) { log('Write failed: ' + e.message, 'err'); }
      await sleep(120);
    });
    return queue;
  }

  function send(bytes, label) {
    const op = bytes[0];
    if (op !== 0x00) pending[op] = { bytes, tries: 0, label };
    log(`→ ${label}`);
    return write(bytes);
  }

  function onCtrl(e) {
    const dv = e.target.value;
    if (dv.getUint8(0) !== 0x80 || dv.byteLength < 3) return;
    const op = dv.getUint8(1), res = dv.getUint8(2), p = pending[op];
    if (op === 0x00) { log(`Control ${res === 1 ? 'granted' : 'refused: ' + (RESULTS[res] || res)}`, res === 1 ? 'ok' : 'err'); return; }
    if (res === 1) { delete pending[op]; log(`${OPS[op] || op} → OK`, 'ok'); return; }
    if (res === 5 && p && p.tries < MAX_RETRIES) {
      p.tries++;
      log(`${OPS[op] || op} refused, asking for control and retrying (${p.tries}/${MAX_RETRIES})`, 'note');
      setTimeout(async () => { if (pending[op] !== p) return; await write([0x00]); await sleep(300); await write(p.bytes); }, RETRY_DELAY);
      return;
    }
    delete pending[op];
    log(`${OPS[op] || op} → ${RESULTS[res] || 'result ' + res}`, 'err');
    if (op === 0x07) t.onStartRefused();
  }

  function onData(e) {
    const dv = e.target.value; let o = 0;
    const flags = dv.getUint16(o, true); o += 2;
    if (!(flags & 0x0001)) { t.live.spd = Math.round(dv.getUint16(o, true) / 100 / KMH_PER_MPH * 10) / 10; o += 2; }
    if (flags & 0x0002) o += 2;
    if (flags & 0x0004) { t.live.dist = dv.getUint8(o) | (dv.getUint8(o + 1) << 8) | (dv.getUint8(o + 2) << 16); o += 3; }
    if (flags & 0x0008) { t.live.inc = dv.getInt16(o, true) / 10; o += 4; }
    t.onLive(t.live);
  }

  function onStatus(e) {
    const op = e.target.value.getUint8(0);
    if (op === 0x06 || op === 0x05) return;  // incline/speed target echoes: too chatty for the log
    log(`Treadmill: ${STATUS_OPS[op] || 'status 0x' + op.toString(16)}`, 'note');
    t.onStatus(op);
  }

  async function readRanges(svc) {
    try {
      const dv = await (await svc.getCharacteristic(INC_RANGE)).readValue();
      t.range.incMin = dv.getInt16(0, true) / 10; t.range.incMax = dv.getInt16(2, true) / 10;
      const step = dv.getUint16(4, true) / 10; t.range.incStep = step > 0 ? step : 1;
    } catch (e) { log('Incline range not reported; using -6 to 15', 'note'); }
    try {
      const dv = await (await svc.getCharacteristic(SPD_RANGE)).readValue();
      t.range.spdMin = Math.round(dv.getUint16(0, true) / 100 / KMH_PER_MPH * 10) / 10;
      t.range.spdMax = Math.round(dv.getUint16(2, true) / 100 / KMH_PER_MPH * 10) / 10;
    } catch (e) { /* speed range is informational only */ }
    log(`Incline range ${t.range.incMin} to ${t.range.incMax}, speed ${t.range.spdMin}–${t.range.spdMax} mph`);
  }

  async function open() {
    log(`Connecting to ${device.name || 'treadmill'}…`);
    const svc = await (await device.gatt.connect()).getPrimaryService(FTMS);
    ctrl = await svc.getCharacteristic(CTRL);
    ctrl.addEventListener('characteristicvaluechanged', onCtrl);
    await ctrl.startNotifications();
    try { const c = await svc.getCharacteristic(DATA); c.addEventListener('characteristicvaluechanged', onData); await c.startNotifications(); } catch (e) { log('No live data feed', 'note'); }
    try { const c = await svc.getCharacteristic(STATUS); c.addEventListener('characteristicvaluechanged', onStatus); await c.startNotifications(); } catch (e) { /* optional */ }
    await readRanges(svc);
    t.connected = true; t.onConn(true);
    log('Connected', 'ok');
    await write([0x00]);
  }

  async function onDisconnect() {
    ctrl = null; t.connected = false; t.onConn(false);
    if (manual) { manual = false; log('Disconnected'); return; }
    log('Connection lost, reconnecting…', 'err');
    for (let i = 1; i <= 3; i++) {
      await sleep(2000 * i);
      try { await open(); t.onConn(true, true); return; } catch (e) { log(`Reconnect ${i} failed`, 'err'); }
    }
    log('Could not reconnect. Tap Connect.', 'err');
  }

  t.connect = async () => {
    if (!navigator.bluetooth) { log('Bluetooth needs Chrome on Android, on the https page.', 'err'); return; }
    try {
      device = await navigator.bluetooth.requestDevice({ filters: [{ services: [FTMS] }, { namePrefix: 'TT8' }], optionalServices: [FTMS] });
      device.addEventListener('gattserverdisconnected', onDisconnect);
      await open();
    } catch (e) { log('Connect failed: ' + e.message, 'err'); }
  };
  t.disconnect = () => { if (device && device.gatt.connected) { manual = true; device.gatt.disconnect(); } };

  t.clampIncline = v => {
    const s = t.range.incStep;
    return Math.max(t.range.incMin, Math.min(t.range.incMax, Math.round(v / s) * s));
  };
  t.setIncline = v => {
    v = t.clampIncline(v);
    const raw = Math.round(v * 10);
    return send([0x03, raw & 0xff, (raw >> 8) & 0xff], `Incline ${v}`);
  };
  t.start = () => send([0x07], 'Start belt');
  t.pause = () => send([0x08, 0x02], 'Pause belt');
  t.stop = () => send([0x08, 0x01], 'Stop belt');

  return t;
})();
