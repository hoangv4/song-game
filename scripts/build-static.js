// Builds the no-server version of the game into docs/ (GitHub Pages serves that folder).
// Run after the server has filled data/stats.json and data/tracks.json:   node scripts/build-static.js
// Then upload/push the repo. Re-run whenever you change songs.js or refresh the stream numbers.
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "docs");
const AOS = require("../public/songs.js");
const load = (f) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8")); } catch { return {}; } };
const stats = load("data/stats.json"), tracks = load("data/tracks.json");
const num = (v) => (Number.isFinite(+v) && v !== null && v !== "" && +v >= 0 ? +v : null);

// stream numbers (only what the results screen shows)
const S = {};
for (const y of AOS.allYears) for (const s of AOS.list(y)) {
  const x = stats[s.id]; if (!x) continue;
  S[s.id] = { y: num(x.youtube && x.youtube.views), s: num(x.spotify && x.spotify.streams), d: x.asOf || null };
}
const tot = (id) => (S[id] ? (S[id].y || 0) + (S[id].s || 0) : 0); // total = YouTube + Spotify

// which 10 songs each year plays (same rule as server.js)
const yearsOf = (list) => list.map((y) => {
  const all = AOS.list(y), counted = all.every((s) => S[s.id] && S[s.id].d);
  const sorted = y >= 10000 && counted ? all.slice().sort((a, b) => tot(b.id) - tot(a.id)) : all, top = sorted.slice(0, 10);
  if (y >= 10000 && counted) for (const k of sorted.slice(10).filter((s) => s.keep)) { const i = top.map((s) => !!s.keep).lastIndexOf(false); if (i < 0) break; top.splice(i, 1); top.push(k); } // songs marked keep (they have votes) stay in; the lowest unmarked song makes room
  const ids = top.map((s) => s.id);
  const ids12 = y >= 10000 && counted ? ids.concat(sorted.filter((s) => !ids.includes(s.id)).slice(0, 2).map((s) => s.id)) : all.slice(0, 12).map((s) => s.id); // the 12-song game: the same 10 plus the next two
  return { year: y, ready: ids.length >= 3 && ids.every((id) => tot(id) > 0), count: ids.length, ids, ids12 };
});
const years = { anime: yearsOf(AOS.years), songs: yearsOf(AOS.songYears || []), endings: yearsOf(AOS.edYears || []) };

// song clips found by the server (pins in songs.js win, same as server.js)
const T = {};
let missing = [];
for (const y of AOS.allYears) for (const s of AOS.list(y)) {
  if (s.preview) { T[s.id] = { preview: s.preview, art: s.art || "", source: "manual" }; continue; }
  if (s.yt) { T[s.id] = { yt: s.yt, source: "youtube", pinned: true }; continue; }
  const c = tracks[s.id], h = c && c.v === 2 && c.hit;
  const pin = s.itunes || (s.deezer && "deezer:" + s.deezer) || null;
  if (!h || (pin ? h.pin !== pin && !(h.pinned && !h.pin && h.source === (s.itunes ? "itunes" : "deezer")) : h.pinned)) { if (!pin && !s.ytv) missing.push(s.id); continue; } // the browser looks up pins itself
  T[s.id] = { preview: h.preview, yt: h.yt, art: h.art, source: h.source };
}

fs.mkdirSync(OUT, { recursive: true });
for (const f of ["app.js", "style.css", "songs.js", "links.js", "logo.webp", "og.png"]) fs.copyFileSync(path.join(ROOT, "public", f), path.join(OUT, f));
fs.copyFileSync(path.join(ROOT, "static", "static-api.js"), path.join(OUT, "static-api.js"));
fs.cpSync(path.join(ROOT, "public", "fonts"), path.join(OUT, "fonts"), { recursive: true }); // the fonts, served with the site
if (!fs.existsSync(path.join(OUT, "config.js"))) fs.copyFileSync(path.join(ROOT, "static", "config.example.js"), path.join(OUT, "config.js")); // never overwrite your keys
const html = fs.readFileSync(path.join(ROOT, "public", "index.html"), "utf8")
  .replace(/<script src="songs\.js"><\/script>/, '<script src="songs.js"></script>\n<script src="config.js"></script>\n<script src="game-data.js"></script>\n<script src="static-api.js"></script>');
if (!html.includes("static-api.js")) throw new Error('index.html has no <script src="songs.js"></script> line to add the static scripts after');
fs.writeFileSync(path.join(OUT, "index.html"), html);
fs.writeFileSync(path.join(OUT, "game-data.js"), "// Made by scripts/build-static.js on " + new Date().toISOString().slice(0, 10) + ". Do not edit by hand.\nwindow.GAME_DATA = " + JSON.stringify({ years, stats: S, tracks: T }) + ";\n");
fs.writeFileSync(path.join(OUT, ".nojekyll"), ""); // tells GitHub Pages to serve the files as they are

const ready = (m) => years[m].filter((y) => y.ready).length + "/" + years[m].length;
console.log(`docs/ built: ${Object.keys(S).length} songs with numbers, ${Object.keys(T).length} clips, years ready: anime ${ready("anime")}, songs ${ready("songs")}, endings ${ready("endings")}.`);
if (missing.length) console.log(`No clip saved for ${missing.length} song(s); the game will search for them in the browser: ${missing.slice(0, 8).join(", ")}${missing.length > 8 ? "…" : ""}`);
