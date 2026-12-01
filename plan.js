// Workout plan builders. Pure functions: no DOM, no Bluetooth.
// A plan is { name, mode, segs: [{ dur (seconds), inc, spd (mph), label }] }.

const Plan = (() => {
  const round1 = v => Math.round(v * 10) / 10;

  function parseSteps(text) {
    return String(text).split(/[,\s]+/).map(Number).filter(n => Number.isFinite(n));
  }

  // Alternate easy and hard until total time is used. Starts easy; the last segment is trimmed to fit.
  function intervals(o) {
    const total = Math.round(o.total * 60);
    const easy = Math.round(o.len * 60);
    const hard = Math.round(o.len * o.ratio * 60);
    const segs = [];
    let t = 0, isHard = false;
    if (easy <= 0 || hard <= 0 || total <= 0) return { name: 'Intervals', mode: 'intervals', segs };
    while (t < total) {
      const d = Math.min(isHard ? hard : easy, total - t);
      if (d < 1) break;
      segs.push(isHard
        ? { dur: d, inc: o.hardInc, spd: o.hardSpd, label: 'Hard' }
        : { dur: d, inc: o.easyInc, spd: o.easySpd, label: 'Easy' });
      t += d;
      isHard = !isHard;
    }
    return { name: `Intervals ${o.total} min`, mode: 'intervals', segs };
  }

  // Each cycle: ramp up, hard block, ramp down. Repeats for the number of cycles.
  function push(o) {
    const step = Math.round(o.stepLen * 60);
    const up = parseSteps(o.up), down = parseSteps(o.down);
    const segs = [];
    for (let c = 1; c <= o.cycles; c++) {
      up.forEach(v => segs.push({ dur: step, inc: v, spd: o.easySpd, label: `Ramp up · cycle ${c}` }));
      segs.push({ dur: Math.round(o.hardLen * 60), inc: o.hardInc, spd: o.hardSpd, label: `Hard push · cycle ${c}` });
      down.forEach(v => segs.push({ dur: step, inc: v, spd: o.easySpd, label: `Ramp down · cycle ${c}` }));
    }
    return { name: `Push ${o.cycles}×${o.hardLen} min`, mode: 'push', segs };
  }

  // Custom: one segment per column.
  function custom(o) {
    const dur = Math.round(o.len * 60);
    const segs = o.cols.map((c, i) => ({ dur, inc: c.inc, spd: c.spd, label: `Interval ${i + 1}` }));
    // Total-time mode: put any leftover seconds into the last interval.
    if (o.extra && segs.length) segs[segs.length - 1].dur += Math.round(o.extra);
    return { name: o.name || 'Custom', mode: 'custom', segs };
  }

  function totalSec(plan) { return plan.segs.reduce((s, g) => s + g.dur, 0); }

  // Which segment is active at time t (seconds)? Returns { idx, start, end } or null when finished.
  function at(plan, t) {
    let start = 0;
    for (let i = 0; i < plan.segs.length; i++) {
      const end = start + plan.segs[i].dur;
      if (t < end) return { idx: i, start, end };
      start = end;
    }
    return null;
  }

  function stats(plan) {
    const T = totalSec(plan) || 1;
    const avgInc = plan.segs.reduce((s, g) => s + g.inc * g.dur, 0) / T;
    const avgSpd = plan.segs.reduce((s, g) => s + g.spd * g.dur, 0) / T;
    return { total: totalSec(plan), avgInc: round1(avgInc), avgSpd: round1(avgSpd), segments: plan.segs.length };
  }

  function fmt(sec) {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
  }

  return { intervals, push, custom, totalSec, at, stats, fmt, parseSteps };
})();

if (typeof module !== 'undefined') module.exports = Plan;
