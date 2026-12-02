/* =========================================================
   Gapless looping music
   A plain <audio loop> leaves a short pause every time the song restarts (the browser has to
   seek back to the start, and MP3 files carry a little silent padding at both ends).
   Here the song is decoded once and looped by the Web Audio API, sample-accurately, with the
   silent padding trimmed off – so the loop never stops.
   Falls back to <audio loop> on very old browsers.
   ========================================================= */
function createLoopMusic(src, volume = 0.6, startAt = 0) {
  const listeners = [];
  const emit = () => listeners.forEach((f) => f());
  const AC = window.AudioContext || window.webkitAudioContext;

  if (!AC) {
    const audio = new Audio(src);
    audio.loop = true;
    audio.preload = "auto";
    audio.volume = volume;
    const skipIntro = () => { if (audio.currentTime < startAt) audio.currentTime = startAt; };
    audio.addEventListener("loadedmetadata", skipIntro);
    audio.addEventListener("seeked", skipIntro);
    const api = {
      onchange: (f) => { audio.addEventListener("play", f); audio.addEventListener("pause", f); },
      onerror: (f) => audio.addEventListener("error", f),
      get paused() { return audio.paused; },
      play: () => audio.play().then(() => true),
      pause: () => audio.pause(),
      get currentTime() { return audio.currentTime; },
      setSrc(url, at = 0) {
        audio.src = url;
        if (at) audio.addEventListener("loadedmetadata", () => { audio.currentTime = at; }, { once: true });
      },
    };
    return api;
  }

  // iPhone: play even when the ring/silent switch is on (like <audio> does)
  try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch (e) {}

  const ctx = new AC();
  const gain = ctx.createGain();
  gain.gain.value = volume;
  gain.connect(ctx.destination);
  ctx.addEventListener ? ctx.addEventListener("statechange", emit) : (ctx.onstatechange = emit);

  const errorHandlers = [];
  const cache = {};
  let current = src;
  let node = null;      // the looping source while playing
  let song = null;      // { buffer, start, end } of the song that is playing
  let offset = 0;       // where in the loop to resume (seconds from loop start)
  let startedAt = 0;    // ctx time that matches the loop start
  let wanted = false;

  // drop the silent padding at both ends so the loop joins cleanly
  function trim(buffer) {
    const limit = 0.0015;
    const n = buffer.length;
    let first = n, last = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      let i = 0;
      while (i < n && Math.abs(d[i]) < limit) i++;
      let j = n - 1;
      while (j > i && Math.abs(d[j]) < limit) j--;
      first = Math.min(first, i);
      last = Math.max(last, j);
    }
    if (last <= first) { first = 0; last = n - 1; }
    first = Math.max(first, Math.min(Math.round(startAt * buffer.sampleRate), last - 1));
    return { buffer, start: first / buffer.sampleRate, end: (last + 1) / buffer.sampleRate };
  }

  function load(url) {
    if (!cache[url]) {
      cache[url] = fetch(url)
        .then((r) => { if (!r.ok) throw new Error("music " + r.status); return r.arrayBuffer(); })
        .then((data) => new Promise((ok, fail) => ctx.decodeAudioData(data, ok, fail))) // callback form for older Safari
        .then(trim);
      cache[url].catch(() => { delete cache[url]; if (url === current) errorHandlers.forEach((f) => f()); });
    }
    return cache[url];
  }

  function position() {
    if (!node || !song) return offset;
    const len = song.end - song.start;
    return (((ctx.currentTime - startedAt) % len) + len) % len;
  }

  function startNode(s) {
    song = s;
    const len = s.end - s.start;
    offset = offset % len;
    node = ctx.createBufferSource();
    node.buffer = s.buffer;
    node.loop = true;
    node.loopStart = s.start;
    node.loopEnd = s.end;
    node.connect(gain);
    node.start(0, s.start + offset);
    startedAt = ctx.currentTime - offset;
    emit();
  }

  function stopNode() {
    if (!node) return;
    offset = position();
    try { node.stop(); } catch (e) {}
    node.disconnect();
    node = null;
    emit();
  }

  load(src); // decode early so the song is ready by the first tap

  return {
    onchange: (f) => listeners.push(f),
    onerror: (f) => errorHandlers.push(f),
    get paused() { return !node || ctx.state !== "running"; },
    get currentTime() { return position(); },
    // Call from a tap: phones only allow sound after the guest touches the page.
    play() {
      wanted = true;
      const resumed = ctx.state === "running" ? Promise.resolve() : ctx.resume();
      // iPhone needs a sound started inside the tap itself to unlock audio
      const blip = ctx.createBufferSource();
      blip.buffer = ctx.createBuffer(1, 1, 22050);
      blip.connect(ctx.destination);
      blip.start(0);
      const url = current;
      return Promise.all([load(url), resumed]).then(([s]) => {
        if (wanted && !node && url === current) startNode(s);
        if (ctx.state !== "running") throw new Error("audio locked");
        return true;
      });
    },
    pause() {
      wanted = false;
      stopNode();
    },
    setSrc(url, at = 0) {
      if (url === current) return;
      const was = wanted;
      stopNode();
      current = url;
      offset = at;
      if (was) this.play().catch(() => {});
    },
  };
}
