// Runs the game with no server (GitHub Pages and other static hosts).
// The game asks for /api/... like it does from server.js; this file answers those requests in the browser:
//   stream numbers and song clips come from game-data.js (made by `node scripts/build-static.js`),
//   votes and ranking results go to Supabase (keys in config.js), or stay on this computer if config.js is empty.
(() => {
  const D = window.GAME_DATA || { years: {}, stats: {}, tracks: {} };
  const C = window.GAME_CONFIG || {};
  const DB = C.supabaseUrl && C.supabaseAnonKey ? C.supabaseUrl.replace(/\/+$/, "") : null;
  const realFetch = window.fetch.bind(window);
  const ok = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
  const local = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
  const songOf = (year, id) => (AOS.list(+year) || []).find((s) => s.id === id);

  // ---- Supabase: every call is a database function (see static/setup.sql), so nobody can read or edit the tables directly ----
  async function rpc(fn, args) {
    const r = await realFetch(`${DB}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: C.supabaseAnonKey, ...(/^eyJ/.test(C.supabaseAnonKey) ? { authorization: "Bearer " + C.supabaseAnonKey } : {}), "content-type": "application/json" }, body: JSON.stringify(args), signal: AbortSignal.timeout(15000) });
    const text = await r.text();
    if (!r.ok) throw new Error((() => { try { return JSON.parse(text).message; } catch { return "database " + r.status; } })());
    return text ? JSON.parse(text) : null;
  }

  // ---- Deezer clip links expire after a while: get a fresh one (Deezer allows this from a browser through JSONP) ----
  let jsonpN = 0;
  const jsonp = (url) => new Promise((res, rej) => {
    const cb = "__dz" + ++jsonpN, s = document.createElement("script"), t = setTimeout(() => done(rej, new Error("timeout")), 10000);
    const done = (f, v) => { clearTimeout(t); delete window[cb]; s.remove(); f(v); };
    window[cb] = (j) => done(res, j); s.onerror = () => done(rej, new Error("deezer"));
    s.src = url + (url.includes("?") ? "&" : "?") + "output=jsonp&callback=" + cb; document.head.append(s);
  });
  const pathOf = (u) => String(u || "").split("?")[0];
  const flat = (x) => String(x || "").toLowerCase().normalize("NFKC").replace(/[^a-z0-9぀-ヿ一-鿿]/g, "");
  async function freshDeezer(song, old) {
    const id = song.deezer && String(song.deezer).match(/(\d{5,})/)?.[1];
    if (id) { const r = await jsonp("https://api.deezer.com/track/" + id); if (r && r.preview) return { preview: r.preview, art: (r.album && (r.album.cover_xl || r.album.cover_big)) || "", source: "deezer" }; }
    for (const q of [`artist:"${song.artist}" track:"${song.title}"`, `${song.artist} ${song.title}`, song.q].filter(Boolean)) {
      const j = await jsonp("https://api.deezer.com/search?q=" + encodeURIComponent(q) + "&limit=10");
      const list = (j && j.data) || [];
      const r = list.find((x) => old && pathOf(x.preview) === pathOf(old)) || // the same recording as before
        (!old && list.find((x) => x.preview && flat(x.title).startsWith(flat(song.title)) && flat(x.artist && x.artist.name).includes(flat(song.artist).slice(0, 5))));
      if (r) return { preview: r.preview, art: (r.album && (r.album.cover_xl || r.album.cover_big)) || "", source: "deezer" };
    }
    return null;
  }

  // ---- /api/track: which clip to play ----
  async function track(year, id, avoid) {
    const song = songOf(year, id); if (!song) return ok({ error: "unknown song" }, 404);
    const hit = D.tracks[id];
    if (avoid) { // the clip would not play: try a fresh Deezer link, else let the game look it up itself
      if (song.deezer || (hit && hit.source === "deezer")) { try { const h = await freshDeezer(song, hit && hit.preview); if (h && h.preview !== avoid) return ok({ hit: h }); } catch {} }
      return ok({ hit: song.ytv ? { yt: song.ytv } : null });
    }
    if (song.deezer && !(hit && hit.yt)) { try { const h = await freshDeezer(song, hit && hit.preview); if (h) return ok({ hit: h }); } catch {} } // pinned Deezer track: always that recording
    if (!hit) return ok({ hit: null, transient: true }); // game falls back to Apple Music / YouTube from the browser
    if (hit.source === "deezer") { try { const h = await freshDeezer(song, hit.preview); if (h) return ok({ hit: h }); } catch {} return ok({ hit: null, transient: true }); }
    return ok({ hit });
  }

  // ---- /api/years ----
  const years = (mode) => ok({ demo: false, help: "", fetching: [], progress: {}, years: D.years[mode === "songs" ? "songs" : mode === "endings" ? "endings" : "anime"] || [] });

  // ---- /api/rank: score a ranking (same maths as server.js), save it, and get everyone's averages ----
  async function rank(body) {
    const { year, order } = body, ids = (D.years[year >= 12000 ? "songs" : year >= 10000 ? "endings" : "anime"].find((y) => y.year === year) || {}).ids || [];
    if (!ids.length) return ok({ error: "bad year" }, 400);
    if (!Array.isArray(order) || order.length !== ids.length || new Set(order).size !== ids.length || !order.every((id) => ids.includes(id))) return ok({ error: "order must rank every song once" }, 400);
    const rows = ids.map((id) => { const x = D.stats[id] || {}; return { id, youtube: x.y ?? null, spotify: x.s ?? null, total: (x.y || 0) + (x.s || 0), asOf: x.d || null }; });
    const actual = rows.slice().sort((a, b) => b.total - a.total || (a.id < b.id ? -1 : 1)), rankOf = Object.fromEntries(actual.map((r, i) => [r.id, i + 1]));
    const n = ids.length; let diff = 0, exact = 0;
    order.forEach((id, i) => { const d = Math.abs(i + 1 - rankOf[id]); diff += d; if (d === 0) exact++; });
    const score = Math.round(100 * (1 - diff / Math.floor((n * n) / 2)));
    let agg = null;
    if (DB) { try { agg = await rpc("save_rank", { p_year: year, p_voter: voter(), p_name: name(), p_score: score, p_order: order }); } catch (e) { console.warn("ranking not saved:", e.message); } }
    if (!agg) { // offline: averages from this computer only
      const L = local.get("aos-local-ranks", {}), R = (L[year] ||= { plays: 0, scoreSum: 0, songs: {} });
      R.plays++; R.scoreSum += score; order.forEach((id, i) => { const e = (R.songs[id] ||= { sum: 0, n: 0 }); e.sum += i + 1; e.n++; }); local.set("aos-local-ranks", L);
      agg = { plays: R.plays, avg_score: R.scoreSum / R.plays, avg_guess: Object.fromEntries(Object.entries(R.songs).map(([k, e]) => [k, e.sum / e.n])) };
    }
    const missing = { youtube: 0, spotify: 0 }; rows.forEach((r) => { for (const k of Object.keys(missing)) if (r[k] === null) missing[k]++; });
    return ok({ demo: false, score, exact, players: agg.plays, avgScore: Math.round(agg.avg_score), missing, asOf: rows.map((r) => r.asOf).filter(Boolean).sort().pop() || null,
      actual: actual.map((r, i) => ({ ...r, rank: i + 1, guess: order.indexOf(r.id) + 1, avgGuess: +(+(agg.avg_guess || {})[r.id] || order.indexOf(r.id) + 1).toFixed(1) })) });
  }

  // ---- /api/vote and /api/votes: "Save one song" ----
  const voter = (asked) => { const me = local.get("aos-voter", "") || "anon-" + Math.random().toString(36).slice(2, 12); return ["-ed", "-12", "-ed-12"].some((x) => asked === me + x) ? asked : me; }; // endings use "<id>-ed", the 12-song game "<id>-12" and "<id>-ed-12"
  const name = () => local.get("aos-name", "");
  const tallyFrom = (rows, year) => { const counts = {}; let total = 0; for (const r of rows || []) if (r.year === year) { counts[r.song_id] = +r.n; total += +r.n; } return { year, counts, total }; };
  function localVotes() { return local.get("aos-local-votes", {}); }
  async function vote(body) {
    const { year, id, ids } = body;
    if (!songOf(year, id)) return ok({ error: "unknown song" }, 400);
    if (DB) return ok(tallyFrom(await rpc("cast_vote", { p_year: year, p_voter: voter(body.voter), p_song: id, p_name: name(), p_shown: (ids || []).slice(0, 12) }), year));
    const V = localVotes(); (V[year] ||= {})[voter(body.voter)] = id; local.set("aos-local-votes", V);
    return votes(year);
  }
  async function votes(year) {
    let rows;
    if (DB) rows = await rpc("vote_counts", { p_year: year || null });
    else { rows = []; const V = localVotes(); for (const [y, m] of Object.entries(V)) { const c = {}; for (const s of Object.values(m)) c[s] = (c[s] || 0) + 1; for (const [s, n] of Object.entries(c)) rows.push({ year: +y, song_id: s, n }); } }
    if (year) return ok(tallyFrom(rows, year));
    const out = {}; for (const y of new Set(rows.map((r) => r.year))) out[y] = tallyFrom(rows, y);
    return ok({ years: out });
  }

  // ---- /api/ultimate: "Ultimate Last One" winners (POST saves yours, GET just reads) ----
  async function ultimate(body) {
    if (body && !songOf(body.year, body.id)) return ok({ error: "unknown song" }, 400);
    let rows;
    if (DB) rows = body ? await rpc("cast_ultimate", { p_voter: voter(body.voter), p_song: body.id, p_year: +body.year, p_name: name() }) : await rpc("ultimate_counts", {});
    else {
      const U = local.get("aos-local-ult", {}); if (body) { const v = voter(body.voter); U[v] = { id: body.id, runs: ((U[v] && U[v].runs) || 0) + 1 }; local.set("aos-local-ult", U); }
      const c = {}; for (const v of Object.values(U)) { const e = (c[v.id] ||= { n: 0, runs: 0 }); e.n++; e.runs += v.runs || 1; }
      rows = Object.entries(c).map(([song_id, e]) => ({ song_id, n: e.n, runs: e.runs }));
    }
    const counts = {}; let total = 0, runs = 0; for (const r of rows || []) { counts[r.song_id] = +r.n; total += +r.n; runs += +r.runs || +r.n; }
    return ok({ counts, total, runs });
  }

  // ---- /api/matches: the players whose "Save one song" picks are most like yours ----
  async function matches(asked) {
    if (!DB) return ok({ matches: [] }); // without the shared database there is no one else to compare with
    const rows = await rpc("ultimate_matches", { p_voter: voter(asked) });
    return ok({ matches: (rows || []).map((r) => ({ name: r.name || "", same: +r.same, common: +r.common, songs: r.songs || [], champ: r.champ || null })) });
  }

  // ---- /api/name: put the player's name on their earlier picks too ----
  async function setName(body) {
    if (DB) await rpc("set_name", { p_voter: voter(body.voter), p_name: String(body.name || "").slice(0, 30) });
    return ok({ ok: true });
  }

  window.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    if (!url.startsWith("/api/")) return realFetch(input, init);
    const u = new URL(url, location.href), q = (k) => u.searchParams.get(k), body = () => JSON.parse(init.body || "{}");
    try {
      switch (u.pathname) {
        case "/api/years": return years(q("mode"));
        case "/api/track": return track(+q("year"), q("id"), q("avoid"));
        case "/api/rank": return await rank(body());
        case "/api/vote": return await vote(body());
        case "/api/votes": return await votes(q("year") ? +q("year") : null);
        case "/api/matches": return await matches(q("voter"));
        case "/api/name": return await setName(body());
        case "/api/ultimate": return await ultimate((init.method || "GET").toUpperCase() === "POST" ? body() : null);
      }
      return ok({ error: "not found" }, 404);
    } catch (e) { return ok({ error: e.message }, 500); }
  };
  if (!DB) console.info("config.js has no Supabase keys: votes and rankings are only saved on this computer.");
})();
