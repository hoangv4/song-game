(() => {
  const FULL_MS = 30000; // clicking ▶ afterwards plays the whole 30s preview
  const SOLO_YEARS = "all"; // years that show one card at a time while listening: "all", or e.g. new Set([2010, 2011])
  const SONGY = () => S.mode === "songs" || S.mode === "save"; // both use the 10 most streamed songs per year
  const ED = () => S.mode === "save" && S.kind === "ed"; // "Save one song" endings (separate picks, votes and Ultimate)
  const YRS = () => (ED() ? AOS.edYears || [] : SONGY() && AOS.songYears && AOS.songYears.length ? AOS.songYears : AOS.years); // years of the current game mode
  const N = () => (SAVE() && S.count === 12 ? 12 : 10); // songs per year: "Save one song" can be played with 10 or 12
  const NK = () => (N() === 12 ? "-12" : ""); // the 12-song game keeps its own picks, Ultimate and votes
  const KK = (k) => k + (ED() ? "-ed" : "") + NK(); // storage key of the current kind
  const YID = () => S.voter + (ED() ? "-ed" : ""); // year votes: one per player per year, shared by the 10- and 12-song games
  const VID = () => S.voter + (ED() ? "-ed" : "") + NK(); // endings (and the 12-song game) vote under their own player id, so matches and Ultimate stay separate
  const W = (one) => (ED() ? (one ? "ending" : "endings") : one ? "opening" : "openings");
  const L = (y) => (AOS.label ? AOS.label(y) : y); // song-mode years are stored as 10000 + year
  const isSolo = (y) => SOLO_YEARS === "all" || SOLO_YEARS.has(y);
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };

  const S = { year: null, songs: [], phase: "menu", token: 0, playing: -1, muted: store.get("aos-muted", false), vol: store.get("aos-vol", 0.45), scores: store.get("aos-rank-scores", {}), history: store.get("aos-history", {}), mode: "save" /* the other two modes are not finished yet */, plays: store.get("aos-plays", {}), kind: store.get("aos-kind", "op") === "ed" ? "ed" : "op", count: store.get("aos-count", 10) === 12 ? 12 : 10, picks: {}, voter: store.get("aos-voter", null), name: store.get("aos-name", ""),
    clipMs: store.get("aos-clip", 10000), countdown: store.get("aos-countdown", true), calm: store.get("aos-calm", false), paused: false, info: null };
  if (!S.voter) { S.voter = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)); store.set("aos-voter", S.voter); } // one vote per year per browser; voting again changes it
  const SAVE = () => S.mode === "save";
  // songs that were renamed after people saved them: keep their pick
  const RENAMED = { "11010-ichiban-no-takaramono-yui-final-ver-girls-dead-monster-feat-lisa": "11010-ichiban-no-takaramono-girls-dead-monster-karuta" };
  function loadPicks() { const p = store.get(KK("aos-picks"), {}); let ch = false;
    for (const v of Object.values(p)) { if (v && RENAMED[v.id]) { v.id = RENAMED[v.id]; ch = true; } if (v && v.ids) v.ids = v.ids.map((i) => RENAMED[i] || i); }
    if (ch) store.set(KK("aos-picks"), p);
    // the online vote was saved under the old name: send it again under the new one (a new vote replaces your old one for that year), once
    const NEW = new Set(Object.values(RENAMED)), done = store.get(KK("aos-revoted"), {}), voter = VID();
    for (const [y, v] of Object.entries(p)) if (v && NEW.has(v.id) && !done[y + "|" + v.id]) setTimeout(() => fetch("/api/vote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ year: +y, id: v.id, ids: v.ids || [], voter, name: S.name }) })
      .then((r) => { if (r.ok) { const d = store.get(KK("aos-revoted"), {}); d[y + "|" + v.id] = 1; store.set(KK("aos-revoted"), d); } }).catch(() => {}), 0);
    return p; }
  S.picks = loadPicks();
  // settings: clipMs = how long each opening plays on the first listen; countdown = 3-2-1 before it starts; calm = fewer animations
  const plainAudio = new Audio();
  plainAudio.preload = "auto";
  let audio = plainAudio;
  // Previews play through Web Audio: level gain (from the loudness measurement) -> compressor (tames spikes) -> limiter -> volume.
  let boost = null;
  function boostAudio(gain) {
    try {
      if (!boost) {
        const el = new Audio(); el.preload = "auto"; el.crossOrigin = "anonymous"; // needs CORS; iTunes and Deezer previews allow it
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const g = ctx.createGain(), comp = ctx.createDynamicsCompressor(), lim = ctx.createDynamicsCompressor(), out = ctx.createGain();
        comp.threshold.value = -20; comp.knee.value = 8; comp.ratio.value = 3; comp.attack.value = 0.008; comp.release.value = 0.25; // gentle: evens out loud choruses
        lim.threshold.value = -2; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.1; // catches sharp peaks
        const makeup = ctx.createGain(); makeup.gain.value = 1.35; // win back the level the compressor takes off
        ctx.createMediaElementSource(el).connect(g); g.connect(comp); comp.connect(makeup); makeup.connect(lim); lim.connect(out); out.connect(ctx.destination);
        boost = { el, ctx, g, out };
      }
      boost.g.gain.value = gain; if (boost.ctx.state === "suspended") boost.ctx.resume();
      return boost.el;
    } catch { return plainAudio; }
  }
  // Loudness levelling ("equalizer"). Each preview is downloaded once and its loudness measured the way streaming services do
  // (K-weighted, gated LUFS, ITU-R BS.1770); playback gain then brings every song to LUFS_TARGET. YouTube clips use the loudness
  // YouTube itself reports for the video (YT_DB, in dB relative to YouTube's -14 LUFS reference), applied through the player volume.
  // LUFS_TARGET = how loud every song is with the volume slider at 100%: a little under Spotify and YouTube (-14), so the game is
  // never louder than other apps; at the default slider (45%) that is about -23 LUFS.
  const LUFS_TARGET = -16;
  // The browser's compressor adds its own make-up gain on top of ours: measured on the real previews, the whole level + compressor
  // + limiter chain plays about 10 dB louder than the level fed into it. Measured songs are turned down by that much first,
  // so they come out at LUFS_TARGET like everything else (this was missing, and previews played about 10 dB too loud).
  const CHAIN_DB = 10, CHAIN_CUT = Math.pow(10, -CHAIN_DB / 20);
  const lufsCache = store.get("aos-lufs", {});
  const YT_DB = {"JGOisoq3OrE":7.53,"dl02DjVuT7Y":5.55,"61EVrkQhews":-5.77,"U6K0GLFY5EM":7.92,"v_q14nyUuGM":2.23,"RuvVhffqrlU":-0.68,"5RI_z9o1aMw":-0.69,"IG7yZ33ILbs":3.06,"pvJB6RuK4Nc":3.47,"zaVhC9ziJQ0":1.36,"bqpEAIVqT6M":6.98,"frsTkfJiLE0":4.01,"MonKYx6Aahc":8.28,"609S3Uj9Ja8":4.87,"z9JZB08qy44":-6.52,"Jsc6bPHe4tM":8.51,"GYWlEYyoq4c":4.88,"yR2bVIJ1Rbk":2.84,"d72xneKSB78":6.81,"q1aq9GEHR8Q":-5.87,"KlK-3a6aX5o":3.23,"E8lBgVwUkeo":-4.62,"TEZ607s_1b4":7.81,"pkwO51Nx6Gc":-5.31,"TApFCt9m0ug":-5.3,"Kg6q8TSGeKI":4.97,"IA-4pZs236A":-4.12,"lYUAoDjhDg8":6.39,"o7sZWSVH37g":-1.26,"qDE4pm6yiHM":7.83,"8QJ8KNdhkiA":2.89,"KIXRGDFiWyY":2.49,"jI1WY6v644w":5.11,"6SDH4ZObIMo":0.07,"zZdlz_iVc7E":3.06,"12-Am8NVTfg":-7.83,"qM8wxM_mcRw":-8.45,"VOO7fDK9PPE":3.51,"a-V1MZX8Sa4":5.8,"_eVKbvIxXb0":-2.68,"AYhIPAs8JTU":1.14,"TZvWzlRXm4s":-12.68,"_ykSNapZAVE":5.63,"DciQbke3Rco":7.16,"O45qa_z1DCQ":-0.07,"kc6UG5uN8To":6.19,"2bZBr6MsQDE":-7.35,"-VGQrbaisrc":-4.9,"Z_NjqQGuYlk":5.51};
  const ytLufs = (id) => -14 + Math.min(0, YT_DB[id] ?? 0); // YouTube turns loud videos down to -14, but never turns quiet ones up
  async function lufsOf(buf) {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const ab = await new OAC(1, 44100, 44100).decodeAudioData(buf);
    const ctx = new OAC(ab.numberOfChannels, ab.length, ab.sampleRate), src = ctx.createBufferSource(); src.buffer = ab;
    const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 38; hp.Q.value = 0.5;
    const sh = ctx.createBiquadFilter(); sh.type = "highshelf"; sh.frequency.value = 1500; sh.gain.value = 4;
    src.connect(hp); hp.connect(sh); sh.connect(ctx.destination); src.start();
    const k = await ctx.startRendering(), ch = [...Array(k.numberOfChannels)].map((_, i) => k.getChannelData(i));
    const blk = Math.round(k.sampleRate * 0.4), hop = Math.round(k.sampleRate * 0.1), ms = [];
    for (let i = 0; i + blk <= k.length; i += hop) { let z = 0; for (const c of ch) { let q = 0; for (let j = i; j < i + blk; j += 2) q += c[j] * c[j]; z += q / (blk / 2); } ms.push(z); }
    const L = (z) => -0.691 + 10 * Math.log10(z), mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    const abs = ms.filter((z) => L(z) > -70); if (!abs.length) return null;
    const rel = L(mean(abs)) - 10, g = abs.filter((z) => L(z) > rel);
    return L(mean(g.length ? g : abs));
  }
  function setNorm(song) { if (song.lufs != null) song.norm = Math.max(0.02, Math.min(4, Math.pow(10, (LUFS_TARGET - CHAIN_DB - song.lufs) / 20))); } // the old 0.15 floor stopped loud masters from coming down far enough
  const measuring = {};
  function measureLoudness(song) {
    if (!song.preview || song.lufs != null || /youtube/.test(song.preview)) return Promise.resolve();
    const key = song.preview;
    if (lufsCache[key] != null) { song.lufs = lufsCache[key]; setNorm(song); return Promise.resolve(); }
    return (measuring[key] ||= (async () => {
      try {
        const buf = await (await fetch(key, { signal: AbortSignal.timeout(20000) })).arrayBuffer(); // works only if the host allows it (iTunes/Deezer do)
        const v = await lufsOf(buf); if (v == null || !isFinite(v)) return;
        lufsCache[key] = +v.toFixed(2); store.set("aos-lufs", lufsCache);
      } catch {} // could not read it: plays at normal volume
    })()).then(() => { if (lufsCache[key] != null && song.preview === key) { song.lufs = lufsCache[key]; setNorm(song); } });
  }
  const wakeAudio = () => { try { if (boost && boost.ctx.state === "suspended") boost.ctx.resume(); } catch {} };

  // ---------- helpers ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  function toast(msg) { const t = document.createElement("div"); t.className = "toast"; t.textContent = msg; document.body.append(t); setTimeout(() => t.remove(), 2600); }
  function hue(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }

  // ---------- track lookup (server cache first, iTunes direct as fallback) ----------
  async function lookup(song) {
    try { // give the server 15s; after that, find the clip from the browser instead of waiting
      const r = await fetch(`/api/track?year=${song.year}&id=${encodeURIComponent(song.id)}`, { signal: AbortSignal.timeout(15000) });
      if (r.ok) { const j = await r.json(); if (!j.transient) return j.hit; }
    } catch {}
    const pinId = song.itunes && (String(song.itunes).match(/[?&]i=(\d+)/)?.[1] || String(song.itunes).match(/(\d{6,})(?!.*\d{6,})/)?.[1]);
    if (pinId) { // pinned Apple Music link: look it up directly
      for (const cc of ["US", "JP"]) {
        try {
          const j = await (await fetch("https://itunes.apple.com/lookup?" + new URLSearchParams({ id: pinId, country: cc, entity: "song" }), { signal: AbortSignal.timeout(10000) })).json();
          const r = (j.results || []).find((x) => x.previewUrl && String(x.trackId) === pinId) || (j.results || []).find((x) => x.previewUrl);
          if (r) return { preview: r.previewUrl, art: r.artworkUrl100.replace("100x100", "600x600") };
        } catch {}
      }
    }
    if (song.yt || song.ytv) return { yt: song.yt || song.ytv };
    try { // static-hosting fallback
      const q = new URLSearchParams({ term: `${song.artist} ${song.title}`, media: "music", entity: "song", country: "JP", limit: "5" });
      const j = await (await fetch("https://itunes.apple.com/search?" + q)).json();
      const r = (j.results || []).find((x) => x.previewUrl);
      if (r) return { preview: r.previewUrl, art: r.artworkUrl100.replace("100x100", "600x600") };
    } catch {}
    return null;
  }

  // ---------- audio ----------
  function savePos() { // remember where a manually played song was stopped, so ▶ resumes from there
    const k = S.playing, song = S.songs[k]; if (k < 0 || !song || !S.manual) return;
    try {
      if (song.preview) song.pos = audio.ended || (audio.duration && audio.currentTime > audio.duration - 0.5) ? 0 : audio.currentTime || 0;
      else if (ytP && ytP.getCurrentTime) song.pos = ytP.getCurrentTime() || 0;
    } catch {}
  }
  function stopAudio() { savePos(); S.token++; softPause(); stopYT(); S.playing = -1; document.querySelectorAll(".card").forEach((c) => { c.classList.remove("active"); setProg(c, 0); const p = c.querySelector(".play"); if (p) p.textContent = "▶"; }); }
  function setProg(card, f) { const b = card && card.querySelector(".bar-prog"); if (b) b.style.transform = `scaleX(${f})`; }
  // wait for the next screen refresh (smooth progress bars), but never longer than 100 ms so clips still end on time in a background tab
  const nextFrame = () => new Promise((r) => { const t = setTimeout(r, 100); requestAnimationFrame(() => { clearTimeout(t); r(); }); });

  // ---------- YouTube fallback player (one shared, visible player) ----------
  let ytP = null, ytApi = null, ytState = -1, ytErr = false;
  function loadYT() {
    if (ytApi) return ytApi;
    ytApi = new Promise((ok, no) => {
      if (window.YT && YT.Player) return ok();
      window.onYouTubeIframeAPIReady = ok;
      const t = document.createElement("script"); t.src = "https://www.youtube.com/iframe_api"; t.onerror = () => no(new Error("blocked")); document.head.append(t);
      setTimeout(() => no(new Error("timeout")), 10000);
    });
    ytApi.catch(() => { ytApi = null; });
    return ytApi;
  }
  async function ytPlayer() {
    await loadYT(); if (ytP) return ytP;
    return new Promise((ok) => { ytP = new YT.Player("ytplayer", { width: 200, height: 200, playerVars: { playsinline: 1, controls: 0, rel: 0, disablekb: 1, modestbranding: 1 },
      events: { onReady: () => ok(ytP), onStateChange: (e) => { ytState = e.data; }, onError: () => { ytErr = true; } } }); });
  }
  function stopYT() { ytPreTok++; try { if (ytP && ytP.pauseVideo) ytP.pauseVideo(); } catch {} $("#ytbox").hidden = true; $("#ytbox").classList.remove("pre"); }
  // Buffer the next YouTube clip ahead of time (muted, paused at its start), while the player is free,
  // so when its turn comes it starts almost at once instead of loading then.
  let ytPre = null, ytPreTok = 0;
  const ytBusy = () => { const s = S.songs[S.playing]; return !!(s && s.yt && !s.preview); };
  async function preloadYT(song) {
    if (!song || !song.yt || song.preview || ytBusy() || (ytPre && ytPre.id === song.yt && ytPre.start === (song.start || 0))) return;
    const tok = ++ytPreTok;
    try {
      const pl = await ytPlayer(); if (tok !== ytPreTok || ytBusy()) return;
      ytPre = { id: song.yt, start: song.start || 0, ready: false };
      const box = $("#ytbox"); box.classList.add("pre"); box.hidden = false; // invisible but rendered, so it really buffers
      pl.mute(); ytState = -1; ytErr = false; pl.loadVideoById({ videoId: song.yt, startSeconds: ytPre.start });
      const w0 = performance.now();
      while (tok === ytPreTok && ytState !== 1 && !ytErr && performance.now() - w0 < 9000) await sleep(80);
      if (tok !== ytPreTok) return;
      pl.pauseVideo(); pl.seekTo(ytPre.start, true); box.hidden = true; box.classList.remove("pre");
      if (ytState === 1 || ytState === 2) ytPre.ready = true; else ytPre = null;
    } catch { ytPre = null; }
  }
  // YouTube clips come out quieter than iTunes/Deezer previews, so they play YT_BOOST louder.
  // YouTube cannot go past 100, so above that point the previews are held back instead, keeping the two balanced.
  const YT_BOOST = 1; // extra trim for YouTube if it ever sounds off against the levelled previews
  const ytNow = () => S.songs[S.playing] || {};
  // player volume that brings this video to LUFS_TARGET (capped at 100: very quiet uploads can only be turned up so far)
  const ytVol = () => { const s = ytNow(); return Math.min(100, S.vol * 100 * YT_BOOST * Math.pow(10, (LUFS_TARGET - ytLufs(s.yt)) / 20) * (s.yt in YT_DB ? 1 : s.gain || 1)); };
  // previews play a bit under full level so YouTube clips (which cannot go above 100%) are not quieter than them
  const PREVIEW_LEVEL = 0.30; // songs that could not be measured: a typical preview (about -5.5 LUFS) brought to LUFS_TARGET
  const auVol = () => S.vol * (audio === plainAudio ? PREVIEW_LEVEL : 1);
  function setAuVol(v) { // volume changes glide over ~15 ms instead of jumping (a jump is an audible click)
    if (boost && audio === boost.el) { audio.volume = 1; const p = boost.out.gain, t = boost.ctx.currentTime; p.cancelScheduledValues(t); p.setTargetAtTime(v, t, 0.015); }
    else audio.volume = Math.max(0, Math.min(1, v));
  }
  function muteNow() { // silence before a new song is loaded, so nothing left over from the last one can leak out
    if (boost && audio === boost.el) { const p = boost.out.gain, t = boost.ctx.currentTime; p.cancelScheduledValues(t); p.setValueAtTime(0, t); } else audio.volume = 0;
  }
  let pauseT = 0, lastStop = 0;
  function softPause() { // fade out for 30 ms, then pause: a hard stop in the middle of a sound clicks
    lastStop = performance.now(); const el = audio;
    if (boost && el === boost.el && !el.paused) { const p = boost.out.gain, t = boost.ctx.currentTime; p.cancelScheduledValues(t); p.setValueAtTime(p.value, t); p.linearRampToValueAtTime(0, t + 0.03); clearTimeout(pauseT); pauseT = setTimeout(() => { if (audio !== el || S.playing < 0) el.pause(); }, 40); }
    else el.pause();
  }
  const FADE_IN_MS = 70, FADE_DELAY_MS = 30; // start silent for a moment, then fade in
  function applyVol() { setAuVol(auVol()); audio.muted = S.muted; try { if (ytP && ytP.setVolume) { ytP.setVolume(ytVol()); S.muted ? ytP.mute() : ytP.unMute(); } } catch {} }
  async function playYT(i, ms, my, song, card, manual) {
    const fail = () => { stopYT(); card.classList.remove("active"); card.querySelector(".play").textContent = "▶"; if (S.token === my) markFail(card, "YouTube would not play this one"); return S.token === my; };
    let from = 0;
    try {
      const pl = await ytPlayer(); if (S.token !== my) return false;
      from = manual ? song.pos || song.start || 0 : song.start || 0; const pre = ytPre && ytPre.ready && ytPre.id === song.yt;
      ytPreTok++; ytPre = null; ytErr = false; $("#ytbox").classList.remove("pre"); $("#ytbox").hidden = false; applyVol();
      if (pre) { ytState = -1; pl.seekTo(from, true); pl.playVideo(); } // already buffered: just start it
      else { ytState = -1; pl.loadVideoById({ videoId: song.yt, startSeconds: from }); }
      // Wait for the song itself, not an ad: during an ad the video's own clock stands still (or reports the ad's time, which
      // starts below the clip's start point), so the clip only counts once the video's time is moving from its start point.
      const w0 = performance.now(), cur = () => { try { return ytP.getCurrentTime() || 0; } catch { return 0; } };
      let last = null, started = false;
      while (S.token === my && !ytErr) {
        const t = cur();
        if (ytState === 1 && t >= from - 0.5) { if (last != null && t > last + 0.02 && t - last < 2) { started = true; break; } last = t; } else last = null;
        if (performance.now() - w0 > (ytState === -1 ? 9000 : 90000)) break; // nothing at all after 9s: blocked; otherwise allow for ads
        await sleep(80);
      }
      if (S.token !== my) return false;
      if (!started) return fail(); // embedding blocked or never started: skip it
    } catch { return fail(); }
    // clip time = how far the song itself has played, so ads, buffering and pauses never eat into it
    let played = 0, last = null;
    while (S.token === my && played < ms) {
      if (S.paused) { try { ytP.pauseVideo(); } catch {} while (S.paused && S.token === my) await sleep(100); if (S.token !== my) return false; try { ytP.playVideo(); } catch {} last = null; }
      if (ytState === 0) break; // the video ended early
      let t = 0; try { t = ytP.getCurrentTime() || 0; } catch {}
      if (last != null && ytState === 1 && t >= from - 0.5 && t > last && t - last < 1) played += (t - last) * 1000; // small forward steps only
      last = t;
      const left = ms - played; setProg(card, Math.min(1, played / ms));
      try { ytP.setVolume(ytVol() * Math.min(1, left / 400)); } catch {}
      await sleep(60);
    }
    if (S.token !== my) return false;
    song.pos = 0; stopYT(); card.classList.remove("active"); setProg(card, 0); card.querySelector(".play").textContent = "▶"; S.playing = -1; return true;
  }

  // plays song i for ms milliseconds (or until stopped). full = start the preview from 0:00. Resolves true if it ran to the end.
  function markFail(card, why) {
    card.classList.add("failed");
    if (!card.querySelector(".warn")) card.querySelector(".meta").insertAdjacentHTML("afterbegin", `<small class="warn">${esc(why)}</small>`); refit();
    if (S.phase !== "listen") toast(why);
  }
  async function play(i, ms, manual) {
    stopAudio(); S.manual = !!manual;
    const my = S.token, song = S.songs[i], card = document.querySelector(`.card[data-i="${i}"]`);
    const reset = () => { card.classList.remove("active"); setProg(card, 0); card.querySelector(".play").textContent = "▶"; };
    S.playing = i; card.classList.add("active"); card.querySelector(".play").textContent = "❚❚";
    const giveUp = async (why) => { if (S.token !== my) return false; markFail(card, why); await sleep(1800); if (S.token === my) { reset(); S.playing = -1; } return S.token === my; };
    if (song.yt && !song.preview) return playYT(i, ms, my, song, card, manual);
    if (!song.preview) return giveUp("No preview found for this song");
    if (song.lufs == null) { await Promise.race([measureLoudness(song), sleep(1500)]); if (S.token !== my) return false; } // usually already measured
    const g = song.norm ? song.norm : (song.gain || 1) * PREVIEW_LEVEL * (song.gain > 1 ? CHAIN_CUT : 1); // through the chain: take its extra 10 dB back off
    const wait = 45 - (performance.now() - lastStop); if (wait > 0) { await sleep(wait); if (S.token !== my) return false; } // let the last song finish fading out
    clearTimeout(pauseT); audio.pause();
    const el = song.norm || song.gain > 1 ? boostAudio(g) : plainAudio; // measured songs play through the level + compressor chain
    if (el !== audio) { audio.pause(); audio = el; }
    muteNow(); audio.pause(); audio.src = song.preview; audio.muted = S.muted;
    let tPlay = 0, faded = false;
    try {
      await new Promise((ok, no) => { audio.onloadedmetadata = ok; audio.onerror = () => no(new Error("load")); setTimeout(() => no(new Error("timeout")), 25000); audio.load(); });
      if (S.token !== my) return false;
      const at = manual ? song.pos || 0 : song.start || 0;
      if (at > 0.05) await new Promise((ok) => { const done = () => { audio.removeEventListener("seeked", done); ok(); }; audio.addEventListener("seeked", done); audio.currentTime = at; setTimeout(done, 4000); }); // jump while paused and silent
      if (S.token !== my) return false;
      muteNow(); await audio.play(); tPlay = performance.now();
    } catch {
      if (S.token !== my) return false;
      if (song.yt) return playYT(i, ms, my, song, card, manual);
      // ask the server for a different source once, then retry
      if (!song.retried) {
        song.retried = true; const bad = song.preview;
        try {
          const j = await (await fetch(`/api/track?year=${song.year}&id=${encodeURIComponent(song.id)}&avoid=${encodeURIComponent(bad)}`)).json();
          if (S.token !== my) return false;
          if (j.hit && (j.hit.preview !== bad || j.hit.yt)) { song.preview = j.hit.preview; song.yt = j.hit.yt || song.yt; if (song.yt && !song.preview) song.start = song.start || 12; return play(i, ms, manual); }
        } catch {}
      }
      return giveUp("This preview would not load");
    }
    let t0 = performance.now();
    while (S.token === my && !audio.ended && (manual || performance.now() - t0 < ms)) {
      if (S.paused) { const p0 = performance.now(); setAuVol(0); await sleep(40); audio.pause(); while (S.paused && S.token === my) await sleep(100); if (S.token !== my) return false; muteNow(); try { await audio.play(); } catch {} tPlay = performance.now(); faded = false; t0 += performance.now() - p0; }
      const fin = Math.max(0, Math.min(1, (performance.now() - tPlay - FADE_DELAY_MS) / FADE_IN_MS)); // fade in
      if (manual) { setProg(card, audio.duration ? audio.currentTime / audio.duration : 0); if (!faded) { setAuVol(auVol() * fin); faded = fin >= 1; } } // plays to the end of the preview
      else { setProg(card, Math.min(1, (performance.now() - t0) / ms)); setAuVol(auVol() * fin * Math.min(1, (ms - (performance.now() - t0)) / 400)); } // fade out
      await nextFrame();
    }
    if (S.token !== my) return false;
    audio.pause(); song.pos = 0; reset(); S.playing = -1; return true;
  }


  // ---------- sizing: cards as big as possible without the page needing to scroll ----------
  function fit() {
    const g = $("#grid"); if (!g || $("#game").hidden) return;
    const solo = g.classList.contains("solo") && !g.classList.contains("ranking") && !g.classList.contains("reveal-mode");
    const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1; // big monitors enlarge the page (style.css); window sizes are in screen pixels, card sizes in page pixels
    let avail = (innerHeight - (g.getBoundingClientRect().top + scrollY)) / z - Math.max($("#bar").offsetHeight || 0, 84) - 6;
    const el = solo ? g.querySelector(".card.current") : g; if (!el) return;
    g.style.minHeight = solo ? Math.max(0, avail) + "px" : ""; // listening card: centred in the space between the year and the bottom bar
    if (solo) { g.style.width = ""; avail = avail * 0.8; } // listening card: a bit smaller than the full screen; drop any width left over from a results screen
    if (!solo && getComputedStyle(g).gridTemplateColumns.split(" ").length < 3) { g.style.width = ""; return; } // phones: scroll instead of tiny cards
    const set = solo ? (w) => g.style.setProperty("--solo-w", w + "px") : (w) => (g.style.width = w + "px");
    // binary search for the widest size whose height still fits (text re-wraps as width changes, so measure, don't guess)
    const best = (el) => {
      let lo = solo ? 180 : 360, hi = solo ? Math.min((innerWidth / z) * 0.94, 900) : g.parentElement.clientWidth;
      set(hi); if (el.offsetHeight <= avail) return hi;
      for (let k = 0; k < 9 && hi - lo > 4; k++) { const m = (lo + hi) / 2; set(m); if (el.offsetHeight <= avail) lo = m; else hi = m; }
      return lo;
    };
    if (!solo) { set(best(el)); return; }
    // listening card: one size for the whole year, set by the card with the longest names, so the card never grows or shrinks between songs
    const key = S.year + ":" + S.songs.length + ":" + innerWidth + "x" + innerHeight;
    if (fit.solo && fit.solo.key === key) { set(fit.solo.w); g.style.setProperty("--solo-meta", fit.solo.h + "px"); return; }
    g.style.removeProperty("--solo-meta");
    const each = (f) => { for (const c of g.querySelectorAll(".card")) { const was = c.classList.contains("current"); if (!was) c.classList.add("current", "measuring"); f(c); if (!was) c.classList.remove("current", "measuring"); } };
    // artist and anime stay on one line: a long name gets slightly smaller text (down to 72%) instead of a second line, so the name box stays short
    const oneLine = (c) => { for (const t of c.querySelectorAll(".meta span, .meta small")) { t.style.removeProperty("--fit"); const base = parseFloat(getComputedStyle(t).fontSize); let f = base; while (t.scrollWidth > t.clientWidth + 1 && f > base * 0.72) { f -= 1; t.style.setProperty("--fit", f + "px"); } } }; // --fit is read only by the listening card (style.css), so the picking and results cards keep their own sizes
    let w = Infinity, h = 0;
    each((c) => (w = Math.min(w, best(c))));
    set(w); each(oneLine); each((c) => (h = Math.max(h, c.querySelector(".meta").offsetHeight))); // and the same height: every name box as tall as the tallest one
    fit.solo = { key, w, h }; g.style.setProperty("--solo-meta", h + "px");
  }
  const refit = () => { fit(); requestAnimationFrame(fit); };
  addEventListener("resize", () => requestAnimationFrame(() => { fit(); fitPage(); fitModal(); })); // once per frame while the window is being resized
  // Every page fits the window with nothing to scroll: a page taller than the window is shrunk (CSS zoom) just enough to fit.
  // On a phone a page that would shrink below 60% scrolls instead, so text never gets too small to read.
  function htmlZoom() { return parseFloat(getComputedStyle(document.documentElement).zoom) || 1; }
  function fitPage() {
    document.body.classList.toggle("nobar", $("#bar").hidden);
    const el = ["title", "menu", "stats", "ult"].map((v) => $("#" + v)).find((x) => !x.hidden); if (!el) return;
    el.style.zoom = "";
    const room = innerHeight / htmlZoom() - 12 - 18, h = el.offsetHeight, k = Math.min(1, room / h);
    if (k < 0.6 && innerWidth < 700) return;
    if (k < 0.995) el.style.zoom = k.toFixed(4);
    const de = document.documentElement; // margins and the like the first guess missed: shrink a touch more until nothing scrolls
    for (let i = 0, z = k; i < 4 && de.scrollHeight > de.clientHeight; i++) { z *= (de.clientHeight / de.scrollHeight) * 0.997; el.style.zoom = z.toFixed(4); }
  }
  function fitModal() {
    const c = $("#modal .modal-card"); if (!c || $("#modal").hidden) return;
    c.style.zoom = ""; c.style.removeProperty("--mk"); const k = c.clientHeight / c.scrollHeight;
    if (k < 0.995 && !(k < 0.6 && innerWidth < 700)) { c.style.zoom = k.toFixed(4); c.style.setProperty("--mk", k.toFixed(4)); } // --mk keeps its height limit the same on screen
  }
  { let t = 0; const later = () => { clearTimeout(t); t = setTimeout(() => { fitPage(); fitModal(); }, 60); }; // pages filled in later (votes, pictures, fonts) fit again
    const mo = new MutationObserver(later); for (const v of ["title", "menu", "stats", "ult", "modalBody"]) { const e = document.getElementById(v); if (e) mo.observe(e, { childList: true, subtree: true }); }
    if (document.fonts) document.fonts.ready.then(later); }
  if (document.fonts) document.fonts.addEventListener("loadingdone", () => { fit.solo = null; requestAnimationFrame(fit); }); // text gets a little wider once the web fonts arrive

  // ---------- views ----------
  const fmt = (n) => (n == null ? "n/a" : n.toLocaleString("en-US"));
  const short = (n) => (n == null ? "n/a" : new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n));
  const VT = !!document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (VT) document.documentElement.classList.add("vt");
  let shown = null;
  function show(view) { // switch screens; a short crossfade where the browser supports it
    const swap = () => { for (const v of ["title", "menu", "stats", "game", "ult"]) $("#" + v).hidden = view !== v; $("#bar").hidden = view !== "game"; document.body.classList.toggle("nobar", view !== "game");
      const vb = document.querySelector(".vol"), uv = $("#ultVol"); uv.hidden = view !== "ult"; document.body.classList.toggle("ultvol", view === "ult"); (view === "ult" ? uv : $("#bar")).append(vb); /* the same volume control, shown on Ultimate Last One too */ scrollTo(0, 0); if (view === "game") fit(); else fitPage(); };
    const from = shown; shown = view;
    if (!VT || S.calm || from === view || !from) return swap();
    try { document.startViewTransition(() => { swap(); fit(); }); } catch { swap(); }
  }
  const grade = (sc) => (sc >= 95 ? "S" : sc >= 85 ? "A" : sc >= 70 ? "B" : sc >= 50 ? "C" : "D");

  async function fetchYears() {
    let info = { demo: false, years: YRS().map((y) => ({ year: y, ready: true, count: Math.min(N(), AOS.list(y).length) })) };
    try { const r = await fetch("/api/years?mode=" + (ED() ? "endings" : SONGY() ? "songs" : S.mode)); if (r.ok) info = await r.json(); } catch {}
    if (SAVE()) info.years.forEach((y) => (y.ready = true)); // picking needs no stream numbers
    S.info = info; S.demo = info.demo;
    $("#demoBanner").hidden = !info.demo; $("#helpBanner").hidden = !info.help; $("#helpBanner").textContent = info.help || "";
    return info;
  }

  // ---------- main menu ----------
  async function renderTitle() {
    stopAudio(); closeModal(true); S.phase = "title"; show("title"); clearTimeout(S.menuPoll);
    const info = await fetchYears(); if (S.phase !== "title") return;
    const picked = YRS().filter((y) => pickedSong(y));
    const played = SAVE() ? [] : Object.entries(S.scores).filter(([y]) => YRS().includes(+y));
    const avg = played.length ? Math.round(played.reduce((a, [, v]) => a + v, 0) / played.length) : null;
    const tops = played.filter(([, v]) => v >= 95).length;
    $("#titleStats").innerHTML = SAVE() ? `<div class="stat"><b>${picked.length}/${info.years.length}</b><small>Years picked</small></div><div class="stat"><b>${info.years.length * N()}</b><small>Songs</small></div>` : played.length
      ? `<div class="stat"><b>${played.length}/${info.years.length}</b><small>Years played</small></div><div class="stat"><b>${avg}</b><small>Average best</small></div><div class="stat"><b>${tops}</b><small>S ranks</small></div>`
      : `<div class="stat"><b>${info.years.length}</b><small>Years</small></div><div class="stat"><b>${info.years.reduce((a, y) => a + y.count, 0)}</b><small>Openings</small></div>`;
    $("#modeSwitch").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.mode === S.mode));
    const ks = $("#kindSwitch"); if (ks) { ks.hidden = !SAVE() || !(AOS.edYears && AOS.edYears.length); ks.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.kind === S.kind)); }
    const cs = $("#countSwitch"); if (cs) { cs.hidden = !SAVE(); cs.querySelectorAll("button").forEach((b) => b.classList.toggle("on", +b.dataset.count === N())); }
    $("#modeNote").textContent = SAVE() ? `Save your favourite of each year's ${N()} most streamed ${W()}, then see what everyone else picked` : S.mode === "songs" ? "Each year's 10 most streamed anime openings" : "Openings from each year's 10 most popular anime";
    $("#mainMenu [data-act=ult]").hidden = !(SAVE() && allPicked()); $("#mainMenu [data-act=recap]").hidden = !(SAVE() && allPicked());
    const ry = resumeYear(), rb = $("#mainMenu [data-act=resume]");
    rb.hidden = ry == null; if (ry != null) { rb.dataset.y = ry; $("#resumeSub").textContent = `Continue from ${L(ry)}`; }
    $("#mainMenu [data-act=play]").classList.toggle("primary", ry == null);
    S.replay = false;
    const done = SAVE() && allPicked(), pb = $("#mainMenu [data-act=play] span"); // after every year is saved, Play becomes Replay
    if (done) { const U = store.get(KK("aos-ult"), null); $("#mainMenu [data-act=ult] small").textContent = U && !U.champ ? "Carry on with your run" : lastRun() ? "See your results" : "Your saved songs, head to head"; }
    $("#mainMenu [data-act=play]").hidden = ry != null && !done; // partway through, Resume is the way on: no second, similar button
    pb.firstChild.textContent = done ? "Replay" : "Play"; pb.querySelector("small").textContent = done ? "Play every year again from the start" : "Start from the first year";
    selectMM(0);
    if (done) warmCovers();
  }
  // load the saved songs' cover art in the background while the menu is open, so Recap and Ultimate Last One open with every picture ready
  const warmed = new Set();
  function warmCovers() {
    const go = () => ULT_YEARS().forEach((y) => { const s = pickedSong(y), u = s && (s.cover || s.mal); if (!u || warmed.has(u)) return; warmed.add(u); const i = new Image(); i.referrerPolicy = "no-referrer"; i.decoding = "async"; i.src = u; });
    (window.requestIdleCallback || ((f) => setTimeout(f, 300)))(go);
  }
  const mmList = () => [...document.querySelectorAll("#mainMenu .mm")].filter((x) => !x.hidden);
  function selectMM(k) { const b = mmList(); b.forEach((x, i) => x.classList.toggle("sel", i === k)); S.mmSel = k; }
  function resetPicks(btn) { // first click asks, second click clears
    if (!btn.dataset.armed) { btn.dataset.armed = 1; btn.textContent = "Click again to confirm"; return; }
    S.picks = {}; store.set(KK("aos-picks"), {}); store.set(KK("aos-ult"), null); store.set(KK("aos-ult-last"), null); btn.textContent = "Done"; btn.disabled = true; toast("Your saved songs were reset.");
    if (S.phase === "menu") renderMenu(); if (S.phase === "title") renderTitle();
  }
  // Resume: back to the year you were on when you left (or the next one you have not finished), per game mode
  const doneYear = (y) => (SAVE() ? !!pickedSong(y) : !!S.history[y]);
  function resumeYear() {
    const ys = YRS(), last = (store.get("aos-last", {}) || {})[KK(S.mode)];
    if (!ys.some(doneYear) && !ys.includes(last)) return null; // nothing started yet: Play is the way in
    const k = Math.max(0, ys.indexOf(last));
    for (let j = 0; j < ys.length; j++) { const y = ys[(k + j) % ys.length]; if (!doneYear(y)) return y; }
    return null; // every year finished
  }
  function rememberYear(y) { const m = store.get("aos-last", {}) || {}; m[KK(S.mode)] = y; store.set("aos-last", m); }
  function playFromStart() { const y = YRS()[0]; (SAVE() ? openOrResults : openYear)(y); } // Play always starts on the first year
  async function randomYear() {
    const info = S.info || (await fetchYears());
    const ready = info.years.filter((y) => y.ready).map((y) => y.year); if (!ready.length) return toast("No years are ready yet.");
    const fresh = ready.filter((y) => (SAVE() ? !pickedSong(y) : S.scores[y] == null)), pool = fresh.length ? fresh : ready;
    openYear(pool[Math.floor(Math.random() * pool.length)]);
  }

  // ---------- year select ----------
  async function renderMenu() {
    stopAudio(); closeModal(true); S.phase = "menu"; show("menu");
    const info = await fetchYears(); if (S.phase !== "menu") return;
    const decades = {}; info.years.forEach((y) => (decades[Math.floor(L(y.year) / 10) * 10] ||= []).push(y));
    let k = 0;
    $("#years").innerHTML = Object.entries(decades).map(([d, ys]) => `<section class="decade"><h3>${d}s</h3><div class="years${SAVE() ? " ycards" : ""}" role="list">` + ys.map((y) => { const sc = SAVE() ? null : S.scores[y.year], pks = SAVE() && pickedSong(y.year), pk = pks && S.picks[y.year];
      const sub = pk ? "saved: " + esc(pks ? pks.title : "?") : y.ready ? (sc != null ? "best " + sc + "/100" : "") : (info.fetching || []).includes(y.year) ? `fetching ${(info.progress || {})[y.year] || 0}/${y.count}…` : "numbers pending";
      if (SAVE()) return `<button class="year-btn ycard ${pk ? "done" : "todo"}" style="--k:${k++}" data-y="${y.year}" ${y.ready ? "" : "disabled"} role="listitem"><div class="ry">${L(y.year)}</div>` + // looks like the recap tiles
        `<div class="rart">${pks ? `<img src="${esc(pks.cover || pks.mal || "")}" alt="" referrerpolicy="no-referrer" loading="lazy">` : `<span class="rq">?</span>`}</div>` +
        (pks ? `<b>${esc(pks.title)}</b><span>${esc(pks.artist)}</span><small>${esc(pks.anime)}</small>` : `<b>Not picked yet</b><small>Listen and save one</small>`) + `</button>`;
      return `<button class="year-btn ${sc != null || pk ? "done" : ""}" style="--k:${k++}" data-y="${y.year}" ${y.ready ? "" : "disabled"} role="listitem">${L(y.year)}<small>${sub}</small>` +
        (sc != null ? `<span class="grade ${grade(sc)}">${grade(sc)}</span><span class="meter" style="width:${sc}%"></span>` : "") + `</button>`; }).join("") + `</div></section>`).join("");
    const played = info.years.filter((y) => (SAVE() ? pickedSong(y.year) : S.scores[y.year] != null)).length;
    $("#yearsSummary").innerHTML = `${played} of ${info.years.length} ${SAVE() ? "picked" : "played"}` + (SAVE() && allPicked() ? ` <button class="btn primary small" id="yearsRecap">Recap</button> <button class="btn ghost small" id="yearsUlt">Ultimate ♛</button>` : "") +
      (SAVE() && played ? ` <button class="btn ghost danger small" id="yearsReset">Reset picks</button>` : "");
    // while the server is still collecting numbers, refresh every few seconds so years unlock by themselves
    clearTimeout(S.menuPoll);
    if ((info.fetching || []).length || info.years.some((y) => !y.ready && !info.help)) S.menuPoll = setTimeout(() => { if (S.phase === "menu") renderMenu(); }, (info.fetching || []).length ? 3000 : 15000);
  }

  // ---------- pop-up panels ----------
  let modalClose = null;
  function openModal(html, onClose) { $("#modalBody").innerHTML = html; $("#modal").hidden = false; modalClose = onClose || null; fitModal(); setTimeout(() => { const f = $("#modalBody").querySelector("button, input"); if (f) f.focus(); }, 30); }
  function closeModal(silent) { if ($("#modal").hidden) return; $("#modal").hidden = true; const cb = modalClose; modalClose = null; if (!silent && cb) cb(); }
  const inGame = () => !$("#game").hidden;
  function pauseMenu() {
    if (!inGame()) return;
    S.paused = true;
    const what = { loading: "loading songs", ready: "ready to start", listen: "listening", rank: "ranking", reveal: "results" }[S.phase] || "";
    openModal(`<h2 id="modalTitle">Paused</h2><p class="sub">${L(S.year)} · ${what}</p><div class="stack">
      <button class="mm primary" data-p="resume"><i>▶</i><span>Resume</span></button>
      <button class="mm" data-p="restart"><i>↺</i><span>Restart ${L(S.year)}</span></button>
      <button class="mm" data-p="years"><i>▦</i><span>Choose another year</span></button>
      <button class="mm" data-p="settings"><i>⚙</i><span>Settings</span></button>
      <button class="mm" data-p="how"><i>?</i><span>How to play</span></button>
      <button class="mm" data-p="title"><i>⌂</i><span>Main menu</span></button></div>`, () => { S.paused = false; });
  }
  function settingsPanel(back) {
    const seg = [5000, 10000, 15000, 20000].map((ms) => `<button data-clip="${ms}" class="${S.clipMs === ms ? "on" : ""}">${ms / 1000}s</button>`).join("");
    openModal(`<h2 id="modalTitle">Settings</h2><p class="sub">Saved on this computer.</p>
      <div class="setting"><label>Volume<small>Every song is levelled to the same loudness</small></label><input id="setVol" type="range" min="0" max="100" value="${Math.round(S.vol * 100)}"></div>
      <div class="setting"><label>Clip length<small>How long each opening plays the first time</small></label><div class="seg">${seg}</div></div>
      <div class="setting"><label>Countdown<small>3, 2, 1 before the first song</small></label><button class="toggle ${S.countdown ? "on" : ""}" data-t="countdown" aria-label="Countdown"></button></div>
      <div class="setting"><label>Reduce effects<small>Fewer animations, no sparkles or confetti</small></label><button class="toggle ${S.calm ? "on" : ""}" data-t="calm" aria-label="Reduce effects"></button></div>
      <div class="setting"><label>Your name<small>Optional. Saved with your picks so the host can see who voted</small></label><input id="setName" type="text" maxlength="30" placeholder="Anonymous" value="${esc(S.name)}"></div>
      <div class="setting"><label>Reset saved songs<small>Clears the song you saved in every year (Save one song) and your Ultimate Last One</small></label><button class="btn danger" id="resetPicks">Reset</button></div>
      <div class="setting"><label>Reset scores<small>Clears your best scores, saved results and stats</small></label><button class="btn danger" id="resetScores">Reset</button></div>`, back);
  }
  function howPanel(back) {
    if (SAVE()) return openModal(`<h2 id="modalTitle">How to play</h2><p class="sub">Save one song from each year.</p>
      <ol class="steps">
        <li><b>1</b><span>Pick a year. You hear its ${N()} most streamed anime ${W()}, ${S.clipMs / 1000} seconds each. Click or press <kbd>Space</kbd> to skip ahead.</span></li>
        <li><b>2</b><span>Press <b>Save</b> on the one song you would keep. Tap ▶ on any card to hear 30 seconds again.</span></li>
        <li><b>3</b><span>See what share of all players saved each song. Press Next year, or click anywhere outside the cards, to go on. You can change your pick later; your vote moves with it.</span></li>
      </ol>`, back);
    openModal(`<h2 id="modalTitle">How to play</h2><p class="sub">Guess which anime openings the world listens to most.</p>
      <ol class="steps">
        <li><b>1</b><span>Pick a year. You hear its 10 most popular anime openings, one at a time, ${S.clipMs / 1000} seconds each. Click or press <kbd>Space</kbd> to skip ahead.</span></li>
        <li><b>2</b><span>Rank them: tap the song you think has the <em>most</em> streams first, then the next, down to #10. Tap ▶ on any card to hear 30 seconds again.</span></li>
        <li><b>3</b><span>Lock it in. Real totals are YouTube views + Spotify streams. You score up to 100 points, losing points the further off each guess is.</span></li>
      </ol>
      <div class="grades"><span class="grade S">S 95+</span><span class="grade A">A 85+</span><span class="grade B">B 70+</span><span class="grade C">C 50+</span><span class="grade D">D</span></div>
      <p class="keys"><kbd>Esc</kbd> pause menu · <kbd>Space</kbd> / <kbd>→</kbd> skip a clip · <kbd>↑</kbd><kbd>↓</kbd> <kbd>Enter</kbd> main menu</p>`, back);
  }
  function applyCalm() { document.body.classList.toggle("calm", S.calm); }
  function cardHTML(s, i) {
    const bg = `linear-gradient(135deg, hsl(${hue(s.title)} 55% 28%), hsl(${(hue(s.title) + 50) % 360} 60% 14%))`;
    return `<article class="card" data-i="${i}">
      <div class="art">
        ${s.art ? `<img src="${esc(s.art)}" alt="" decoding="async" referrerpolicy="no-referrer"${s.coverPos && s.art === s.cover ? ` style="object-position:${esc(s.coverPos)}"` : ""}>` : `<div class="fallback" style="background:${bg}">${esc(s.anime)}</div>`}
        <button class="play" aria-label="Play ${esc(s.title)}">▶</button>
        <div class="rank"></div><button class="btn primary savebtn" tabindex="-1">♥ Save</button><div class="bar-prog"></div><div class="eq"><i></i><i></i><i></i><i></i></div>
      </div>
      <div class="meta"><b>${esc(s.title)}</b><span>${esc(s.artist)}</span><small>${esc(s.anime)}</small>
        ${s.checked && !s.preview && !s.yt ? `<a class="np" href="https://www.youtube.com/results?search_query=${encodeURIComponent(s.artist + " " + s.title)}" target="_blank" rel="noopener">No preview · find on YouTube</a>` : ""}
        <div class="reveal"></div></div>
    </article>`;
  }
  function setBar(p) { // p: which buttons show
    if ($("#again").dataset.t0) $("#again").textContent = $("#again").dataset.t0;
    $("#skip").hidden = !p.skip; $("#clear").hidden = !p.clear; $("#lock").hidden = !p.lock; $("#again").hidden = !p.again; $("#next").hidden = !p.next;
    updateBar();
  }

  async function yearSongs(year) { // the 10 (or 12) songs a year is played with
    let ids = null; // "Most streamed songs" years: the server says which candidates have the most streams (ids: top 10, ids12: top 12)
    if (year >= 10000) { try { const r = await fetch("/api/years?mode=" + (year < 12000 ? "endings" : "songs")); if (r.ok) { const y = (await r.json()).years.find((y) => y.year === year) || {}; ids = (N() === 12 && y.ids12) || y.ids; } } catch {} }
    const all = AOS.list(year), chosen = ids ? ids.map((id) => all.find((x) => x.id === id)).filter(Boolean) : [];
    return chosen.length >= 3 ? chosen : all.slice(0, N());
  }
  // While you pick and look at the results of one year, the next year gets ready in the background: its clips are found,
  // their volume measured and their covers decoded, so "Loading songs…" and "Levelling the volume…" are over almost at once.
  const warmedYears = new Set();
  async function warmYear(year) {
    if (year == null || warmedYears.has(year)) return; warmedYears.add(year);
    try {
      const list = await yearSongs(year);
      await Promise.all(list.map(async (s) => {
        if (!(s.checked && (s.preview || s.yt))) { const hit = await lookup(s); s.checked = true;
          if (hit) { s.preview = hit.preview; s.art = s.cover || hit.art; s.yt = hit.yt || s.yt; if (s.yt && !s.preview && !s.start) s.start = 12; } }
        const src = s.cover || s.art; if (src) { const im = new Image(); im.referrerPolicy = "no-referrer"; im.src = src; im.decode && im.decode().catch(() => {}); }
      }));
      for (const s of list) await measureLoudness(s); // one clip at a time, so a song you play meanwhile still starts quickly
    } catch { warmedYears.delete(year); }
  }
  async function openYear(year) {
    stopAudio(); S.year = year; rememberYear(year); S.phase = "loading"; S.order = [];
    const list = await yearSongs(year); if (S.year !== year) return;
    S.songs = shuffle(list.slice()); S.songs.forEach((s) => { if (s.cover) s.art = s.cover; }); // cards show the anime's official art
    S.paused = false; closeModal(true); show("game"); setBar({});
    $("#year").textContent = L(year); $("#hint").textContent = "Loading songs…";
    $("#grid").className = "grid" + (isSolo(year) ? " solo" : "") + (S.songs.length > 10 ? " twelve" : ""); $("#grid").style.width = ""; $("#grid").innerHTML = S.songs.map(cardHTML).join(""); refit();
    let done = 0;
    await Promise.all(S.songs.map(async (s, i) => {
      const hit = s.checked && (s.preview || s.yt) ? null : await lookup(s); if (S.year !== year) return; // songs got ready in the background (warmYear) skip the wait; a song not found before is looked up again
      const was = s.art; s.checked = true; ++done;
      if (hit) { s.preview = hit.preview; s.art = s.cover || hit.art; s.yt = hit.yt || s.yt; if (s.yt && !s.preview && !s.start) s.start = 12; }
      if (S.phase !== "loading") return; // already moved on: leave the cards alone
      $("#hint").textContent = `Loading songs… ${done}/${S.songs.length}`;
      const card = document.querySelector(`.card[data-i="${i}"]`); if (card && (s.art !== was || (!s.preview && !s.yt))) card.outerHTML = cardHTML(s, i);
    }));
    refit();
    if (S.year !== year) return;
    $("#hint").textContent = "Levelling the volume…";
    await Promise.race([Promise.all(S.songs.map(measureLoudness)), sleep(8000)]); // measured once per song, then remembered
    if (S.year !== year) return;
    preloadYT(S.songs[0]);
    if (isSolo(year)) document.fonts.ready.then(() => { // size the listening card now, while waiting for Start, instead of in the moment the first song appears
      if (S.year !== year || S.phase !== "ready" || document.querySelector("#grid .card.current")) return;
      const c = document.querySelector("#grid .card"); if (!c) return; c.classList.add("current", "measuring"); fit(); c.classList.remove("current", "measuring"); });
    S.phase = "ready"; $("#hint").textContent = isSolo(year) ? `Press start. You will hear each opening for ${S.clipMs / 1000} seconds, one at a time.` : `Press start. Each opening plays for ${S.clipMs / 1000} seconds, then you rank them.`;
    if (SAVE()) $("#hint").textContent = `Press start. You will hear each ${W(1)} for ${S.clipMs / 1000} seconds, then save your favourite.`;
    setBar({ skip: false }); $("#start").hidden = false;
  }

  const clearCurrent = () => document.querySelectorAll(".card.current").forEach((c) => c.classList.remove("current"));
  const pre = new Audio(); pre.preload = "auto"; pre.muted = true;
  const predecode = (k) => { const n = S.songs[k]; if (n && n.art) { const im = new Image(); im.referrerPolicy = "no-referrer"; im.src = n.art; im.decode && im.decode().catch(() => {}); } }; // next cover is ready before its card appears
  const prefetch = (k) => { const n = S.songs[k]; if (n && n.preview) { try { pre.src = n.preview; pre.load(); } catch {} } };
  let lastSkip = 0;
  function skipClip() { // click / space / right arrow while a clip plays: go to the next song
    if (S.phase !== "listen" || S.playing < 0 || Date.now() - lastSkip < 300) return;
    lastSkip = Date.now(); S.skipping = true; stopAudio();
  }
  async function listen() {
    $("#start").hidden = true; S.phase = "listen"; const year = S.year, solo = isSolo(year);
    if (S.countdown) { // 3, 2, 1
      const cd = $("#countdown"); cd.hidden = false;
      for (const n of [3, 2, 1]) { cd.innerHTML = `<span>${n}</span>`; await sleep(750); while (S.paused) await sleep(100); if (S.year !== year || S.phase !== "listen") { cd.hidden = true; return; } }
      cd.hidden = true;
    }
    $("#grid").classList.add("listening"); setBar({ skip: true });
    for (let i = 0; i < S.songs.length; i++) {
      if (solo) { // one card at a time: the old one goes, a beat of empty space, the next fades in
        const old = document.querySelector(".card.current"); if (old && !S.calm) { old.classList.add("leaving"); await sleep(200); }
        clearCurrent(); document.querySelectorAll(".card.leaving").forEach((c) => c.classList.remove("leaving")); await sleep(S.calm ? 0 : 60);
        if (S.year !== year || S.phase !== "listen") return;
        document.querySelector(`.card[data-i="${i}"]`).classList.add("current"); fit();
      }
      $("#hint").textContent = `Listening ${i + 1} / ${S.songs.length} · click anywhere to skip` + (S.songs[i].preview ? "" : S.songs[i].yt ? " · via YouTube" : "");
      prefetch(i + 1); predecode(i + 1);
      const playing = play(i, S.clipMs, false); preloadYT(S.songs[i + 1]); if (S.songs[i + 1]) measureLoudness(S.songs[i + 1]);
      const ok = await playing;
      if (S.year !== year || S.phase !== "listen") return;
      if (!ok) { if (S.skipping) { S.skipping = false; continue; } return; }
    }
    startRanking();
  }
  function startRanking() {
    if (SAVE()) return startPicking();
    stopAudio(); clearCurrent(); S.phase = "rank"; S.order = [];
    $("#grid").classList.remove("listening"); $("#grid").classList.add("ranking");
    document.querySelectorAll("#grid .card").forEach((c, k) => c.style.setProperty("--k", k));
    setBar({ lock: true }); refreshRanks(); refit();
  }

  // ---------- "Save one song" mode: pick your favourite, see what everyone picked ----------
  function startPicking() {
    stopAudio(); clearCurrent(); S.phase = "pick"; S.choice = -1;
    { const ys = YRS(), k = ys.indexOf(S.year); if (k >= 0 && k < ys.length - 1) setTimeout(() => warmYear(ys[k + 1]), 400); } // get the next year ready while this one is picked
    $("#grid").classList.remove("listening"); $("#grid").classList.add("ranking", "picking");
    document.querySelectorAll("#grid .card").forEach((c, k) => c.style.setProperty("--k", k));
    setBar({}); refreshPick(); refit();
  }
  function refreshPick() {
    document.querySelectorAll("#grid .card").forEach((c) => { const on = +c.dataset.i === S.choice; c.classList.toggle("ranked", on); c.querySelector(".rank").textContent = on ? "♥" : ""; });
    const s = S.songs[S.choice];
    $("#lock").disabled = !s; $("#lock").textContent = s ? `Save “${s.title}”` : "Pick a song";
    $("#hint").textContent = "Which one would you save? Press Save on your favourite. Tap ▶ to hear the full 30 seconds.";
  }
  async function savePick() {
    const s = S.songs[S.choice]; if (S.phase !== "pick" || !s) return;
    stopAudio(); S.phase = "saving"; $("#hint").textContent = "Saving your pick…";
    let res;
    try {
      const r = await fetch("/api/vote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ year: S.year, id: s.id, ids: S.songs.map((x) => x.id), voter: YID(), name: S.name }) });
      res = await r.json(); if (!r.ok) throw new Error(res.error || "request failed");
    } catch (e) { toast("Could not save: " + e.message); S.phase = "pick"; refreshPick(); return; }
    S.picks[S.year] = { id: s.id, ids: S.songs.map((x) => x.id), at: new Date().toISOString().slice(0, 10) }; store.set(KK("aos-picks"), S.picks);
    showVotes(res, s.id, false);
  }
  function showVotes(res, pickedId, saved) {
    stopAudio(); S.phase = "votes";
    const g = $("#grid"); g.className = "grid reveal-mode votes" + (S.songs.length > 10 ? " twelve" : "");
    const counts = res.counts || {}, total = res.total || 0, idx = Object.fromEntries(S.songs.map((s, i) => [s.id, i])); // shares of every vote for the year, so the 10- and 12-song games show the same %
    const order = [...S.songs].sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0));
    order.forEach((s, k) => {
      const c = g.querySelector(`.card[data-i="${idx[s.id]}"]`), n = counts[s.id] || 0, pct = total ? (100 * n) / total : 0;
      c.classList.toggle("exact", s.id === pickedId); c.classList.remove("ranked");
      const art = c.querySelector(".art"); art.querySelector(".tag")?.remove(); art.querySelector(".pct")?.remove();
      art.insertAdjacentHTML("beforeend", `<div class="pct" data-p="${pct}">0%</div>` + (s.id === pickedId ? `<div class="tag hit">Your pick</div>` : ""));
      c.querySelector(".reveal").innerHTML = `<div class="plat">${n} ${n === 1 ? "vote" : "votes"} · #${k + 1}</div>`;
      g.append(c); // most picked first
    });
    const mine = S.songs[idx[pickedId]], mp = total ? Math.round((100 * (counts[pickedId] || 0)) / total) : 0;
    $("#hint").innerHTML = `<span class="scoreline"><span>GLOBAL RANKINGS · ${total} ${total === 1 ? "player" : "players"}${mine ? ` · ${mp}% saved “${esc(mine.title)}” like you` : ""}${saved ? ` · your pick from ${esc(S.picks[S.year].at)}` : ""}</span></span><span class="tapnext">Click anywhere outside the cards for the next year</span>`;
    setBar({ again: true, next: true }); $("#again").textContent = "Change my pick"; refit();
    const fmtP = (v) => (Math.round(v * 10) / 10) + "%";
    const cards = [...g.querySelectorAll(".card")], step = S.calm ? 0 : 110;
    cards.forEach((c, k) => setTimeout(() => { c.classList.add("shown"); const p = c.querySelector(".pct"); if (p) countUp(p, Math.round(+p.dataset.p * 10), 900, (v) => fmtP(v / 10)); }, 200 + k * step));
    autoplayTop(idx[order[0].id]);
  }
  async function autoplayTop(i) { // the most saved song of the year starts playing on its own
    const year = S.year, s = S.songs[i]; if (!s) return;
    if (!s.preview && !s.yt) { const hit = await lookup(s); if (hit) { s.preview = hit.preview; s.yt = hit.yt || s.yt; if (s.yt && !s.preview && !s.start) s.start = 12; } }
    await sleep(S.calm ? 100 : 600);
    if (S.phase === "votes" && S.year === year && S.playing < 0) play(i, FULL_MS, true);
  }
  async function showPicked(year) { // a year you already picked: straight to the current percentages
    const p = S.picks[year], byId = Object.fromEntries(AOS.list(year).map((x) => [x.id, x]));
    if (!p || !p.ids.every((id) => byId[id])) return openYear(year);
    stopAudio(); S.paused = false; closeModal(true); S.year = year; S.order = [];
    S.songs = p.ids.map((id) => byId[id]); S.songs.forEach((x) => { if (x.cover) x.art = x.cover; });
    show("game"); $("#year").textContent = L(year); $("#start").hidden = true; setBar({});
    // results layout from the start (cards stay invisible until they flip in), sized right away, so nothing shows at the wrong size while the votes load
    $("#grid").className = "grid reveal-mode votes" + (S.songs.length > 10 ? " twelve" : ""); $("#grid").innerHTML = S.songs.map(cardHTML).join(""); $("#hint").textContent = "Loading results…"; refit();
    let res = { counts: {}, total: 0 };
    try { const r = await fetch("/api/votes?year=" + year); if (r.ok) res = await r.json(); } catch {}
    if (S.year !== year) return;
    showVotes(res, p.id, true);
    S.songs.forEach((x) => lookup(x).then((hit) => { if (S.year === year && hit) { x.preview = hit.preview; x.yt = hit.yt || x.yt; if (x.yt && !x.preview && !x.start) x.start = 12; } }));
  }

  // ---------- after "Save one song": recap and Ultimate Last One (keep one of two until one song is left) ----------
  const ULT_YEARS = () => (ED() ? AOS.edYears || [] : AOS.songYears && AOS.songYears.length ? AOS.songYears : AOS.years);
  const pickedSong = (y) => { const p = S.picks[y]; return p && AOS.list(y).find((x) => x.id === p.id); };
  const allPicked = () => ULT_YEARS().every((y) => pickedSong(y));
  const songById = (id) => { for (const y of ULT_YEARS()) { const s = AOS.list(y).find((x) => x.id === id); if (s) return s; } return null; };
  function ultScreen(html) { stopAudio(); closeModal(true); $("#ult").classList.remove("final", "recap", "results"); $("#grid").innerHTML = ""; S.songs = []; S.year = null; show("ult"); $("#ult").innerHTML = html; fitPage(); }
  function renderDone(fresh) {
    S.phase = "done";
    ultScreen(`<div class="ult-head"><h2 class="ult-title">${fresh ? "Every year saved!" : "Ultimate Last One"}</h2>
      <p class="ult-sub">You saved one ${W(1)} from each of the ${ULT_YEARS().length} years.</p></div>
      <nav class="main-menu ult-menu">
        <button class="mm" data-u="recap"><i>☰</i><span>Recap<small>The song you saved from every year</small></span></button>
        <button class="mm primary" data-u="start"><i>♛</i><span>Ultimate Last One<small>Keep one of two until only your best song is left</small></span></button>
        ${lastRun() ? `<button class="mm" data-u="results"><i>★</i><span>Your results<small>Your top songs, share them, see who you match with</small></span></button>` : ""}
        <button class="mm" data-u="menu"><i>⌂</i><span>Return to menu<small>Back to the main menu</small></span></button>
      </nav>`);
    if (fresh && !S.calm) confetti(90);
  }
  function renderRecap() {
    S.phase = "recap";
    const tiles = ULT_YEARS().map((y) => { const s = pickedSong(y); if (!s) return "";
      return `<div class="recap-tile listenable" data-listen="${esc(s.id)}" role="button" tabindex="0" title="Listen to this song"><div class="ry">${L(y)}</div><div class="rart"><img src="${esc(s.cover || s.mal || "")}" alt="" referrerpolicy="no-referrer" decoding="async"></div><b>${esc(s.title)}</b><span>${esc(s.artist)}</span><small>${esc(s.anime)}</small></div>`; }).join("");
    ultScreen(`<header class="screen-head"><button class="btn ghost" data-u="menu">← Back</button><h2 class="screen-title">Your saved songs</h2><span class="screen-sub"></span></header>
      <p class="listen-hint">Tap a song to listen to it on Apple Music, Spotify or YouTube.</p>
      <div class="recap-grid">${tiles}</div>`);
    $("#ult").classList.add("recap"); fitPage();
  }
  // ---------- "Listen" pop-up: links to the song on Spotify (when we know the track), Apple Music and YouTube ----------
  const SEARCH = { sp: (t) => "https://open.spotify.com/search/" + encodeURIComponent(t), am: (t) => "https://music.apple.com/us/search?term=" + encodeURIComponent(t), yt: (t) => "https://www.youtube.com/results?search_query=" + encodeURIComponent(t) };
  // round icons for the "Listen" pop-up
  const ICON = {
    am: `<svg viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="amRing" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fd6a5e"/><stop offset=".5" stop-color="#e94fb6"/><stop offset="1" stop-color="#3ab5f5"/></linearGradient><linearGradient id="amNote" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fb5c74"/><stop offset=".55" stop-color="#c35bd8"/><stop offset="1" stop-color="#7a5cf5"/></linearGradient></defs><circle cx="32" cy="32" r="30" fill="#fff"/><circle cx="32" cy="32" r="28.4" fill="none" stroke="url(#amRing)" stroke-width="3.2"/><path fill="url(#amNote)" d="M43.5 14.5v22.6a5.6 5.6 0 1 1-3.2-5.05V22.3l-14.6 3.2v15.4a5.6 5.6 0 1 1-3.2-5.05V19.2z"/></svg>`,
    sp: `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#1ed760"/><g fill="none" stroke="#fff" stroke-linecap="round"><path d="M16.5 24.5c10.5-3.4 22.6-2.6 31.5 2.4" stroke-width="5"/><path d="M18.5 33.2c8.8-2.7 18.7-2 26.4 2.2" stroke-width="4.2"/><path d="M20.5 41.2c7-2.1 14.6-1.6 20.6 1.7" stroke-width="3.5"/></g></svg>`,
    yt: `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#ff0000"/><circle cx="32" cy="32" r="16" fill="none" stroke="#fff" stroke-width="2.6"/><path fill="#fff" d="M28 24.2v15.6L41 32z"/></svg>`,
  };
  function listenLinks(s) {
    const term = `${s.title} ${s.artist}`, spId = (window.SONG_LINKS || {})[s.id];
    const pin = s.itunes && (String(s.itunes).match(/[?&]i=(\d+)/)?.[1] || String(s.itunes).match(/(\d{6,})(?!.*\d{6,})/)?.[1]);
    const ytId = s.yt || s.ytv;
    const link = (cls, href, label, extra = "") => `<a class="listen-btn ${cls}" href="${esc(href)}" target="_blank" rel="noopener" aria-label="Listen on ${label}" title="${label}"${extra}>${ICON[cls]}</a>`;
    openModal(`<div class="listen-head"><img src="${esc(s.cover || s.mal || "")}" alt="" referrerpolicy="no-referrer"><div><h2 id="modalTitle">${esc(s.title)}</h2><p class="sub">${esc(s.artist)} · ${esc(s.anime)} · ${L(s.year)}</p></div></div>
      <div class="listen-links">
        ${link("am", pin ? "https://music.apple.com/us/song/" + pin : SEARCH.am(term), "Apple Music", pin ? "" : ' data-am-search="1"')}
        ${spId ? link("sp", "https://open.spotify.com/track/" + spId, "Spotify") : ""}
        ${link("yt", ytId ? "https://www.youtube.com/watch?v=" + ytId : SEARCH.yt(term), "YouTube")}
      </div>${spId ? "" : `<p class="listen-note">Not on Spotify.</p>`}`);
    if (!pin) appleLink(s).then((url) => { const a = document.querySelector("#modalBody [data-am-search]"); if (url && a) { a.href = url; a.removeAttribute("data-am-search"); } });
  }
  // find the exact Apple Music track: the one whose 30-second clip the game plays, else a close title + artist match
  const amCache = {};
  async function appleLink(s) {
    if (s.id in amCache) return amCache[s.id];
    const tr = ((window.GAME_DATA || {}).tracks || {})[s.id] || {};
    const clip = String(s.preview || tr.preview || "").split("/").pop();
    const n = (x) => String(x || "").toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "");
    let found = null;
    for (const cc of ["US", "JP"]) {
      for (const term of [`${s.artist} ${s.title}`, s.q].filter(Boolean)) {
        try {
          const j = await (await fetch("https://itunes.apple.com/search?" + new URLSearchParams({ term, media: "music", entity: "song", country: cc, limit: "15" }), { signal: AbortSignal.timeout(8000) })).json();
          const R = j.results || [];
          const hit = (clip && R.find((r) => String(r.previewUrl || "").endsWith(clip))) || R.find((r) => n(r.trackName).includes(n(s.title)) && (n(r.artistName).includes(n(s.artist).slice(0, 5)) || n(s.artist).includes(n(r.artistName).slice(0, 5))));
          if (hit) { found = hit.trackViewUrl.replace(/[?&]uo=\d+/, ""); break; }
        } catch {}
      }
      if (found) break;
    }
    return (amCache[s.id] = found);
  }
  // U: { round, cur: song ids still to play this round, next: winners so far, champ }
  // A proper bracket: if the number of songs isn't 16, 32…, an opening round first cuts it down to one of those, and the songs drawn
  // for a bye skip only that round. After that every round halves cleanly, so the round a song goes out in fixes its place:
  // 2nd, 3rd (both semi-finalists), 5th (all four quarter-finalists) and so on, with no song moving up just because it skipped a duel.
  function ultNew() {
    const ids = shuffle(ULT_YEARS().map((y) => pickedSong(y)).filter(Boolean).map((s) => s.id));
    let P = 1; while (P * 2 <= ids.length) P *= 2;
    const byes = ids.length === P ? 0 : 2 * P - ids.length; // songs that skip the opening round
    const U = { round: 1, cur: ids.slice(byes), next: ids.slice(0, byes), champ: null, out: [], opening: byes > 0 };
    U.after = U.next.length + U.cur.length / 2; // songs still in after this round
    store.set(KK("aos-ult"), U); return U;
  }
  const roundName = (U) => U.round === 1 && U.opening ? "Opening round" : ({ 1: "Final", 2: "Semi-finals", 4: "Quarter-finals", 8: "Round of 16", 16: "Round of 32" })[U.after] || `Round ${U.round}`;
  // menu button: a run in progress carries on, a finished one shows its results, otherwise a new run starts
  function ultOpen() { const U = store.get(KK("aos-ult"), null); if (lastRun() && !(U && !U.champ)) return renderResults(); ultStart(false); }
  function ultStart(again) {
    let U = store.get(KK("aos-ult"), null);
    const ok = U && !U.champ && [...U.cur, ...U.next].every((id) => songById(id));
    if (again || !ok) U = ultNew();
    S.ult = U; ultStep();
  }
  function ultStep() {
    const U = S.ult;
    if (U.cur.length === 1) U.next.push(U.cur.shift()); // odd one out: straight through to the next round
    if (!U.cur.length) {
      if (U.next.length <= 1) { U.champ = U.next[0] || null; store.set(KK("aos-ult"), U); store.set(KK("aos-ult-last"), { champ: U.champ, out: U.out || [], at: Date.now() }); return ultChampion(); }
      U.round++; U.cur = shuffle(U.next); U.next = []; if (U.after != null) U.after = Math.floor(U.cur.length / 2);
    }
    store.set(KK("aos-ult"), U); ultDuel();
  }
  function ultDuel() {
    const U = S.ult, a = songById(U.cur[0]), b = songById(U.cur[1]), left = U.cur.length + U.next.length;
    S.phase = "duel";
    const fin = left === 2; // the last duel: decides the champion
    ultScreen(`<div class="ult-head${fin ? " final" : ""}"><h2 class="ult-title">Ultimate Last One</h2>
        <p class="ult-sub">${fin ? `<span class="final-tag">★ Final Round ★</span>` : `${U.after != null ? roundName(U) : "Round " + U.round} · ${left} left standing`}</p><p class="ult-hint">Press ♥ Save on the one you want to keep · click a card or press <kbd>←</kbd> <kbd>→</kbd> to listen</p></div>
      <div class="duel${fin ? " final" : ""}">${[a, b].map((s, i) => `<div class="side" data-side="${i}"><div class="dyear">${L(s.year)}</div>${cardHTML(s, i)}</div>`).join(`<div class="vs">VS</div>`)}</div>
      <div class="ult-actions"><button class="btn ghost" data-u="restart">Start over</button><button class="btn ghost" data-u="menu">Main menu</button></div>`);
    $("#ult").classList.toggle("final", fin);
    S.songs = [a, b]; S.songs.forEach((s) => { if (s.cover) s.art = s.cover; });
    document.querySelectorAll("#ult .card").forEach((c, i) => { const im = c.querySelector(".art img"); if (!im && S.songs[i].art) c.outerHTML = cardHTML(S.songs[i], i); });
    S.songs.forEach((s) => { if (s.preview || s.yt) return; lookup(s).then((hit) => { if (hit) { s.preview = hit.preview; s.yt = hit.yt || s.yt; if (s.yt && !s.preview && !s.start) s.start = 12; } }); });
  }
  function ultChoose(i) {
    if (S.phase !== "duel") return;
    const U = S.ult, win = U.cur[i]; S.phase = "duel-anim"; stopAudio();
    const sides = document.querySelectorAll("#ult .side"); sides.forEach((x, k) => x.classList.add(k === i ? "keep" : "out"));
    (U.out ||= []).push({ id: U.cur[1 - i], round: U.round, left: U.cur.length + U.next.length, place: U.after != null ? U.after + 1 : undefined }); // who went out, and when: gives the final ranking
    U.next.push(win); U.cur.splice(0, 2); store.set(KK("aos-ult"), U);
    setTimeout(ultStep, S.calm ? 150 : 650);
  }
  async function ultChampion() {
    const s = songById(S.ult.champ); if (!s) return renderDone();
    S.phase = "champ"; if (s.cover) s.art = s.cover;
    ultScreen(`<div class="ult-head"><h2 class="ult-title">Ultimate Last One</h2><p class="ult-sub">Your last one standing · ${L(s.year)}</p></div>
      <div class="champ">${cardHTML(s, 0)}</div>
      <h3 class="ult-title small">Global ultimate rankings</h3><p class="ult-sub" id="ultTotal">Loading…</p><ol class="ult-rank" id="ultRank"></ol>
      <div class="ult-actions"><button class="btn primary" data-u="results">Your results &amp; share →</button><button class="btn ghost" data-u="matches">Who you match with</button><button class="btn ghost" data-u="restart">Play again</button><button class="btn ghost" data-u="menu">Main menu</button></div>`);
    S.songs = [s]; lookup(s).then((hit) => { if (hit) { s.preview = hit.preview; s.yt = hit.yt || s.yt; if (s.yt && !s.preview && !s.start) s.start = 12; }
      if (S.phase === "champ" && S.playing < 0 && (s.preview || s.yt)) play(0, FULL_MS, true); }); // your champion plays straight away
    if (!S.calm) confetti(120);
    let res = { counts: {}, total: 0, runs: 0 };
    try { const r = await fetch("/api/ultimate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: s.id, year: s.year, voter: VID(), name: S.name }) }); if (r.ok) res = await r.json(); } catch {}
    { const c = {}; let t = 0; for (const [id, n] of Object.entries(res.counts || {})) if (songById(id)) { c[id] = n; t += n; } res = { counts: c, total: t, runs: t }; } // only this kind's songs (openings or endings)
    if (S.phase !== "champ") return;
    const rows = Object.entries(res.counts || {}).map(([id, n]) => ({ s: songById(id), n })).filter((x) => x.s).sort((a, b) => b.n - a.n).slice(0, 10), tot = res.total || 0;
    $("#ultTotal").textContent = `${(res.runs || tot).toLocaleString("en-US")} completed · ${tot.toLocaleString("en-US")} ${tot === 1 ? "player" : "players"}`;
    $("#ultRank").innerHTML = rows.map(({ s: x, n }, k) => `<li class="${x.id === s.id ? "mine" : ""}"><b>#${k + 1}</b><img src="${esc(x.cover || x.mal || "")}" alt="" referrerpolicy="no-referrer"><span><em>${esc(x.title)}</em><small>${esc(x.artist)} · ${esc(x.anime)} · ${L(x.year)}</small></span><i>${tot ? Math.round((1000 * n) / tot) / 10 : 0}%</i></li>`).join("") || "<li>No results yet.</li>";
  }
  // ---------- after Ultimate Last One: your results (and sharing them), then who your picks match ----------
  const lastRun = () => { const R = store.get(KK("aos-ult-last"), null); return R && songById(R.champ) ? R : null; };
  function finalOrder() { // champion first, then the songs that lasted longest
    const R = lastRun(); if (!R) return [];
    const out = (R.out || []).slice().reverse().map((o, k) => ({ s: songById(o.id), round: o.round, place: o.place || k + 2 })).filter((x) => x.s); // runs from before the bracket: place by order
    return [{ s: songById(R.champ), round: null, place: 1 }, ...out];
  }
  const medal = (k) => ["gold", "silver", "bronze", "bronze"][k] || "";
  const placeName = (k) => ["Champion", "Runner-up", "Semi-final", "Semi-final"][k] || `#${k + 1}`;
  const stage = (place) => ({ 2: "Runner-up", 3: "Semi-finalist", 5: "Quarter-finalist", 9: "Round of 16" })[place] || "";
  function renderResults() {
    const list = finalOrder(); if (!list.length) return renderDone();
    S.phase = "results";
    const podium = list.slice(0, 3).map(({ s }, k) => `<div class="pod ${medal(k)}${k === 0 ? " first" : ""} listenable" data-listen="${esc(s.id)}" role="button" tabindex="0" title="Listen to this song"><div class="pplace">${k === 0 ? "♛ " : ""}${placeName(k)}</div><div class="part"><img src="${esc(s.cover || s.mal || "")}" alt="" referrerpolicy="no-referrer"></div><b>${esc(s.title)}</b><span>${esc(s.artist)}</span><small>${esc(s.anime)} · ${L(s.year)}</small></div>`).join("");
    const bracket = list.some((x) => x.place !== list.indexOf(x) + 1); // new runs: shared places, show down to the quarter-finals (the top 8)
    const rest = (bracket ? list.slice(3).filter((x) => x.place <= 5) : list.slice(3, 10)).map(({ s, round, place }, k) => `<li class="listenable" data-listen="${esc(s.id)}" role="button" tabindex="0" title="Listen to this song"><b>#${bracket ? place : k + 4}</b><img src="${esc(s.cover || s.mal || "")}" alt="" referrerpolicy="no-referrer"><span><em>${esc(s.title)}</em><small>${esc(s.artist)} · ${esc(s.anime)} · ${L(s.year)}</small></span><i>${bracket ? stage(place) : `out in round ${round}`}</i></li>`).join("");
    ultScreen(`<div class="ult-head"><h2 class="ult-title">Your results</h2><p class="ult-sub">Ultimate Last One · ${list.length} songs</p></div>
      <p class="listen-hint">Tap a song to listen to it on Apple Music, Spotify or YouTube.</p>
      <div class="res-cols"><div class="res-l"><div class="podium">${podium}</div></div><div class="res-r">
      ${rest ? `<h3 class="ult-title small">${bracket ? "The rest of your top 8" : "Also made it far"}</h3><ol class="ult-rank">${rest}</ol>` : ""}
      <div class="share-box name-box"><p>Your name</p><small>Optional. Shown to other players on "Who you match with" instead of "Anonymous player".</small>
        <form class="name-form" data-u-form="name"><input id="endName" type="text" maxlength="30" placeholder="Anonymous" value="${esc(S.name)}" autocomplete="nickname"><button class="btn primary" type="submit">Save name</button></form></div>
      <div class="share-box"><p>Share your results</p><div class="ult-actions">
        <button class="btn primary" data-u="share">Share image</button></div></div>
      <div class="ult-actions"><button class="btn primary" data-u="matches">Who you match with →</button><button class="btn ghost" data-u="restart">Play again</button><button class="btn ghost" data-u="menu">Main menu</button></div></div></div>`);
    $("#ult").classList.add("results"); fitPage();
  }
  const siteUrl = () => location.origin + location.pathname.replace(/index\.html$/, "");
  function resultsText() {
    const l = finalOrder();
    return [`My BakaBeats Ultimate Last One ♛${ED() ? " (endings)" : ""}`, ...l.slice(0, 5).map(({ s, place }, k) => `${k === 0 ? "♛" : "#" + place} ${s.title} – ${s.artist} (${s.anime}, ${L(s.year)})`), `Play: ${siteUrl()}`].join("\n");
  }
  const loadImg = (src) => new Promise((ok) => { if (!src) return ok(null); const i = new Image(); i.crossOrigin = "anonymous"; i.referrerPolicy = "no-referrer";
    i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src + (src.includes("?") ? "&" : "?") + "share=1"; }); // separate URL: a copy cached without CORS would block the canvas
  async function resultsImage() {
    const l = finalOrder().slice(0, 5), W = 1080, H = 1350, c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d");
    try { await document.fonts.load('60px "Bebas Neue"'); await document.fonts.load('600 30px Inter'); } catch {}
    const imgs = await Promise.all(l.map(({ s }) => loadImg(s.cover || s.mal)));
    const bg = x.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, "#0c2440"); bg.addColorStop(1, "#040b16"); x.fillStyle = bg; x.fillRect(0, 0, W, H);
    const glow = x.createRadialGradient(W / 2, 470, 40, W / 2, 470, 520); glow.addColorStop(0, "rgba(255,200,80,.28)"); glow.addColorStop(1, "rgba(255,200,80,0)"); x.fillStyle = glow; x.fillRect(0, 0, W, H);
    const cover = (img, X, Y, S) => { x.save(); x.beginPath(); x.roundRect(X, Y, S, S, S * 0.06); x.clip(); x.fillStyle = "#000"; x.fillRect(X, Y, S, S);
      if (img) { const r = Math.max(S / img.width, S / img.height), w = img.width * r, h = img.height * r; x.drawImage(img, X + (S - w) / 2, Y + (S - h) / 2, w, h); } x.restore(); };
    const fit = (t, max, font) => { x.font = font; let s = t; while (x.measureText(s).width > max && s.length > 3) s = s.slice(0, -2) + "…"; return s; };
    x.textAlign = "center"; x.fillStyle = "#ffd75e"; x.font = '96px "Bebas Neue", Impact, sans-serif'; x.fillText("ULTIMATE LAST ONE", W / 2, 120);
    x.fillStyle = "#cfe6ff"; x.font = '34px "Bebas Neue", Impact, sans-serif'; x.fillText(ED() ? "MY BAKABEATS ENDING CHAMPION" : "MY BAKABEATS CHAMPION", W / 2, 168);
    const S0 = 440, X0 = (W - S0) / 2, Y0 = 200; x.shadowColor = "rgba(255,200,80,.7)"; x.shadowBlur = 50; x.fillStyle = "#ffd75e"; x.beginPath(); x.roundRect(X0 - 8, Y0 - 8, S0 + 16, S0 + 16, 34); x.fill(); x.shadowBlur = 0; cover(imgs[0], X0, Y0, S0);
    const c0 = l[0].s; x.fillStyle = "#fff"; x.font = '600 46px Inter, sans-serif'; x.fillText(fit(c0.title, 960, x.font), W / 2, Y0 + S0 + 70);
    x.fillStyle = "#a9d6ff"; x.font = '30px Inter, sans-serif'; x.fillText(fit(`${c0.artist} · ${c0.anime} · ${L(c0.year)}`, 980, x.font), W / 2, Y0 + S0 + 114);
    const rowY = Y0 + S0 + 160, rh = 104;
    l.slice(1).forEach(({ s }, k) => { const Y = rowY + k * rh, X = 90; x.textAlign = "left";
      x.fillStyle = "rgba(255,255,255,.05)"; x.beginPath(); x.roundRect(X - 20, Y - 8, W - 2 * X + 40, rh - 12, 18); x.fill();
      x.fillStyle = ["#e6ecf5", "#e0a96d", "#e0a96d", "#9fb4cc"][k]; x.font = '52px "Bebas Neue", Impact, sans-serif'; x.fillText("#" + l[k + 1].place, X, Y + 60);
      cover(imgs[k + 1], X + 80, Y, 80);
      x.fillStyle = "#fff"; x.font = '600 32px Inter, sans-serif'; x.fillText(fit(s.title, 680, x.font), X + 184, Y + 36);
      x.fillStyle = "#9fc3e6"; x.font = '24px Inter, sans-serif'; x.fillText(fit(`${s.artist} · ${s.anime} · ${L(s.year)}`, 680, x.font), X + 184, Y + 72); });
    x.textAlign = "center"; x.fillStyle = "#6f8db0"; x.font = '28px "Bebas Neue", Impact, sans-serif'; x.fillText(siteUrl().replace(/^https?:\/\//, "").replace(/\/$/, ""), W / 2, H - 40);
    return new Promise((ok) => c.toBlob(ok, "image/png"));
  }
  async function shareResults(btn, download) {
    const label = btn.textContent; btn.textContent = "Making image…"; btn.disabled = true;
    try {
      const blob = await resultsImage(); if (!blob) throw new Error("no image");
      const file = new File([blob], "bakabeats-ultimate.png", { type: "image/png" });
      if (!download && navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file], text: resultsText() }); } catch {} }
      else { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = file.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); if (!download) toast("Sharing isn't available here, so the image was downloaded."); }
    } catch { toast("Could not make the image."); }
    btn.textContent = label; btn.disabled = false;
  }
  async function renderMatches() {
    S.phase = "matches";
    ultScreen(`<header class="screen-head"><button class="btn ghost" data-u="${lastRun() ? "results" : "done"}">← Back</button><h2 class="screen-title">Who you match with</h2><span class="screen-sub">Save one song picks</span></header>
      <div class="match-stats" id="crowd"></div><ol class="match-list" id="matchList"><li class="empty">Comparing your picks…</li></ol>
      <p class="match-note">${S.name ? `Other players see you as <b>${esc(S.name)}</b>.` : "Add your name on Your results (or in Settings) so other players can see who they match with."}</p>
      <div class="ult-actions"><button class="btn ghost" data-u="menu">Main menu</button></div>`); // "← Back" at the top already returns to your results
    const mine = Object.fromEntries(ULT_YEARS().map((y) => [y, pickedSong(y)]).filter(([, s]) => s).map(([y, s]) => [y, s.id]));
    const [all, m] = await Promise.all([fetch("/api/votes").then((r) => r.json()).catch(() => null), fetch("/api/matches?voter=" + encodeURIComponent(YID())).then((r) => r.json()).catch(() => null)]);
    if (S.phase !== "matches") return;
    // how often you agreed with the crowd (the most saved song of each year)
    let fav = 0, yrs = 0; const odd = [];
    for (const [y, id] of Object.entries(mine)) { const t = all && all.years && all.years[y]; if (!t || !t.total) continue; yrs++;
      const c = t.counts || {}, top = Object.keys(c).sort((a, b) => c[b] - c[a])[0]; if (top === id) fav++; else if ((c[id] || 0) / t.total <= 0.1) odd.push(+y); }
    $("#crowd").innerHTML = yrs ? `<div class="stat"><b>${fav}/${yrs}</b><small>Years you picked the crowd favourite</small></div><div class="stat"><b>${odd.length}</b><small>Picks fewer than 1 in 10 players made</small></div>` : "";
    const rows = (m && m.matches) || [];
    $("#matchList").innerHTML = rows.length ? rows.map((r, k) => { const pct = r.common ? Math.round((100 * r.same) / r.common) : 0;
      const songs = (r.songs || []).map((id) => { const y = Object.keys(mine).find((yy) => mine[yy] === id); return y ? songById(id) : null; }).filter(Boolean);
      return `<li><b class="mrank">#${k + 1}</b><div class="mbody"><div class="mtop"><em>${esc(r.name || "Anonymous player")}</em>${r.champ && lastRun() && r.champ === lastRun().champ ? `<span class="badge">♛ Same champion</span>` : ""}<i>${pct}%</i></div>
        <div class="mbar"><span style="width:${pct}%"></span></div><small>Same song in ${r.same} of ${r.common} years</small>
        <div class="mchips">${songs.slice(0, 6).map((s) => `<span title="${esc(s.anime)}">${esc(s.title)} <u>${L(s.year)}</u></span>`).join("")}${songs.length > 6 ? `<span>+${songs.length - 6} more</span>` : ""}</div></div></li>`; }).join("")
      : `<li class="empty">No one to compare with yet. Share the game, and once other players save their songs you'll see who matches you best.</li>`;
  }
  async function saveEndName(form) {
    const inp = form.querySelector("input"), btn = form.querySelector("button"), n = inp.value.trim().slice(0, 30);
    S.name = n; store.set("aos-name", n); btn.disabled = true; btn.textContent = "Saving…";
    try { const r = await fetch("/api/name", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ voter: S.voter, name: n }) }); if (!r.ok) throw 0; for (const x of ["-ed", "-12", "-ed-12"]) fetch("/api/name", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ voter: S.voter + x, name: n }) }).catch(() => {}); btn.textContent = n ? "Saved ✓" : "Removed ✓"; }
    catch { btn.textContent = "Save name"; toast("Could not save your name right now."); }
    btn.disabled = false; setTimeout(() => { if (btn.isConnected) btn.textContent = "Save name"; }, 2200);
  }
  $("#ult").addEventListener("keydown", (e) => { const ls = (e.key === "Enter" || e.key === " ") && e.target.closest("[data-listen]"); if (ls) { e.preventDefault(); ls.click(); } });
  $("#ult").addEventListener("submit", (e) => { const f = e.target.closest("[data-u-form=name]"); if (f) { e.preventDefault(); saveEndName(f); } });
  $("#ult").addEventListener("click", (e) => {
    const u = e.target.closest("[data-u]");
    const ls = !u && e.target.closest("[data-listen]"); if (ls) { const s = songById(ls.dataset.listen); if (s) listenLinks(s); return; }
    if (u) { const a = u.dataset.u; if (a === "recap") return renderRecap(); if (a === "start") return ultStart(false); if (a === "restart") return ultStart(true); if (a === "done") return renderDone(); if (a === "menu") return renderTitle(); if (a === "results") return renderResults(); if (a === "matches") return renderMatches(); if (a === "share") return shareResults(u); }
    const card = e.target.closest(".card"); if (!card) return; const i = +card.dataset.i;
    if (e.target.closest(".play")) { if (S.playing === i) return stopAudio(); return void play(i, FULL_MS, true); }
    if (S.phase === "duel" && e.target.closest(".savebtn")) return ultChoose(i); // only the Save button keeps a song, so a stray click can't pick one
    if (S.phase === "duel" && !e.target.closest("a")) { if (S.playing === i) return stopAudio(); play(i, FULL_MS, true); } // anywhere else on the card: listen
  });
  document.addEventListener("keydown", (e) => { if (S.phase === "duel" && $("#modal").hidden && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); const i = e.key === "ArrowLeft" ? 0 : 1; if (S.playing === i) stopAudio(); else play(i, FULL_MS, true); } }); // arrows listen; only ♥ Save keeps a song

  function refreshRanks() {
    S.songs.forEach((s, i) => { const c = document.querySelector(`.card[data-i="${i}"]`); const k = S.order.indexOf(i);
      c.classList.toggle("ranked", k >= 0); c.querySelector(".rank").textContent = k >= 0 ? k + 1 : ""; });
    const n = S.songs.length, full = S.order.length === n;
    $("#lock").disabled = !full; $("#lock").textContent = full ? "Lock in ranking" : `Ranked ${S.order.length}/${n}`;
    $("#clear").hidden = S.order.length === 0;
    $("#hint").textContent = full ? "Happy with the order? Lock it in. Tap a song to take it out." : `Tap the song you think has the MOST streams first. Next is #${S.order.length + 1}. Tap ▶ to hear the full 30 seconds.`;
  }

  async function lock() {
    if (S.phase !== "rank" || S.order.length !== S.songs.length) return;
    stopAudio(); $("#lock").disabled = true; $("#hint").textContent = "Checking the real numbers…";
    let res;
    try {
      const r = await fetch("/api/rank", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ year: S.year, order: S.order.map((i) => S.songs[i].id) }) });
      res = await r.json(); if (!r.ok) throw new Error(res.error || "request failed");
    } catch (e) { toast("Could not score: " + e.message); refreshRanks(); return; }
    reveal(res);
  }
  function reveal(res, saved) {
    stopAudio(); S.phase = "reveal";
    const g = $("#grid"); g.className = "grid reveal-mode";
    const idx = Object.fromEntries(S.songs.map((s, i) => [s.id, i]));
    const worst = Math.max(...res.actual.map((r) => Math.abs(r.guess - r.rank)));
    res.actual.forEach((r) => {
      const c = g.querySelector(`.card[data-i="${idx[r.id]}"]`); const d = r.guess - r.rank, off = Math.abs(d);
      const cls = off === 0 ? "hit" : off === 1 ? "near" : off <= 3 ? "mid" : "far";
      c.classList.add("ranked"); c.classList.toggle("exact", off === 0); c.classList.toggle("miss", worst >= 2 && off === worst);
      c.querySelector(".rank").textContent = r.rank;
      c.querySelector(".reveal").innerHTML = `<div class="total" data-n="${r.total ?? ""}">${fmt(r.total)}</div>
        <div class="plat" title="YouTube ${short(r.youtube)} · Spotify ${short(r.spotify)}">YT ${short(r.youtube)} · Spotify ${short(r.spotify)}</div>
        <div class="guess ${cls}" title="You put it #${r.guess}; it is really #${r.rank}. Players put it #${r.avgGuess} on average.">${off === 0 ? "Exact!" : `You said #${r.guess} <span class="d">${d > 0 ? "▲" : "▼"}${off}</span>`}<span class="avg"> · avg #${r.avgGuess}</span></div>`;
      const art = c.querySelector(".art"); art.querySelector(".tag")?.remove();
      if (worst >= 2 && off === worst) art.insertAdjacentHTML("beforeend", `<div class="tag miss">Biggest miss</div>`);
      else if (off === 0) art.insertAdjacentHTML("beforeend", `<div class="tag hit">Exact</div>`);
      g.append(c); // appending in true order leaves the grid sorted by real streams
    });
    const near = res.actual.filter((r) => Math.abs(r.guess - r.rank) === 1).length;
    if (!saved) { // remember this result for the stats page and for coming back to this year
      S.history[S.year] = { res, ids: S.songs.map((x) => x.id), at: new Date().toISOString().slice(0, 10) };
      S.plays[S.year] = (S.plays[S.year] || 0) + 1;
      store.set("aos-history", S.history); store.set("aos-plays", S.plays);
    }
    const n = S.songs.length, missing = Object.entries(res.missing).filter(([, v]) => v).map(([k, v]) => `${k} (${v})`);
    const gr = grade(res.score), prevBest = S.scores[S.year];
    $("#hint").innerHTML = `<span class="scoreline"><span class="score-num"><span id="scoreNum">0</span><small>/100</small></span><span class="grade big ${gr}">${gr}</span>` +
      `<span>${res.exact}/${n} exact · ${near} off by one · players average ${res.avgScore}${saved ? ` · your result from ${esc(S.history[S.year].at)}` : prevBest != null && res.score > prevBest ? " · new best!" : ""}</span></span>` +
      (res.demo ? `<br><span class="demo">DEMO numbers, not real</span>` : res.asOf ? `<br><small>Counts as of ${esc(res.asOf)} · total = YouTube + Spotify` + (missing.length ? ` · no count for ${esc(missing.join(", "))}` : "") + `</small>` : "");
    if (!saved) { S.scores[S.year] = Math.max(S.scores[S.year] ?? 0, res.score); store.set("aos-rank-scores", S.scores); }
    setBar({ again: true, next: true }); refit();
    // cards flip in one by one from #1 down, numbers count up
    const cards = [...g.querySelectorAll(".card")], step = S.calm ? 0 : 130;
    cards.forEach((c, k) => setTimeout(() => { c.classList.add("shown"); const t = c.querySelector(".total"); if (t && t.dataset.n) countUp(t, +t.dataset.n, 900, fmt); }, 250 + k * step));
    countUp($("#scoreNum"), res.score, 1200 + cards.length * step * 0.6, (v) => v);
    if (res.score >= 70 && !saved) setTimeout(() => confetti(res.score >= 95 ? 260 : res.score >= 85 ? 160 : 70), 400 + cards.length * step);
  }
  // ---------- a year you already played: go straight to its results ----------
  function showSaved(year) {
    const h = S.history[year], byId = Object.fromEntries(AOS.list(year).map((x) => [x.id, x]));
    if (!h || !h.ids.every((id) => byId[id])) return openYear(year); // song list changed since: play it fresh
    stopAudio(); S.paused = false; closeModal(true); S.year = year; S.order = [];
    S.songs = h.ids.map((id) => byId[id]); S.songs.forEach((x) => { if (x.cover) x.art = x.cover; });
    show("game"); $("#year").textContent = L(year); $("#start").hidden = true;
    $("#grid").className = "grid"; $("#grid").style.width = ""; $("#grid").innerHTML = S.songs.map(cardHTML).join("");
    reveal(h.res, true);
    S.songs.forEach((x) => lookup(x).then((hit) => { if (S.year === year && hit) { x.preview = hit.preview; x.yt = hit.yt || x.yt; if (x.yt && !x.preview && !x.start) x.start = 12; } })); // so ▶ works
  }
  const openOrResults = (year) => (SAVE() ? (pickedSong(year) && !S.replay ? showPicked(year) : openYear(year)) : S.history[year] ? showSaved(year) : openYear(year));

  // ---------- stats page ----------
  function renderStats() {
    stopAudio(); closeModal(true); S.phase = "stats"; show("stats");
    if (SAVE()) return renderPickStats();
    const ys = YRS(), played = ys.filter((y) => S.history[y]);
    const songOf = (y, id) => AOS.list(y).find((x) => x.id === id) || { title: "?", anime: "" };
    if (!played.length) { $("#statsSub").textContent = ""; $("#statsBody").innerHTML = `<p class="empty">Play a year and your results show up here.</p>`; return; }
    const last = (y) => S.history[y].res, avg = (a) => Math.round(a.reduce((x, v) => x + v, 0) / a.length);
    const all = played.flatMap((y) => last(y).actual.map((r) => ({ y, r, off: Math.abs(r.guess - r.rank) })));
    const exactPct = Math.round((100 * all.filter((x) => x.off === 0).length) / all.length), nearPct = Math.round((100 * all.filter((x) => x.off <= 1).length) / all.length);
    const best = [...played].sort((a, b) => (S.scores[b] ?? 0) - (S.scores[a] ?? 0));
    const games = Object.values(S.plays).reduce((a, v) => a + v, 0);
    const decades = [2000, 2010, 2020].map((d) => { const yy = played.filter((y) => L(y) >= d && L(y) < d + 10); return [d, yy.length ? avg(yy.map((y) => S.scores[y] ?? last(y).score)) : null, yy.length]; });
    const misses = [...all].sort((a, b) => b.off - a.off || b.r.total - a.r.total).slice(0, 6);
    $("#statsSub").textContent = `${S.mode === "songs" ? "Most streamed songs" : "Most popular anime"} · ${played.length} of ${ys.length} years played`;
    $("#statsBody").innerHTML = `
      <div class="tiles">
        <div class="stat"><b>${avg(played.map((y) => S.scores[y] ?? last(y).score))}</b><small>Average best score</small></div>
        <div class="stat"><b>${games}</b><small>Games played</small></div>
        <div class="stat"><b>${exactPct}%</b><small>Songs placed exactly</small></div>
        <div class="stat"><b>${nearPct}%</b><small>Within one spot</small></div>
        <div class="stat"><b>${played.filter((y) => (S.scores[y] ?? 0) >= 95).length}</b><small>S grades</small></div>
      </div>
      <div class="stats-cols">
        <section class="panel"><h3>Every year</h3><div class="yearbars">${ys.map((y) => { const sc = S.scores[y]; return S.history[y]
          ? `<button class="yb" data-sy="${y}"><span class="yb-y">${L(y)}</span><span class="yb-bar"><i style="width:${sc}%"></i></span><span class="yb-s">${sc}</span><span class="grade ${grade(sc)}">${grade(sc)}</span></button>`
          : `<div class="yb off"><span class="yb-y">${L(y)}</span><span class="yb-bar"></span><span class="yb-s">–</span><span></span></div>`; }).join("")}</div></section>
        <div class="stack-col">
          <section class="panel"><h3>By decade</h3>${decades.map(([d, a, n]) => `<div class="dec"><span>${d}s</span><b>${a ?? "–"}</b><small>${n} played</small></div>`).join("")}</section>
          <section class="panel"><h3>Best and worst</h3>
            <div class="bw"><span>Best</span>${best.slice(0, 3).map((y) => `<button class="chip" data-sy="${y}">${L(y)} · ${S.scores[y]}</button>`).join("")}</div>
            <div class="bw"><span>Worst</span>${best.slice(-3).reverse().map((y) => `<button class="chip" data-sy="${y}">${L(y)} · ${S.scores[y]}</button>`).join("")}</div></section>
          <section class="panel"><h3>Biggest misses</h3>${misses.map(({ y, r, off }) => { const so = songOf(y, r.id); return `<button class="missrow" data-sy="${y}"><span class="mr-t">${esc(so.title)}<small>${esc(so.anime)} · ${L(y)}</small></span><span class="mr-n">you #${r.guess} → #${r.rank}<b>off by ${off}</b></span></button>`; }).join("")}</section>
        </div>
      </div>`;
  }

  async function renderPickStats() {
    const ys = YRS(), picked = ys.filter((y) => pickedSong(y));
    $("#statsSub").textContent = `Save one song · ${picked.length} of ${ys.length} years picked`;
    if (!picked.length) { $("#statsBody").innerHTML = `<p class="empty">Save a song from a year and your picks show up here.</p>`; return; }
    let all = {}; try { const r = await fetch("/api/votes"); if (r.ok) all = (await r.json()).years || {}; } catch {}
    if (S.phase !== "stats") return;
    const rows = picked.map((y) => { const p = S.picks[y], so = AOS.list(y).find((x) => x.id === p.id) || { title: "?", anime: "" }, v = all[y] || { counts: {}, total: 0 };
      const pct = v.total ? Math.round((100 * (v.counts[p.id] || 0)) / v.total) : 0, rank = 1 + Object.values(v.counts).filter((n) => n > (v.counts[p.id] || 0)).length;
      return { y, so, pct, rank, total: v.total }; });
    const top = rows.filter((r) => r.rank === 1).length, avg = Math.round(rows.reduce((a, r) => a + r.pct, 0) / rows.length);
    $("#statsBody").innerHTML = `
      <div class="tiles">
        <div class="stat"><b>${picked.length}</b><small>Years picked</small></div>
        <div class="stat"><b>${top}</b><small>Picked the crowd favourite</small></div>
        <div class="stat"><b>${avg}%</b><small>Average share of your picks</small></div>
      </div>
      <section class="panel"><h3>Your picks</h3>${rows.map((r) => `<button class="missrow" data-sy="${r.y}"><span class="mr-t">${esc(r.so.title)}<small>${esc(r.so.anime)} · ${L(r.y)}</small></span><span class="mr-n">${r.total ? `${r.pct}% of ${r.total} ${r.total === 1 ? "player" : "players"}<b>#${r.rank} most saved</b>` : "No votes yet"}</span></button>`).join("")}</section>`;
  }

  function countUp(el, to, ms, f) {
    if (!el) return; if (S.calm) { el.textContent = f(to); return; }
    const t0 = performance.now();
    const tick = (now) => { const p = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - p, 3); el.textContent = f(Math.round(to * e)); if (p < 1) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }
  function updateBar() {
    const ys = YRS(), k = ys.indexOf(S.year);
    $("#prev").style.visibility = k > 0 ? "visible" : "hidden";
    $("#next").innerHTML = k < ys.length - 1 ? `Next <span class="long">year </span>→` : SAVE() ? "Finish →" : "All years"; // phones show the short label
    $("#mute").textContent = S.muted ? "Unmute" : "Mute";
    const v = $("#vol"); v.value = Math.round(S.vol * 100); v.style.setProperty("--p", v.value + "%");
    v.parentElement.classList.toggle("muted", S.muted);
  }

  // ---------- events ----------
  $("#years").addEventListener("click", (e) => { const b = e.target.closest("[data-y]"); if (b && !b.disabled) (SAVE() ? openOrResults : openYear)(+b.dataset.y); });
  $("#toTitle").addEventListener("click", renderTitle);
  $("#yearsSummary").addEventListener("click", (e) => { if (e.target.id === "yearsReset") resetPicks(e.target); if (e.target.id === "yearsRecap") renderRecap(); if (e.target.id === "yearsUlt") renderDone(); });
  $("#menuBtn").addEventListener("click", pauseMenu);
  const mmAct = { resume: () => { const y = +$("#mainMenu [data-act=resume]").dataset.y; if (y) openYear(y); }, play: () => (SAVE() && allPicked() ? ((S.replay = true), openYear(YRS()[0])) : playFromStart()), choose: renderMenu, ult: () => ultOpen(), recap: () => renderRecap(), random: randomYear, how: () => howPanel(), settings: () => settingsPanel(), stats: renderStats };
  $("#statsBack").addEventListener("click", renderTitle);
  $("#modeSwitch").addEventListener("click", (e) => { const b = e.target.closest("[data-mode]"); if (!b || b.disabled || b.dataset.mode === S.mode) return;
    if (b.dataset.mode !== "anime" && !(AOS.songYears && AOS.songYears.length)) return toast("Most streamed songs mode is still being built.");
    S.mode = b.dataset.mode; store.set("aos-mode", S.mode); renderTitle(); });
  const kindSw = $("#kindSwitch"); if (kindSw) kindSw.addEventListener("click", (e) => { const b = e.target.closest("[data-kind]"); if (!b || b.dataset.kind === S.kind) return;
    S.kind = b.dataset.kind; store.set("aos-kind", S.kind); S.picks = loadPicks(); renderTitle(); });
  const countSw = $("#countSwitch"); if (countSw) countSw.addEventListener("click", (e) => { const b = e.target.closest("[data-count]"); if (!b || +b.dataset.count === N()) return;
    S.count = +b.dataset.count; store.set("aos-count", S.count); S.picks = loadPicks(); warmedYears.clear(); renderTitle(); });
  $("#statsBody").addEventListener("click", (e) => { const b = e.target.closest("[data-sy]"); if (b) (SAVE() ? showPicked : showSaved)(+b.dataset.sy); });
  $("#mainMenu").addEventListener("click", (e) => { const b = e.target.closest("[data-act]"); if (b) mmAct[b.dataset.act](); });
  $("#mainMenu").addEventListener("mouseover", (e) => { const b = e.target.closest(".mm"); if (b) selectMM(mmList().indexOf(b)); }); // count only the buttons that are showing, so the hovered one is the one lit
  $("#modalX").addEventListener("click", () => closeModal());
  $("#modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });
  $("#modalBody").addEventListener("click", (e) => {
    const p = e.target.closest("[data-p]");
    if (p) { const a = p.dataset.p;
      if (a === "resume") return closeModal();
      if (a === "settings") return settingsPanel(pauseMenu);
      if (a === "how") return howPanel(pauseMenu);
      S.paused = false; closeModal(true);
      if (a === "restart") return openYear(S.year);
      if (a === "years") return renderMenu();
      if (a === "title") return renderTitle();
    }
    const c = e.target.closest("[data-clip]");
    if (c) { S.clipMs = +c.dataset.clip; store.set("aos-clip", S.clipMs); c.parentElement.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === c)); }
    const t = e.target.closest("[data-t]");
    if (t) { const k = t.dataset.t; S[k] = !S[k]; store.set("aos-" + k, S[k]); t.classList.toggle("on", S[k]); if (k === "calm") applyCalm(); }
    if (e.target.id === "resetPicks") resetPicks(e.target);
    if (e.target.id === "resetScores") {
      if (e.target.dataset.armed) { S.scores = {}; S.history = {}; S.plays = {}; store.set("aos-rank-scores", S.scores); store.set("aos-history", {}); store.set("aos-plays", {}); e.target.textContent = "Done"; e.target.disabled = true; toast("Scores reset."); }
      else { e.target.dataset.armed = 1; e.target.textContent = "Click again to confirm"; }
    }
  });
  $("#modalBody").addEventListener("change", (e) => { if (e.target.id === "setName") fetch("/api/name", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ voter: S.voter, name: S.name }) }).catch(() => {}); for (const x of ["-ed", "-12", "-ed-12"]) fetch("/api/name", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ voter: S.voter + x, name: S.name }) }).catch(() => {}); }); // put the new name on earlier picks too
  $("#modalBody").addEventListener("input", (e) => { if (e.target.id === "setName") { S.name = e.target.value.trim().slice(0, 30); store.set("aos-name", S.name); } if (e.target.id === "setVol") { $("#vol").value = e.target.value; $("#vol").dispatchEvent(new Event("input")); } });
  $("#lock").addEventListener("click", () => (S.phase === "pick" ? savePick() : lock()));
  $("#start").addEventListener("click", () => { if (S.phase !== "ready" || $("#start").hidden) return; boostAudio(1); listen(); }); // a click anywhere on the start screen starts, not only the button; // set up the levelling player during the click so the browser allows it // set up the louder player during the click so the browser allows it
  document.addEventListener("pointerdown", wakeAudio);
  // "Click anywhere" means anywhere: the empty edges and the space under the cards count too, not only the game area itself
  const outside = (e) => !e.target.closest("button, a, input, select, label, #bar, #modal, #ytbox, .toast");
  document.addEventListener("click", (e) => { if (!$("#game").hidden && outside(e)) skipClip(); });
  function nextFromVotes() { // after a year's votes: the next year, or Ultimate Last One once every year is saved
    const ys = YRS(), k = ys.indexOf(S.year);
    if (k < ys.length - 1) return openOrResults(ys[k + 1]);
    if (allPicked()) return renderDone(true); // the last year is done: Ultimate Last One unlocks
    const miss = ys.filter((y) => !pickedSong(y)); toast(`Save a song for ${miss.length} more ${miss.length === 1 ? "year" : "years"} to unlock Ultimate Last One`); openOrResults(miss[0]);
  }
  document.addEventListener("click", (e) => { // results of "Save one song": a click outside the cards goes on to the next year (and so does the Next year button)
    if (S.phase !== "votes" || $("#game").hidden || e.target.closest(".card") || !outside(e)) return;
    nextFromVotes();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); if (!$("#modal").hidden) return closeModal(); if (inGame()) return pauseMenu(); if (!$("#menu").hidden || !$("#stats").hidden || !$("#ult").hidden) return renderTitle(); return; }
    if (!$("#modal").hidden) return;
    if (S.phase === "listen" && (e.key === " " || e.key === "ArrowRight")) { e.preventDefault(); skipClip(); }
    if (S.phase === "title" && ["ArrowUp", "ArrowDown"].includes(e.key)) { e.preventDefault(); const n = mmList().length; selectMM((S.mmSel + (e.key === "ArrowDown" ? 1 : n - 1)) % n); mmList()[S.mmSel].focus(); }
    if (S.phase === "title" && e.key === "Enter" && document.activeElement === document.body) { e.preventDefault(); (mmList()[S.mmSel || 0] || mmList()[0]).click(); }
  });
  $("#skip").addEventListener("click", startRanking); // in "Save one song" this goes to picking
  $("#clear").addEventListener("click", () => { if (S.phase === "rank") { S.order = []; refreshRanks(); } });
  $("#again").addEventListener("click", () => openYear(S.year));
  $("#again").dataset.t0 = $("#again").textContent;
  $("#prev").addEventListener("click", () => { const ys = YRS(), k = ys.indexOf(S.year); if (k > 0) openOrResults(ys[k - 1]); }); // a year you finished opens on its results
  $("#next").addEventListener("click", () => { if (SAVE()) return nextFromVotes(); const ys = YRS(), k = ys.indexOf(S.year); k < ys.length - 1 ? openYear(ys[k + 1]) : renderMenu(); });
  $("#vol").addEventListener("input", (e) => {
    S.vol = e.target.value / 100; store.set("aos-vol", S.vol); const sv = $("#setVol"); if (sv && sv !== e.target) sv.value = e.target.value;
    if (S.muted && S.vol > 0) { S.muted = false; store.set("aos-muted", false); audio.muted = false; }
    applyVol(); updateBar();
  });
  $("#mute").addEventListener("click", () => { S.muted = !S.muted; store.set("aos-muted", S.muted); applyVol(); updateBar(); });
  $("#grid").addEventListener("click", (e) => {
    const card = e.target.closest(".card"); if (!card) return; const i = +card.dataset.i;
    if (e.target.closest(".play")) { if (S.phase === "loading" || S.phase === "ready" || S.phase === "listen") return; if (S.playing === i) return stopAudio(); return void play(i, FULL_MS, true); }
    if (S.phase === "pick" && e.target.closest(".savebtn")) { S.choice = i; return void savePick(); }
    if (S.phase === "pick") return;
    if (S.phase !== "rank" || e.target.closest("a")) return;
    const k = S.order.indexOf(i); if (k >= 0) S.order.splice(k, 1); else S.order.push(i);
    refreshRanks();
  });

  // ---------- effects: background sparkles and confetti ----------
  (function sparks() {
    // Background sparkles: the same 70 soft dots drifting up and twinkling, but each one is a tiny element moved by the
    // graphics card (transform and opacity animations), instead of a full-screen canvas redrawn 30 times a second.
    const box = $("#sparks"); let pts = [];
    for (let i = 0; i < 70; i++) pts.push({ x: Math.random(), y: Math.random(), r: Math.random() * 1.6 + .4, v: Math.random() * .00025 + .00008, ph: Math.random() * 6.28, dx: (Math.random() - .5) * .0001 });
    const spr = document.createElement("canvas"), R0 = 32; spr.width = spr.height = R0 * 2; // one soft dot, drawn once
    { const g = spr.getContext("2d"), gr = g.createRadialGradient(R0, R0, 0, R0, R0, R0);
      gr.addColorStop(0, "rgba(235,247,255,1)"); gr.addColorStop(.1, "rgba(190,228,255,.95)"); gr.addColorStop(.25, "rgba(124,200,255,.4)"); gr.addColorStop(.5, "rgba(124,200,255,.1)"); gr.addColorStop(1, "rgba(124,200,255,0)");
      g.fillStyle = gr; g.fillRect(0, 0, R0 * 2, R0 * 2); }
    box.style.setProperty("--spark", `url(${spr.toDataURL()})`);
    const T = 2 * Math.PI * 900, glow = []; // twinkle: opacity .25 + .55 * (0.5 + 0.5 * sin(t / 900 + phase))
    for (let i = 0; i <= 24; i++) glow.push({ opacity: .25 + .55 * (0.5 + 0.5 * Math.sin((i / 24) * 2 * Math.PI)) });
    let anims = [], built = "";
    const build = () => {
      const z = htmlZoom(), W = innerWidth / z, H = innerHeight / z, key = W + "x" + H; // page pixels (big monitors enlarge the page)
      if (key === built) return; built = key;
      const now = document.timeline.currentTime || 0, at = anims.map((a) => a.currentTime); // keep every dot where it is when the window changes size
      anims.forEach((a) => a.cancel()); anims = []; box.textContent = "";
      pts.forEach((p, k) => {
        const d = document.createElement("i"), sz = (p.r * 2 + 16) / z; d.style.cssText = `width:${sz}px;height:${sz}px;margin:${-sz / 2}px 0 0 ${-sz / 2}px`; box.append(d);
        const D = (1.04 / p.v) * 16.7, f0 = (1.02 - p.y) / 1.04, dr = p.dx * (D / 16.7) * W; // one trip up the screen at the old per-frame speed
        const x0 = p.x * W - f0 * dr, x1 = x0 + dr; // starts at its random spot, like before
        const m = d.animate([{ transform: `translate(${x0}px, ${1.02 * H}px)` }, { transform: `translate(${x1}px, ${-0.02 * H}px)` }], { duration: D, iterations: Infinity });
        m.currentTime = at[2 * k] != null ? at[2 * k] : f0 * D;
        const t = d.animate(glow, { duration: T, iterations: Infinity });
        t.currentTime = at[2 * k + 1] != null ? at[2 * k + 1] : (p.ph * 900 + now) % T;
        anims.push(m, t);
      });
    };
    build(); addEventListener("resize", build);
  })();
  function confetti(n) {
    if (S.calm) return;
    const cv = $("#fx"), cx = cv.getContext("2d"), dpr = Math.min(devicePixelRatio || 1, 2);
    cv.width = innerWidth * dpr; cv.height = innerHeight * dpr;
    const cols = ["#7cc8ff", "#b7e3ff", "#ffffff", "#5be3a0", "#ffd66b", "#3f9cff"];
    const ps = Array.from({ length: n }, (_, i) => { const left = i % 2 === 0; return { x: (left ? .05 : .95) * cv.width, y: cv.height * .85, vx: (left ? 1 : -1) * (Math.random() * 9 + 4) * dpr, vy: -(Math.random() * 16 + 10) * dpr,
      w: (Math.random() * 6 + 5) * dpr, h: (Math.random() * 10 + 6) * dpr, rot: Math.random() * 6, vr: (Math.random() - .5) * .3, c: cols[i % cols.length] }; });
    const t0 = performance.now();
    const frame = (t) => {
      cx.clearRect(0, 0, cv.width, cv.height);
      const life = (t - t0) / 3200; if (life > 1) return;
      for (const p of ps) { p.vy += .38 * dpr; p.vx *= .99; p.x += p.vx; p.y += p.vy; p.rot += p.vr;
        cx.save(); cx.translate(p.x, p.y); cx.rotate(p.rot); cx.globalAlpha = 1 - Math.max(0, life - .7) / .3; cx.fillStyle = p.c; cx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.rot * 2))); cx.restore(); }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  applyCalm(); updateBar(); renderTitle();
  setTimeout(() => { ytPlayer().catch(() => {}); }, 1500); // get the YouTube player ready early, so the first clip does not wait for it
})();
