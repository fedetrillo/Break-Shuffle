// Break Shuffle's pure logic, with no LUNA in it, so it can be tested on its own.
// A pattern ("map") says, for each step i, which slice of the original plays there:
// map[i] = j. In order is map[i] = i.
(function (root) {
  const range = (n) => Array.from({ length: n }, (_, i) => i);

  const patterns = {
    straight: (n) => range(n),
    reverse: (n) => range(n).reverse(),
    // Every fourth step repeats the one before it.
    stutter: (map) => map.map((v, i) => (i % 4 === 3 && i > 0 ? map[i - 1] : v)),
    // Half the steps stay, the rest pick any slice; the first step always stays, so the
    // result still starts on the downbeat.
    random: (n, rnd = Math.random) => range(n).map((i) => (i === 0 || rnd() < 0.45 ? i : Math.floor(rnd() * n))),
    left: (map) => map.slice(1).concat(map[0]),
    right: (map) => [map[map.length - 1]].concat(map.slice(0, -1)),
  };

  // A pattern of another length becomes one of n: each step keeps the slice under its start.
  function resize(map, n) {
    if (!Array.isArray(map) || !map.length) return range(n);
    const m = map.length;
    return range(n).map((i) => {
      const pos = (i * m) / n, k = Math.floor(pos);
      const at = (map[k] + (pos - k)) / m;                        // where in the original it plays
      return Math.max(0, Math.min(n - 1, Math.floor(at * n + 1e-9)));
    });
  }
  function valid(map, n) { return Array.isArray(map) && map.length === n && map.every((v) => Number.isInteger(v) && v >= 0 && v < n); }

  // Slice edges, in ticks, n + 1 of them, from r0 to r1. With an envelope (env: peaks at evenly
  // spaced ticks from r0 to r1), each inner edge moves to the strongest attack within a third of
  // a step of its grid point, a little before it, so the hit is not clipped.
  function edges(r0, r1, n, env) {
    const step = (r1 - r0) / n;
    const out = range(n + 1).map((i) => Math.round(r0 + i * step));
    if (!env || env.length < 8) return out;
    const P = env.length, perTick = (P - 1) / (r1 - r0);
    let peak = 0; for (const v of env) if (v > peak) peak = v;
    if (!(peak > 0)) return out;
    const look = Math.max(2, Math.round(P / n / 24));          // how far back an attack rises from
    const onset = (k) => { let before = 0; for (let q = Math.max(0, k - look); q < k; q++) before = Math.max(before, env[q]); return env[k] - before; };
    for (let i = 1; i < n; i++) {
      const g = (out[i] - r0) * perTick;
      const w = (step * perTick) / 3;
      let best = -1, bk = -1;
      for (let k = Math.max(1, Math.ceil(g - w)); k <= Math.min(P - 1, Math.floor(g + w)); k++) {
        const o = onset(k);
        if (o > best) { best = o; bk = k; }
      }
      if (bk >= 0 && best > peak * 0.12) out[i] = Math.round(r0 + Math.max(0, bk - 1) / perTick);
    }
    // Keep them in order and apart: at least a quarter of a step each.
    const min = step / 4;
    for (let i = 1; i < n; i++) out[i] = Math.max(out[i], out[i - 1] + min);
    for (let i = n - 1; i >= 1; i--) out[i] = Math.min(out[i], out[i + 1] - min);
    return out.map((v) => Math.round(v));
  }

  // What to do, step by step: for each step that plays another slice or is pitched, the slice
  // to copy, where it goes, how long it may be (it never runs into the next step) and its pitch.
  function plan(map, e, pitch) {
    const moves = [];
    map.forEach((j, i) => {
      const st = (pitch && pitch[i]) || 0;
      if (j === i && !st) return;
      const at = e[i], room = e[i + 1] - e[i], len = e[j + 1] - e[j];
      moves.push({ step: i, slice: j, at, stop: at + Math.min(room, len), short: len < room, pitch: st });
    });
    return moves;
  }
  // Pitch per step, in semitones. A pattern of another length keeps the pitch under each step.
  function resizePitch(p, n) {
    if (!Array.isArray(p) || !p.length) return range(n).map(() => 0);
    return range(n).map((i) => p[Math.floor((i * p.length) / n)] || 0);
  }
  function validPitch(p, n) { return Array.isArray(p) && p.length === n && p.every((v) => Number.isInteger(v) && v >= -24 && v <= 24); }
  // Random pitch: about half the steps move, by up to `span` semitones either way.
  function randomPitch(n, span, rnd = Math.random) { return range(n).map(() => (rnd() < 0.5 ? 0 : Math.round((rnd() * 2 - 1) * span))); }
  function randomStep(n, rnd = Math.random) { return Math.floor(rnd() * n); }

  // The step length as a note value when it is one (1/4, 1/8, 1/16, 1/32, 1/64), else null.
  function noteValue(stepTicks, whole) {
    for (const d of [1, 2, 4, 8, 16, 32, 64]) if (Math.abs(stepTicks - whole / d) < whole / d / 200) return `1/${d}`;
    for (const d of [2, 4, 8, 16, 32]) if (Math.abs(stepTicks - (whole / d) * 1.5) < whole / d / 200) return `1/${d}.`;
    return null;
  }

  root.ShuffleCore = { patterns, resize, valid, edges, plan, noteValue, range, resizePitch, validPitch, randomPitch, randomStep };
})(typeof window !== 'undefined' ? window : globalThis);
