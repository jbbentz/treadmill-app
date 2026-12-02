// Saves finished treadmill sessions to Supabase through the app_log_cardio function.
// Sessions live in local storage first (tm_history). Each one has a sync state:
//   draft   finished, waiting for the person to rate it and tap Save (or leave the summary)
//   pending committed, waiting to reach the database (offline, server trouble, or not set up yet)
//   saved   database confirmed; workout_id, type and exercise_cal come back from the database
//   error   database refused it (bad access code or invalid data); needs a person to look
// The publishable key and the access code are entered on the phone and kept in local storage only.
// Nothing secret is in this file. The access code is never logged or sent anywhere except the one call.

const Cloud = (() => {
  const ENDPOINT = 'https://vashviczzlnlvasufvjf.supabase.co/rest/v1/rpc/app_log_cardio';
  const HIST = 'tm_history', CFG = 'tm_cloud', MAX = 50;
  const api = { onChange: () => {}, onLog: () => {} };
  let flushing = null;

  const read = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { api.onLog('Could not write to local storage', 'err'); } };

  api.config = () => read(CFG, {});
  api.setConfig = patch => {
    const c = { ...api.config() };
    if (patch.key && patch.key.trim()) c.key = patch.key.trim();
    if (patch.token && patch.token.trim()) c.token = patch.token.trim();
    write(CFG, c); api.onChange();
  };
  api.clearConfig = () => { write(CFG, {}); api.onChange(); };
  api.configured = () => { const c = api.config(); return !!(c.key && c.token); };

  api.history = () => read(HIST, []);
  const saveHistory = h => {
    // Keep at most MAX. Never drop a session that has not reached the database.
    while (h.length > MAX) {
      let i = -1;
      for (let j = h.length - 1; j >= 0; j--) { const s = h[j].sync && h[j].sync.status; if (!s || s === 'saved') { i = j; break; } }
      if (i < 0) break;
      h.splice(i, 1);
    }
    write(HIST, h);
  };
  api.find = id => api.history().find(e => e.id === id);
  api.update = (id, fn) => { const h = api.history(), e = h.find(x => x.id === id); if (e) { fn(e); saveHistory(h); api.onChange(); } return e; };
  api.add = entry => { const h = api.history(); h.unshift(entry); saveHistory(h); api.onChange(); };
  api.unsynced = () => api.history().filter(e => e.sync && (e.sync.status === 'pending' || e.sync.status === 'error')).length;
  api.drafts = () => api.history().filter(e => e.sync && e.sync.status === 'draft');

  // Turn every draft into a pending session (the person closed the page without saving).
  api.commitDrafts = () => {
    const h = api.history(); let n = 0;
    h.forEach(e => { if (e.sync && e.sync.status === 'draft') { e.sync.status = 'pending'; n++; } });
    if (n) { saveHistory(h); api.onChange(); }
    return n;
  };

  // Old-style keys are JWTs (start with eyJ) and go in both headers. New sb_publishable_ keys are not JWTs:
  // they go in the apikey header only, and sending them as a Bearer token makes Supabase reject the call.
  function authHeaders(key) {
    const h = { apikey: key, 'Content-Type': 'application/json' };
    if (/^eyJ/.test(key)) h.Authorization = 'Bearer ' + key;
    return h;
  }

  async function post(payload) {
    const c = api.config();
    if (!c.key || !c.token) throw { kind: 'config', message: 'Cloud save is not set up on this phone' };
    let res;
    try {
      res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: authHeaders(c.key),
        body: JSON.stringify({ p_token: c.token, p: payload }),
      });
    } catch (e) { throw { kind: 'network', message: 'No connection' }; }
    let body = null;
    try { body = await res.json(); } catch (e) { /* empty body */ }
    if (res.ok) return Array.isArray(body) ? body[0] : body;
    const code = body && body.code, msg = (body && (body.message || body.hint)) || ('HTTP ' + res.status);
    if (code === '28000') throw { kind: 'auth', message: 'The access code was rejected. Enter it again under Cloud save.' };
    if (res.status >= 500 || res.status === 429) throw { kind: 'server', message: msg };
    throw { kind: 'rejected', message: msg };
  }

  // Try to save every pending session. Safe to call any time; the database ignores repeats of the same client_session_id.
  // includeErrors: also retry sessions the database refused (after the person fixed the code).
  api.flush = (includeErrors) => {
    if (flushing) return flushing;
    flushing = (async () => {
      const results = [];
      for (const e of api.history()) {
        const st = e.sync && e.sync.status;
        if (st !== 'pending' && !(includeErrors && st === 'error')) continue;
        try {
          const r = await post(e.payload);
          api.update(e.id, x => { x.sync = { status: 'saved', workout_id: r.workout_id, type: r.type, exercise_cal: r.exercise_cal, duplicate: !!r.duplicate, at: new Date().toISOString() }; });
          api.onLog(`Saved to Supabase: workout ${r.workout_id}, ${r.type}, ${r.exercise_cal} cal${r.duplicate ? ' (already saved)' : ''}`, 'ok');
          results.push({ id: e.id, ok: true });
        } catch (err) {
          const hard = err.kind === 'auth' || err.kind === 'rejected';
          api.update(e.id, x => { x.sync = { status: hard ? 'error' : 'pending', error: err.message, kind: err.kind }; });
          api.onLog(`Save failed (${err.kind}): ${err.message}`, hard ? 'err' : 'note');
          results.push({ id: e.id, ok: false, kind: err.kind, message: err.message });
          if (err.kind === 'network' || err.kind === 'config' || err.kind === 'auth') break;  // the rest would fail the same way
        }
      }
      return results;
    })().finally(() => { flushing = null; });
    return flushing;
  };

  // Check the key and access code without saving anything: send an empty payload. The database checks the
  // access code first, so a valid code gets a "required" complaint back and nothing is written.
  api.test = async () => {
    try { await post({}); return { ok: false, text: 'Unexpected reply from the database. Nothing was saved, but check with Claude.' }; }
    catch (e) {
      if (e.kind === 'config') return { ok: false, text: 'Enter the publishable key and access code first.' };
      if (e.kind === 'network') return { ok: false, text: 'No connection. Try again with signal.' };
      if (e.kind === 'auth') return { ok: false, text: 'The database rejected the access code.' };
      if (/required/i.test(e.message)) return { ok: true, text: 'Connected. The key and access code are accepted.' };
      if (/api key|jwt|apikey/i.test(e.message)) return { ok: false, text: 'The publishable key was rejected (' + e.message + ').' };
      return { ok: false, text: 'Reached the database, but it said: ' + e.message };
    }
  };

  api.exportJson = () => JSON.stringify({ exported_at: new Date().toISOString(), sessions: api.history() }, null, 1);

  return api;
})();

if (typeof module !== 'undefined') module.exports = Cloud;
