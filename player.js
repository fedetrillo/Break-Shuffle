// Break Shuffle's sound: plays the pattern in a loop in the page (Listen), and renders a single
// step (pitched or reversed) to a WAV that LUNA takes as a new file. Both use the same step
// buffers, so what you hear is what you get.
//
// A step: `dur` seconds of the timeline, made from the audio of its slice starting `off`
// seconds into the decoded audio. `w` is how much source audio one second of the timeline
// holds there (1 when the clip is not warped). Reversed, that same audio plays backwards.
// Pitch changes the tone and keeps the length: the audio is time-stretched by WSOLA and then
// resampled, so a hit stays exactly as long as its step.
(function (root) {
  // ---- DSP -------------------------------------------------------------------------------------
  // Cubic (Catmull-Rom) resampling of x to exactly `n` samples.
  function resample(x, n) {
    const out = new Float32Array(n), m = x.length;
    if (!m) return out;
    const step = n > 1 ? (m - 1) / (n - 1) : 0;
    for (let i = 0; i < n; i++) {
      const p = i * step, k = Math.floor(p), f = p - k;
      const a = x[Math.max(0, k - 1)], b = x[k], c = x[Math.min(m - 1, k + 1)], d = x[Math.min(m - 1, k + 2)];
      out[i] = b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
    }
    return out;
  }
  // WSOLA time stretch of every channel to `n` samples. Frames are aligned on a mono mix so the
  // channels stay together.
  function stretch(chans, n, sr) {
    const m = chans[0].length;
    if (!m || n === m) return chans.map((x) => Float32Array.from(x.subarray(0, n)));
    const N = Math.max(256, Math.round(sr * 0.024) & ~1), Hs = N >> 1, tol = Math.round(sr * 0.006);
    const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    const mono = new Float32Array(m); for (const x of chans) for (let i = 0; i < m; i++) mono[i] += x[i] / chans.length;
    const at = (x, i) => (i >= 0 && i < x.length ? x[i] : 0);
    const out = chans.map(() => new Float32Array(n + N)), norm = new Float32Array(n + N);
    const alpha = n / m, Ha = Hs / alpha;
    let prev = 0;
    for (let k = 0, o = 0; o < n; k++, o += Hs) {
      const nominal = Math.round(k * Ha);
      let best = nominal;
      if (k > 0) {
        const want = prev + Hs;          // the natural continuation of the last frame
        let bestScore = -Infinity;
        for (let d = -tol; d <= tol; d += 2) {
          const cand = nominal + d; let sc = 0;
          for (let i = 0; i < N; i += 4) sc += at(mono, cand + i) * at(mono, want + i);
          if (sc > bestScore) { bestScore = sc; best = cand; }
        }
      }
      prev = best;
      for (let c = 0; c < chans.length; c++) { const x = chans[c], y = out[c]; for (let i = 0; i < N; i++) y[o + i] += at(x, best + i) * win[i]; }
      for (let i = 0; i < N; i++) norm[o + i] += win[i];
    }
    return out.map((y) => { const r = new Float32Array(n); for (let i = 0; i < n; i++) r[i] = norm[i] > 1e-3 ? y[i] / norm[i] : y[i]; return r; });
  }
  // Pitch shift by `semis`, keeping the length.
  function pitchShift(chans, semis, sr) {
    const n = chans[0].length, r = 2 ** (semis / 12);
    const longer = stretch(chans, Math.max(1, Math.round(n * r)), sr);
    return longer.map((x) => resample(x, n));
  }

  function create() {
    let ctx = null, buf = null, timer = null, playing = false, onStep = null, raf = 0;
    const queue = [], cache = new Map();
    const ensure = (sr) => { if (!ctx || (sr && ctx.sampleRate !== sr)) { try { ctx?.close(); } catch {} ctx = new (window.AudioContext || window.webkitAudioContext)(sr ? { sampleRate: sr } : undefined); } return ctx; };
    async function decode(bytes, sr) { return await ensure(sr).decodeAudioData(bytes.slice ? bytes.slice(0) : bytes); }
    function setBuffer(b) { buf = b; cache.clear(); }

    // The audio of one step, exactly `dur` seconds long.
    function stepBuffer(st) {
      const sr = buf.sampleRate, L = Math.max(1, Math.round(st.dur * sr));
      const w = st.w > 0.2 && st.w < 5 ? st.w : 1;
      const i0 = Math.round(st.off * sr), need = Math.max(1, Math.round(L * w));
      const key = `${i0}|${need}|${L}|${st.semis || 0}|${st.rev ? 1 : 0}`;
      if (cache.has(key)) return cache.get(key);
      let chans = [];
      for (let c = 0; c < buf.numberOfChannels; c++) {
        const src = buf.getChannelData(c), x = new Float32Array(need);
        for (let i = 0; i < need; i++) { const k = i0 + i; x[i] = k >= 0 && k < src.length ? src[k] : 0; }
        if (st.rev) x.reverse();
        chans.push(x);
      }
      if (st.semis) chans = pitchShift(chans, st.semis, sr);
      if (chans[0].length !== L) chans = chans.map((x) => resample(x, L));
      const out = new AudioBuffer({ numberOfChannels: chans.length, length: L, sampleRate: sr });
      chans.forEach((x, c) => out.copyToChannel(x, c));
      if (cache.size > 512) cache.clear();
      cache.set(key, out);
      return out;
    }
    function voice(c, b, st, when, fade) {
      const src = c.createBufferSource(); src.buffer = b;
      const g = c.createGain(), lvl = st.gain ?? 1, f = Math.max(0.0005, Math.min(fade, st.dur / 4));
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(lvl, when + f);
      g.gain.setValueAtTime(lvl, Math.max(when + f, when + st.dur - f)); g.gain.linearRampToValueAtTime(0, when + st.dur);
      src.connect(g); g.connect(c.destination);
      src.start(when); src.stop(when + st.dur + 0.01);
    }
    // getPlan(): { steps: [...], fade } read again at every step, so edits are heard at once.
    function play(getPlan, stepCb) {
      if (!buf) return false;
      stop();
      const c = ensure(buf.sampleRate);
      c.resume?.();
      playing = true; onStep = stepCb;
      let i = 0, at = c.currentTime + 0.1;
      const tick = () => {
        if (!playing) return;
        while (at < c.currentTime + 0.3) {
          const plan = getPlan();
          if (!plan?.steps?.length) { stop(); return; }
          if (i >= plan.steps.length) i = 0;
          const st = plan.steps[i];
          try { voice(c, stepBuffer(st), st, at, plan.fade); } catch { /* a bad step is skipped */ }
          queue.push([at, i]);
          at += st.dur; i++;
        }
      };
      tick();
      timer = setInterval(tick, 40);
      const frame = () => {
        if (!playing) return;
        while (queue.length > 1 && queue[1][0] <= c.currentTime) queue.shift();
        if (queue.length && queue[0][0] <= c.currentTime) onStep?.(queue[0][1]);
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
      return true;
    }
    function stop() {
      playing = false; clearInterval(timer); timer = null; cancelAnimationFrame(raf); queue.length = 0;
      try { ctx?.close(); } catch {} ctx = null;
      onStep?.(-1); onStep = null;
    }
    // Warm the cache for the steps that need work (pitch), so the loop never stalls on them.
    function prepare(steps) { if (!buf) return; for (const st of steps) if (st.semis) { try { stepBuffer(st); } catch {} } }
    return { decode, setBuffer, play, stop, prepare, renderStep: (st) => stepBuffer(st), get playing() { return playing; }, get buffer() { return buf; } };
  }

  // 24-bit PCM WAV.
  function wav(b) {
    const ch = b.numberOfChannels, n = b.length, sr = b.sampleRate, bps = 3;
    const data = n * ch * bps, out = new Uint8Array(44 + data), v = new DataView(out.buffer);
    const s = (o, str) => { for (let i = 0; i < str.length; i++) out[o + i] = str.charCodeAt(i); };
    s(0, 'RIFF'); v.setUint32(4, 36 + data, true); s(8, 'WAVE'); s(12, 'fmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, ch, true); v.setUint32(24, sr, true); v.setUint32(28, sr * ch * bps, true);
    v.setUint16(32, ch * bps, true); v.setUint16(34, 24, true); s(36, 'data'); v.setUint32(40, data, true);
    const chans = Array.from({ length: ch }, (_, c) => b.getChannelData(c));
    let o = 44;
    for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
      let x = Math.max(-1, Math.min(1, chans[c][i])); x = Math.round(x < 0 ? x * 8388608 : x * 8388607);
      out[o++] = x & 255; out[o++] = (x >> 8) & 255; out[o++] = (x >> 16) & 255;
    }
    return out;
  }

  root.BSAudio = { create, wav, _dsp: { resample, stretch, pitchShift } };
})(window);
