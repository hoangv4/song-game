// Zero-dependency server: serves /public, stores ranks, proxies+caches iTunes lookups.
// Run: node server.js   (Node 18+)   Optional: node server.js --warm
const http = require("http");
const fs = require("fs");
const path = require("path");
require("./lib/env.js")();
const AOS = require("./public/songs.js");

const PORT = process.env.PORT || 3000;
const DATA = path.join(__dirname, "data");
const RANKS_FILE = path.join(DATA, "ranks.json");
const TRACKS_FILE = path.join(DATA, "tracks.json");
const VOTES_FILE = path.join(DATA, "votes.json"); // "Save one song": { year: { voterId: { id, name, at } } }, one vote per browser per year
const ULT_FILE = path.join(DATA, "ultimate.json"); // "Ultimate Last One": { voterId: { id, year, name, at, runs } }, the latest winner per browser
fs.mkdirSync(DATA, { recursive: true });

const load = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return {}; } };
let ranks = load(RANKS_FILE);
let tracks = load(TRACKS_FILE);
let votes = load(VOTES_FILE);
let ult = load(ULT_FILE);
let dirtyR = false, dirtyT = false, dirtyV = false;
setInterval(() => {
  if (dirtyR) { fs.writeFileSync(RANKS_FILE, JSON.stringify(ranks)); dirtyR = false; }
  if (dirtyT) { fs.writeFileSync(TRACKS_FILE, JSON.stringify(tracks)); dirtyT = false; }
  if (dirtyV) { fs.writeFileSync(VOTES_FILE, JSON.stringify(votes, null, 1)); fs.writeFileSync(ULT_FILE, JSON.stringify(ult, null, 1)); dirtyV = false; }
}, 2000).unref();
process.on("SIGINT", () => { fs.writeFileSync(VOTES_FILE, JSON.stringify(votes, null, 1)); fs.writeFileSync(ULT_FILE, JSON.stringify(ult, null, 1)); fs.writeFileSync(RANKS_FILE, JSON.stringify(ranks)); fs.writeFileSync(TRACKS_FILE, JSON.stringify(tracks)); process.exit(); });

// ---- iTunes lookup -------------------------------------------------------
const norm = (s) => String(s).toLowerCase().normalize("NFKD").replace(/[^a-z0-9぀-ヿ一-龯]+/g, " ").trim();
const tokens = (s) => norm(s).split(" ").filter((t) => t.length > 1);
const roma = (s) => norm(s).replace(/ou/g, "o").replace(/uu/g, "u").replace(/oo/g, "o"); // Kouji = Koji, Yuuki = Yuki
const flat = (s) => roma(s).replace(/ /g, "");                 // "Uragirinoyuuyake" = "Uragiri no Yuuyake"
const baseT = (s) => flat(String(s).replace(/[(（\[［<＜〈【~～〜].*$/, "").replace(/\s[-–—]\s.*$/, "")); // title without "(TV size)", "~subtitle~", " - On The Way"
const cjk = (s) => (String(s).match(/[぀-ヿ一-龯]{2,}/g) || []); // Japanese runs, e.g. 米津玄師
// A result counts only if BOTH the title and the artist match: in romaji (spacing and ou/o spelling ignored),
// or in Japanese via the song's q (Japanese title + Japanese artist name, see songs.js).
// Returns 0 otherwise, so a same-named song by another artist, a cover, a remix or a live take is never used.
function score(r, song) {
  const t = norm(r.trackName || ""), tf = flat(r.trackName || ""), a = roma(r.artistName || ""), af = flat(r.artistName || "");
  const st = flat(song.title), q = String(song.q || "");
  let ts = 0;
  const tb = baseT(r.trackName || ""), sb = baseT(song.title);
  if (tf === st || (tb && tb === sb)) ts = 4; else if (st.length >= 8 && tb.length >= 8 && (tb.includes(sb) || sb.includes(tb))) ts = 2; // "Drive to You" is not "You"
  if (cjk(r.trackName).some((x) => q.includes(x))) ts = Math.max(ts, 4);
  const main = String(song.artist).split(/\s+(?:feat\.?|ft\.?|x|×)\s+|,\s*|\s+&\s+/i)[0];
  const at = roma(main).split(" ").filter((x) => x.length > 1 && !["with", "and", "the"].includes(x)); // "JAM Project" needs both words, so "Miura Jam" is out
  const artistOk = (at.length && at.every((x) => [x, x.length > 4 ? x.replace(/s$/, "") : x].some((y) => a.includes(y) || af.includes(y)))) || (af && af.includes(flat(main))) || cjk(r.artistName).some((x) => q.includes(x)) || String(r.artistName || "").split(/,\s*|\s+&\s+/).some((n) => flat(n).length >= 4 && flat(q).includes(flat(n))); // an artist spelling listed in q, e.g. "Lilas" for Lilas Ikuta
  if (!ts || !artistOk) return 0;
  const extra = (r.trackName + " " + (r.collectionName || "") + " " + r.artistName).toLowerCase();
  const own = (song.title + " " + song.artist).toLowerCase();
  if (/karaoke|cover|tribute|instrumental|piano|music box|lullaby|orgel|オルゴール|off vocal|remix|\bmix\b|\blive\b|acoustic|カバー|ライブ|ホール|\bhall\b|\btour\b/.test(extra.replace(own, "")) && !/mix|live/.test(own)) return 0;
  return ts + 3;
}
async function itunes(term, country) {
  const url = "https://itunes.apple.com/search?" + new URLSearchParams({ term, media: "music", entity: "song", country, limit: "10" });
  const res = await fetch(url, { headers: { "user-agent": "anime-opening-game" } });
  if (!res.ok) throw new Error("itunes " + res.status);
  return (await res.json()).results || [];
}
let lastCall = 0;
// every outside request gives up after 20s, so one stuck lookup can never leave a year "loading" forever
{ const _fetch = globalThis.fetch; globalThis.fetch = (u, o = {}) => _fetch(u, { signal: AbortSignal.timeout(20000), ...o }); }
const pace = async (gap) => { const wait = Math.max(0, lastCall + gap - Date.now()); lastCall = Date.now() + wait; if (wait) await new Promise((r) => setTimeout(r, wait)); };
const fromItunes = (r) => ({ preview: r.previewUrl, art: (r.artworkUrl100 || "").replace("100x100", "600x600"), name: r.trackName, artist: r.artistName, source: "itunes" });

async function deezer(song) {
  const queries = [`artist:"${song.artist}" track:"${song.title}"`, `${song.artist} ${song.title}`, song.q].filter(Boolean);
  let best = null;
  for (const q of queries) {
    const res = await fetch("https://api.deezer.com/search?" + new URLSearchParams({ q, limit: "10" })); // throws on network error
    if (!res.ok) throw new Error("deezer " + res.status);
    for (const r of (await res.json()).data || []) {
      if (!r.preview) continue;
      const sc = score({ trackName: r.title, artistName: r.artist && r.artist.name, collectionName: r.album && r.album.title }, song);
      if (sc >= 5 && (!best || sc > best.sc)) best = { sc, r };
    }
    if (best && best.sc >= 6) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  if (!best) return null;
  const r = best.r;
  return { preview: r.preview, art: (r.album && (r.album.cover_xl || r.album.cover_big)) || "", name: r.title, artist: r.artist && r.artist.name, source: "deezer" };
}

// YouTube fallback. Needs YOUTUBE_API_KEY (free; ~100 searches/day, results are cached).
const ytThumb = (id) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
async function ytSearch(song) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return null;
  const q = `${song.artist} ${song.title} ${song.anime} opening`;
  const res = await fetch("https://www.googleapis.com/youtube/v3/search?" + new URLSearchParams({ part: "snippet", q, type: "video", videoEmbeddable: "true", maxResults: "5", key }));
  if (!res.ok) throw new Error("youtube " + res.status); // quota/key problems: transient, not cached
  const items = (await res.json()).items || [];
  const st = norm(song.title), sa = norm(song.anime);
  const pick = items.find((i) => { const t = norm(i.snippet.title); return t.includes(st) || (sa && t.includes(sa.split(" ")[0]) && /opening|op\b/.test(t)); });
  return pick ? { yt: pick.id.videoId, art: ytThumb(pick.id.videoId), name: pick.snippet.title, source: "youtube" } : null;
}

// Is this preview URL actually playable? Only an HTTP error counts as dead; network trouble gives the benefit of the doubt.
async function previewOk(url) {
  try { const r = await fetch(url, { headers: { range: "bytes=0-1" }, signal: AbortSignal.timeout(7000) }); return r.status === 200 || r.status === 206; }
  catch { return true; }
}

// Returns a hit, null (confirmed not found), or undefined (network trouble, don't cache).
const badFor = (song) => new Set((tracks._bad && tracks._bad[song.id]) || []);
async function lookup(song) {
  const bad = badFor(song); // preview links that the player reported as unplayable
  // a clip pinned in songs.js always wins, even over an older cached lookup
  if (song.preview) return (tracks[song.id] = { v: 2, at: Date.now(), hit: { preview: song.preview, art: song.art || "", source: "manual" } }).hit;
  if (song.deezer) { // pinned Deezer track: fetch a fresh preview link every time (Deezer links expire after ~15 minutes)
    try {
      const id = String(song.deezer).match(/(\d{5,})/)?.[1];
      const r = await (await fetch("https://api.deezer.com/track/" + id, { signal: AbortSignal.timeout(15000) })).json();
      if (r && r.preview) return { preview: r.preview, art: (r.album && (r.album.cover_xl || r.album.cover_big)) || "", name: r.title, artist: r.artist && r.artist.name, source: "deezer", pinned: true };
      console.log(`  deezer pin ${song.deezer} for ${song.title}: no preview (${(r && r.error && r.error.message) || "unknown"}), searching instead`);
    } catch (e) { console.log(`  deezer pin ${song.deezer} for ${song.title} failed: ${e.message}, searching instead`); }
  }
  if (song.yt) return (tracks[song.id] = { v: 2, at: Date.now(), hit: { yt: song.yt, art: song.art || ytThumb(song.yt), source: "youtube", pinned: true } }).hit;
  let c = tracks[song.id] && tracks[song.id].v === 2 ? tracks[song.id] : null; // v2 = strict title+artist matching
  // a newly pinned iTunes link, or a pin that was removed, makes the old cached clip stale
  const pin = song.itunes || (song.deezer && "deezer:" + song.deezer) || null;
  if (c && c.hit && pin && c.hit.pinned && !c.hit.pin && c.hit.source === (song.itunes ? "itunes" : "deezer")) c.hit.pin = pin; // saved before pins were tracked: keep it
  if (c && c.hit && (pin ? c.hit.pin !== pin : c.hit.pinned)) c = null;
  if (c && c.hit && c.hit.source === "deezer" && Date.now() - c.at > 10 * 60e3) c = null; // Deezer preview links expire: look again // the pinned link changed (or was removed): look it up again
  if (c && Date.now() - c.at < (c.hit ? 7 : 1) * 864e5) {
    // re-check cached preview links about once a day, so a dead link heals itself
    if (!(c.hit && c.hit.preview && Date.now() - (c.checked || 0) > 864e5)) return c.hit;
    if (await previewOk(c.hit.preview)) { c.checked = Date.now(); dirtyT = true; return c.hit; }
    delete tracks[song.id];
  }
  let hit = null;
  try {
    if (song.itunes) { // pinned iTunes / Apple Music track from songs.js: a track id or a pasted music.apple.com link
      const id = String(song.itunes).match(/[?&]i=(\d+)/)?.[1] || String(song.itunes).match(/(\d{6,})(?!.*\d{6,})/)?.[1];
      const country = (String(song.itunes).match(/music\.apple\.com\/([a-z]{2})\//) || [])[1];
      for (const cc of [...new Set([country && country.toUpperCase(), "US", "JP", "CA"].filter(Boolean))]) { // a track can exist in one store only
        if (!id || hit) break;
        await pace(3200);
        const res = await fetch("https://itunes.apple.com/lookup?" + new URLSearchParams({ id, country: cc, entity: "song" }));
        const rs = ((await res.json()).results || []).filter((x) => x.previewUrl && !bad.has(x.previewUrl));
        const r = rs.length > 1 ? rs.find((x) => String(x.trackId) === id) || rs.find((x) => score(x, song) >= 5) || rs[0] : rs[0]; // an album link: pick the matching track
        if (r) hit = { ...fromItunes(r), pinned: true };
      }
    }
    const attempts = [[song.artist + " " + song.title, "JP"], [song.artist + " " + song.title, "US"], [song.title + " " + song.anime, "JP"]];
    for (let i = 0; !hit && i < attempts.length; i++) {
      // after the first iTunes miss, try Deezer (separate catalog, looser rate limit) before spending more iTunes calls
      if (i === 1) { hit = await deezer(song); if (hit && (bad.has(hit.preview) || !(await previewOk(hit.preview)))) hit = null; if (hit) break; }
      await pace(3200);
      let best = null;
      for (const r of await itunes(attempts[i][0], attempts[i][1])) {
        if (!r.previewUrl || bad.has(r.previewUrl)) continue;
        const sc = score(r, song);
        if (sc >= 5 && (!best || sc > best.sc)) best = { sc, r };
      }
      if (best) hit = fromItunes(best.r);
      if (hit && !(await previewOk(hit.preview))) hit = null; // dead link: keep looking
    }
    if (!hit && song.q) {
      await pace(3200);
      for (const r of (await itunes(song.q, "JP")).filter((r) => r.previewUrl && !bad.has(r.previewUrl) && score(r, song) >= 5)) if (await previewOk(r.previewUrl)) { hit = fromItunes(r); break; }
    }
    // no confident iTunes/Deezer match: play the YouTube video picked for this song in songs.js rather than risk a wrong song
    if (!hit && song.ytv) hit = { yt: song.ytv, art: ytThumb(song.ytv), source: "youtube" };
    if (!hit) hit = await ytSearch(song);
  } catch (e) { return undefined; }
  if (hit && hit.pinned) hit.pin = pin;
  tracks[song.id] = { v: 2, at: Date.now(), checked: Date.now(), hit }; dirtyT = true;
  return hit;
}

// ---- stats + scoring ---------------------------------------------------
const STATS_FILE = path.join(DATA, "stats.json");
const DEMO = process.argv.includes("--demo"); // fake numbers for trying the game, flagged in the UI
const num = (v) => (Number.isFinite(+v) && v !== null && v !== "" && +v >= 0 ? +v : null);
function hash(str) { let h = 2166136261; for (const c of str) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function loadStats() {
  if (!DEMO) return load(STATS_FILE);
  const out = {};
  for (const y of AOS.allYears) for (const s of AOS.list(y)) {
    const h = hash(s.id);
    out[s.id] = { youtube: { views: 2e6 + (h % 60e6) }, spotify: { streams: 1e6 + ((h >>> 3) % 40e6) }, asOf: "DEMO" };
  }
  return out;
}
// Which 10 songs a year plays. "Most popular anime" years are fixed in songs.js. "Most streamed songs" years (10000 + year)
// list ~13 candidates in estimated order; once every candidate has been counted, the 10 with the most streams are played.
function pick(year, st = loadStats()) {
  const all = AOS.list(year);
  if (year < 10000 || !all.every((s) => st[s.id] && st[s.id].asOf)) return all.slice(0, 10);
  const tot = (s) => { const x = st[s.id] || {}; return (num(x.youtube && x.youtube.views) || 0) + (num(x.spotify && x.spotify.streams) || 0); }; // total = YouTube + Spotify
  const sorted = all.slice().sort((a, b) => tot(b) - tot(a)), top = sorted.slice(0, 10);
  for (const k of sorted.slice(10).filter((s) => s.keep)) { const i = top.map((s) => !!s.keep).lastIndexOf(false); if (i < 0) break; top.splice(i, 1); top.push(k); } // songs marked keep (they have votes) stay in; the lowest unmarked song makes room
  return top;
}
function pick12(year, st = loadStats()) { // the 12-song game: the same 10 plus the next two by streams
  const top = pick(year, st), all = AOS.list(year);
  if (year < 10000 || !all.every((s) => st[s.id] && st[s.id].asOf)) return all.slice(0, 12);
  const tot = (s) => { const x = st[s.id] || {}; return (num(x.youtube && x.youtube.views) || 0) + (num(x.spotify && x.spotify.streams) || 0); };
  return top.concat(all.filter((s) => !top.includes(s)).sort((a, b) => tot(b) - tot(a)).slice(0, 2));
}
function totalsFor(year) {
  const st = loadStats();
  const rows = pick(year, st).map((s) => {
    const x = st[s.id] || {};
    const youtube = num(x.youtube && x.youtube.views), spotify = num(x.spotify && x.spotify.streams);
    return { id: s.id, youtube, spotify, total: (youtube || 0) + (spotify || 0), asOf: x.asOf || null };
  });
  return { rows, ready: rows.length >= 3 && rows.every((r) => r.total > 0) };
}

// ---- automatic stats refresh ---------------------------------------------
// With API keys in .env the server fills data/stats.json itself for every year (or the years in STATS_YEARS), then refreshes daily.
// (The old FETCH_YEARS=2010 setting is ignored on purpose, so an existing .env does not keep the other years locked.)
function statsYears() {
  const v = (process.env.STATS_YEARS || "all").trim().toLowerCase();
  return v === "all" || !v ? AOS.allYears.slice() : v.split(",").map((x) => +x.trim()).filter((y) => AOS.BY_YEAR[y]);
}
const fetching = new Map(); // year -> songs done so far
let refreshing = false;
async function refreshStats() {
  if (DEMO || !process.env.YOUTUBE_API_KEY || refreshing) return;
  refreshing = true;
  const { fetchYear } = require("./scripts/fetch-stats.js");
  const today = new Date().toISOString().slice(0, 10);
  const todo = statsYears().filter((y) => {
    const st = load(STATS_FILE), last = AOS.list(y).slice(0, y >= 10000 ? 99 : 10).map((s) => { const e = st[s.id], want = s.ytv || s.yt; return (e && e.mv === 3 && !(want && e.youtube && !e.youtube.manual && !(e.youtube.videos || [{ id: e.youtube.videoId }]).some((v) => v.id === want)) && !(s.spn != null && !(e.spotify && e.spotify.streams === +s.spn)) && !(e.youtube && !e.youtube.manual && e.youtube.method !== "top5") && !(s.yt5 && !(e.youtube && e.youtube.fixed === s.yt5.join())) && e.asOf) || ""; }).sort()[0]; // a changed video in songs.js is refetched right away // older entries are refetched once with the stricter matching
    return !(totalsFor(y).ready && last === today);
  }).sort((a, b) => totalsFor(a).ready - totalsFor(b).ready || a - b); // years without numbers first
  if (todo.length) console.log(`Fetching play counts for ${todo.length} year(s)…`);
  const worker = async () => {
    for (let y; (y = todo.shift()) !== undefined; ) {
      fetching.set(y, 0);
      try {
        const rows = await fetchYear(y, { quiet: true, onProgress: (n) => fetching.set(y, n) });
        const bad = rows.filter((r) => r[5]);
        console.log(`${y}: ${totalsFor(y).ready ? "ready" : "still incomplete"}.` + (bad.length ? "\n  " + bad.map((r) => r[0] + " -> " + r[5]).join("\n  ") : ""));
      } catch (e) { console.log(`${y}: fetch failed (${e.message})`); }
      fetching.delete(y);
    }
  };
  await Promise.all([worker(), worker(), worker()]); // three years at a time
  refreshing = false;
}

// ---- HTTP ---------------------------------------------------------------
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };
const json = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(obj)); };
const readBody = (req) => new Promise((ok) => { let b = ""; req.on("data", (d) => { b += d; if (b.length > 5e3) req.destroy(); }); req.on("end", () => ok(b)); });

function tally(year) { // percentages for the results screen: votes per song, newest vote per player
  const counts = {}; let total = 0;
  for (const v of Object.values(votes[year] || {})) { counts[v.id] = (counts[v.id] || 0) + 1; total++; }
  return { year, counts, total };
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  try {
    if (u.pathname === "/api/years") {
      const keys = !!process.env.YOUTUBE_API_KEY;
      return json(res, 200, { demo: DEMO, help: !DEMO && !keys ? "To fill in the stream numbers, add a free YouTube API key to a .env file and restart (see README)." : "", fetching: [...fetching.keys()], progress: Object.fromEntries(fetching), years: (u.searchParams.get("mode") === "songs" ? AOS.songYears : u.searchParams.get("mode") === "endings" ? AOS.edYears || [] : AOS.years).map((y) => { const ids = pick(y).map((x) => x.id); return { year: y, ready: totalsFor(y).ready, count: ids.length, ids, ids12: pick12(y).map((x) => x.id) }; }) }); // song-mode years are stored as 10000 + year
    }
    // ---- "Save one song" votes ----
    if (u.pathname === "/api/vote" && req.method === "POST") {
      const { year, id, ids, voter, name } = JSON.parse((await readBody(req)) || "{}");
      const list = AOS.list(+year) || [];
      if (!list.some((s) => s.id === id)) return json(res, 400, { error: "unknown song" });
      if (typeof voter !== "string" || !/^[\w-]{8,64}$/.test(voter)) return json(res, 400, { error: "bad player id" });
      const Y = (votes[year] = votes[year] || {});
      Y[voter] = { id, name: String(name || "").slice(0, 30), at: new Date().toISOString(), of: Array.isArray(ids) ? ids.filter((x) => list.some((s) => s.id === x)).slice(0, 10) : undefined };
      dirtyV = true;
      return json(res, 200, tally(+year));
    }
    // ---- "Ultimate Last One": the song each player kept to the end ----
    if (u.pathname === "/api/ultimate") {
      if (req.method === "POST") {
        const { id, year, voter, name } = JSON.parse((await readBody(req)) || "{}");
        if (!(AOS.list(+year) || []).some((s) => s.id === id)) return json(res, 400, { error: "unknown song" });
        if (typeof voter !== "string" || !/^[\w-]{8,64}$/.test(voter)) return json(res, 400, { error: "bad player id" });
        ult[voter] = { id, year: +year, name: String(name || "").slice(0, 30), at: new Date().toISOString(), runs: ((ult[voter] && ult[voter].runs) || 0) + 1 };
        dirtyV = true;
      }
      const counts = {}; let total = 0, runs = 0;
      for (const v of Object.values(ult)) { counts[v.id] = (counts[v.id] || 0) + 1; total++; runs += v.runs || 1; }
      return json(res, 200, { counts, total, runs });
    }
    if (u.pathname === "/api/name" && req.method === "POST") { // a name typed later is added to the player's earlier picks
      const { voter, name } = JSON.parse((await readBody(req)) || "{}");
      if (typeof voter !== "string" || !/^[\w-]{8,64}$/.test(voter)) return json(res, 400, { error: "bad player id" });
      const n = String(name || "").slice(0, 30);
      for (const m of Object.values(votes)) if (m[voter]) m[voter].name = n;
      if (ult[voter]) ult[voter].name = n;
      dirtyV = true; return json(res, 200, { ok: true });
    }
    if (u.pathname === "/api/matches") { // players whose "Save one song" picks are most like this player's
      const me = u.searchParams.get("voter") || "", by = {};
      for (const [y, m] of Object.entries(votes)) { const mine = m[me]; if (!mine) continue;
        for (const [v, o] of Object.entries(m)) { if (v === me) continue; const e = (by[v] ||= { name: "", same: 0, common: 0, songs: [], at: "" });
          e.common++; if (o.id === mine.id) { e.same++; e.songs.push(o.id); } if ((o.at || "") >= e.at) { e.at = o.at || ""; e.name = o.name || ""; } } }
      const list = Object.entries(by).filter(([, e]) => e.same > 0).sort(([, a], [, b]) => b.same - a.same || a.common - b.common).slice(0, 5)
        .map(([v, e]) => ({ name: e.name, same: e.same, common: e.common, songs: e.songs, champ: (ult[v] && ult[v].id) || null }));
      return json(res, 200, { matches: list });
    }
    if (u.pathname === "/api/votes") {
      const y = u.searchParams.get("year");
      if (y) return json(res, 200, tally(+y));
      const years = {}; for (const k of Object.keys(votes)) years[k] = tally(+k);
      return json(res, 200, { years });
    }
    if (u.pathname === "/api/rank" && req.method === "POST") {
      const { year, order } = JSON.parse((await readBody(req)) || "{}");
      const { rows, ready } = totalsFor(year);
      if (!AOS.BY_YEAR[year]) return json(res, 400, { error: "bad year" });
      if (!ready) return json(res, 409, { error: "no stats for this year yet" });
      const ids = rows.map((r) => r.id);
      if (!Array.isArray(order) || order.length !== ids.length || new Set(order).size !== ids.length || !order.every((id) => ids.includes(id))) return json(res, 400, { error: "order must rank every song once" });
      const actual = rows.slice().sort((a, b) => b.total - a.total || (a.id < b.id ? -1 : 1));
      const rankOf = Object.fromEntries(actual.map((r, i) => [r.id, i + 1]));
      const n = ids.length;
      let diff = 0, exact = 0;
      order.forEach((id, i) => { const d = Math.abs(i + 1 - rankOf[id]); diff += d; if (d === 0) exact++; });
      const score = Math.round(100 * (1 - diff / Math.floor((n * n) / 2)));
      const R = (ranks[year] = ranks[year] || { plays: 0, scoreSum: 0, songs: {} });
      R.plays++; R.scoreSum += score;
      order.forEach((id, i) => { const e = (R.songs[id] = R.songs[id] || { sum: 0, n: 0 }); e.sum += i + 1; e.n++; });
      dirtyR = true;
      const missing = { youtube: 0, spotify: 0 };
      rows.forEach((r) => { for (const k of Object.keys(missing)) if (r[k] === null) missing[k]++; });
      return json(res, 200, {
        demo: DEMO, score, exact, players: R.plays, avgScore: Math.round(R.scoreSum / R.plays), missing,
        asOf: rows.map((r) => r.asOf).filter(Boolean).sort().pop() || null,
        actual: actual.map((r, i) => ({ ...r, rank: i + 1, guess: order.indexOf(r.id) + 1, avgGuess: +(R.songs[r.id].sum / R.songs[r.id].n).toFixed(1) })),
      });
    }
    if (u.pathname === "/api/track") {
      const id = u.searchParams.get("id"), year = +u.searchParams.get("year");
      const song = AOS.list(year).find((s) => s.id === id);
      if (!song) return json(res, 404, { error: "unknown song" });
      const avoid = u.searchParams.get("avoid");
      if (avoid) { // the browser could not play this preview: remember that, forget the cached hit, look for another source
        (tracks._bad = tracks._bad || {})[song.id] = [...badFor(song), avoid].slice(-5); delete tracks[song.id]; dirtyT = true;
      }
      let hit = await lookup(song);
      if (hit && hit.source === "youtube" && song.mal) hit = { ...hit, art: song.mal }; // YouTube clips show the anime's MyAnimeList poster, not a video thumbnail
      return json(res, 200, { hit: hit === undefined ? null : hit, transient: hit === undefined });
    }
    // static
    let p = path.normalize(decodeURIComponent(u.pathname)).replace(/^(\.\.[/\\])+/, "");
    if (p === "/" || p === "\\") p = "/index.html";
    const file = path.join(__dirname, "public", p);
    if (!file.startsWith(path.join(__dirname, "public"))) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); return res.end("Not found"); }
      res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": "no-cache" }); // always pick up edited files on refresh
      res.end(buf);
    });
  } catch (e) { json(res, 500, { error: "server error" }); }
});

server.listen(PORT, () => {
  console.log("BakaBeats on http://localhost:" + PORT + (DEMO ? "  (DEMO numbers, not real)" : ""));
  const st = loadStats();
  const pending = AOS.allYears.filter((y) => !totalsFor(y).ready);
  if (!DEMO && pending.length) console.log("Years without stream numbers yet (playable once data/stats.json has them): " + pending.join(", "));
  if (!DEMO && !process.env.YOUTUBE_API_KEY) console.log("No API keys found. Copy .env.example to .env, add a YouTube key, restart, and every year fills itself in.");
  refreshStats(); setInterval(refreshStats, 6 * 36e5).unref();
  if (process.argv.includes("--no-warm")) return;
  (async () => { // background pre-fetch of audio previews + covers
    const missing = [], by = {};
    for (const y of AOS.allYears) for (const s of AOS.list(y)) { const h = await lookup(s); if (h === null) missing.push(`${y}  ${s.artist} - ${s.title}`); else if (h) by[h.source] = (by[h.source] || 0) + 1; }
    console.log("Preview cache warmed. Clips: " + Object.entries(by).map(([k, n]) => `${n} from ${k}`).join(", ") + ". Run node scripts/preview-report.js to see which play from YouTube." + (missing.length ? "\nNo preview found for:\n  " + missing.join("\n  ") : ""));
  })();
});
