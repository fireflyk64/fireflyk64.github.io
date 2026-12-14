// app.js: the page. Draws the city, takes the player's hand, runs the room.
//
// Micropolis Together, a modified version of Micropolis. GPL-3.0-or-later
// with the additional terms of MicropolisGPLLicenseNotice.md.

import { heights, modelHeights, sprite } from "./upright.js";
import { MODELS } from "./models.js";
import { phone, lookAtPhone, within, toolRail, fullScreenButton, askInstead } from "./phone.js";
import { Sim, S, EV, TOOL, TOOL_SIZE, TOOL_COST, WORLD_W, WORLD_H, bytesToBase64, CITY_FILE_BYTES, CITY_FILE_BYTES_MOP, MACBINARY_BYTES, base64ToBytes } from "./sim.js";
import { Session } from "./session.js";
import { joinRoom, CODE_RE } from "./net.js";
import { MESSAGES, ZONE_KINDS, ZONE_LEVELS } from "./strings.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const TILE = 16, DPW = WORLD_W * TILE, DPH = WORLD_H * TILE; // one district in map pixels
let MAP_PW = DPW, MAP_PH = DPH;                               // the whole world: districts side by side
const PAN = -1; // the hand: not an engine tool
const PWRBIT = 0x8000, ZONEBIT = 0x0400, LOMASK = 0x03ff, LIGHTNING = 827;
const COLORS = ["#ff6b6b", "#4dabf7", "#ffd43b", "#69db7c", "#da77f2", "#ffa94d", "#38d9a9", "#f783ac",
  "#a9e34b", "#748ffc", "#e599f7", "#66d9e8", "#ffc078", "#c0eb75", "#91a7ff", "#fcc2d7"];
const colorOf = (id) => COLORS[((id % COLORS.length) + COLORS.length) % COLORS.length];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const money = (n) => (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US");
const TOOLS = [
  [PAN, "", "Move the map"],
  [TOOL.BULLDOZER, "bulldozer", "Bulldozer"], [TOOL.QUERY, "query", "Query: what is here"],
  [TOOL.ROAD, "road", "Road"], [TOOL.WIRE, "wire", "Power line"],
  [TOOL.RAILROAD, "railroad", "Rail"], [TOOL.PARK, "park", "Park"],
  [TOOL.RESIDENTIAL, "residential", "Residential zone"], [TOOL.COMMERCIAL, "commercial", "Commercial zone"],
  [TOOL.INDUSTRIAL, "industrial", "Industrial zone"], [TOOL.POLICESTATION, "policestation", "Police station"],
  [TOOL.FIRESTATION, "firestation", "Fire station"], [TOOL.COALPOWER, "coalpower", "Coal power plant"],
  [TOOL.NUCLEARPOWER, "nuclearpower", "Nuclear power plant"], [TOOL.STADIUM, "stadium", "Stadium"],
  [TOOL.SEAPORT, "seaport", "Seaport"], [TOOL.AIRPORT, "airport", "Airport"],
];
const CITIES = ["about", "badnews", "bluebird", "bruce", "deadwood", "finnigan", "freds", "haight", "happisle", "joffburg",
  "kamakura", "kobe", "kowloon", "kyoto", "linecity", "med_isle", "ndulls", "neatmap", "radial", "senri", "southpac",
  "splats", "wetcity", "yokohama"];
const SCENARIOS = [["dullsville", "Dullsville 1900: boredom"], ["san_francisco", "San Francisco 1906: earthquake"],
  ["hamburg", "Hamburg 1944: bombing"], ["bern", "Bern 1965: traffic"], ["tokyo", "Tokyo 1957: monster"],
  ["detroit", "Detroit 1972: crime"], ["boston", "Boston 2010: meltdown"], ["rio_de_janeiro", "Rio 2047: flooding"]];
const CLASSES = ["Village", "Town", "City", "Capital", "Metropolis", "Megalopolis"];
const PROBLEMS = ["Crime", "Pollution", "Housing costs", "Taxes", "Traffic", "Unemployment", "Fires"];
const LEVELS = ["Easy", "Medium", "Hard"];

// Districts are named like squares on a map: A1 is the top left one.
const distName = (d) => String.fromCharCode(65 + (d % sim.gw)) + (1 + Math.floor(d / sim.gw));
const isWorld = () => sim.gw * sim.gh > 1;

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* private mode */ } },
};
const loadImage = (src) => new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("cannot load " + src)); i.src = src; });
const randomSeed = () => 1 + Math.floor(Math.random() * 0x7ffffffe);
const cleanText = (s, n) => (typeof s === "string" ? s : "").replace(/[^\x20-\x7e]/g, "").trim().slice(0, n);

// Saved cities live in IndexedDB: a world of 64 districts is too much for localStorage.
const db = await new Promise((ok) => {
  try {
    const r = indexedDB.open("micropolis-together", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => ok(r.result);
    r.onerror = r.onblocked = () => ok(null);
  } catch { ok(null); }
});
const saves = {
  get(k) {
    return new Promise((ok) => {
      if (!db) return ok(null);
      try {
        const r = db.transaction("kv").objectStore("kv").get(k);
        r.onsuccess = () => ok(r.result ?? null);
        r.onerror = () => ok(null);
      } catch { ok(null); }
    });
  },
  set(k, v) { if (db) try { db.transaction("kv", "readwrite").objectStore("kv").put(v, k); } catch { /* full or closing */ } },
};

// ---------------------------------------------------------------- start

const view = $("view"), ctx = view.getContext("2d");
const mini = $("mini"), mctx = mini.getContext("2d");
const [tilesImg, pixelsImg, sim] = await Promise.all([loadImage("img/tiles.png"), loadImage("img/tiles_pixels.png"), Sim.create()]);

let room = null;            // { code, selfId, leave } while in a lobbylink room
let myName = cleanText(params.get("name") || store.get("mt-name") || "", 20) || "Mayor " + (100 + Math.floor(Math.random() * 900));
const peers = new Map();    // id -> { name, x, y, tool, at }
const news = [];
const seen = []; // the districts drawn in the last frame
let soundOn = store.get("mt-sound") !== "0";
let shakeUntil = 0;

const session = new Session(sim, {
  onState: () => { roomDirty = true; },
  onOther: onPeerMessage,
  log: (t) => { console.log("[session] " + t); },
});
sim.onEvent = onSimEvent;

// ---------------------------------------------------------------- the map picture

// Each district in view is kept drawn in a canvas of its own, and each frame only
// its tiles that changed are redrawn. Zoomed far out, a district is drawn with
// 4-pixel tiles instead, so that the whole world costs little.
const SMALL = 4;
// Bare ground is drawn a quieter tan than the sheet's salmon (the user, 2026-12-12: "the dirt should also be a bit
// more subtle -- more like the macintosh version"). The sheet itself is untouched: shapes are still read from it.
const softTiles = document.createElement("canvas");
softTiles.width = tilesImg.width; softTiles.height = tilesImg.height;
{
  const g = softTiles.getContext("2d", { willReadFrequently: true });
  g.drawImage(tilesImg, 0, 0);
  const im = g.getImageData(0, 0, softTiles.width, softTiles.height), a = im.data;
  for (let o = 0; o < a.length; o += 4) if (a[o] === 0xcc && a[o + 1] === 0x7f && a[o + 2] === 0x66) { a[o] = 0xb9; a[o + 1] = 0x97; a[o + 2] = 0x72; }
  g.putImageData(im, 0, 0);
}
const smallTiles = document.createElement("canvas");
smallTiles.width = tilesImg.width / (TILE / SMALL); smallTiles.height = tilesImg.height / (TILE / SMALL);
{
  const g = smallTiles.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(softTiles, 0, 0, smallTiles.width, smallTiles.height);
}
// Rails that go corner after corner run diagonally (the user, 2026-12-13: "when the trains go diagonal, recognize that
// ... could we make the tracks realize that too and look diagonal somehow"). A corner piece next to another corner is
// drawn as a straight piece from the middle of one edge to the middle of the other, so a staircase of them is one
// line at 45 degrees. Four pieces, for the corners 228 (north and east), 229 (east and south), 230 (south and west)
// and 231 (north and west), numbered DIAG + 0..3 in a picture's record of what it drew. The city's tiles are untouched.
const DIAG = 1024, CURVE_FIRST = 228, CURVE_LAST = 231;
const CURVE_ENDS = [[[0, -1], [1, 0]], [[1, 0], [0, 1]], [[0, 1], [-1, 0]], [[0, -1], [-1, 0]]]; // the two neighbours each corner joins
const diagTiles = document.createElement("canvas"), diagSmall = document.createElement("canvas");
diagTiles.width = 4 * TILE; diagTiles.height = TILE; diagSmall.width = 4 * SMALL; diagSmall.height = SMALL;
{
  const g = diagTiles.getContext("2d"), im = g.createImageData(4 * TILE, TILE), a = im.data;
  const GROUND = [0xb9, 0x97, 0x72], TIE = [153, 127, 76], RAIL = [127, 127, 127], EDGE = [63, 63, 63], DARK = [104, 84, 50];
  for (let k = 0; k < 4; k++) for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
    const X = k === 2 || k === 3 ? 15 - x : x, Y = k === 1 || k === 2 ? 15 - y : y, u = X - Y, v = (X + Y) & 3; // as the north and east piece
    // Where one piece ends the next goes on, turned half round: a line at u there is at 16 - u, a tie at v is at 2 - v.
    // So the rails are at 4 and 12 with their dark sides inward, and a tie is the same from both sides.
    const c = u === 4 || u === 12 ? RAIL : u === 5 || u === 11 ? EDGE : u >= 2 && u <= 14 ? (v === 1 ? TIE : v === 3 ? GROUND : DARK) : GROUND;
    a.set(c, (y * 4 * TILE + k * TILE + x) * 4); a[(y * 4 * TILE + k * TILE + x) * 4 + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  const h = diagSmall.getContext("2d");
  h.imageSmoothingQuality = "high";
  h.drawImage(diagTiles, 0, 0, diagSmall.width, diagSmall.height);
}
const isCurve = (t) => { t &= LOMASK; return t >= CURVE_FIRST && t <= CURVE_LAST; };
/** What a tile of rail is drawn as: itself, or for a corner with a corner at one of its two ends, the diagonal piece. */
function railPiece(t, x, y, tileAt) {
  if (t < CURVE_FIRST || t > CURVE_LAST) return t;
  const ends = CURVE_ENDS[t - CURVE_FIRST];
  return isCurve(tileAt(x + ends[0][0], y + ends[0][1])) || isCurve(tileAt(x + ends[1][0], y + ends[1][1])) ? DIAG + t - CURVE_FIRST : t;
}
const worldTile = (x, y) => sim.tile(x, y);

// ---- what the weather leaves on the ground
//
// Snow piles up while it snows and melts afterwards; rain leaves puddles that dry (the user, 2026-12-13: "I want to see
// the snow pile up a bit if possible or puddles of water"). Both are laid over the tiles as they are drawn, out of
// pictures made here that run on from tile to tile, so no two stretches of ground look alike: one for open ground,
// one for roads, rails and wires (ploughed: less snow), one for trees and buildings seen flat. Water takes neither.
// This page's picture only, like the rest of the sky.
const COVER = 512, SNOW_STEPS = 8, WET_STEPS = 4;
/** Noise that repeats every size pixels, each value its rank among all of them: n < f is true of the fraction f. */
function rankedNoise(size, cells, seed) {
  const n = new Float32Array(size * size);
  let weight = 1;
  for (const c of cells) {
    const grid = new Float32Array(c * c);
    for (let i = 0; i < grid.length; i++) grid[i] = hash01(seed + i * 31 + c * 7919);
    const step = size / c, ease = (t) => t * t * (3 - 2 * t);
    for (let y = 0; y < size; y++) {
      const gy = y / step, y0 = Math.floor(gy), fy = ease(gy - y0), r0 = (y0 % c) * c, r1 = ((y0 + 1) % c) * c;
      for (let x = 0; x < size; x++) {
        const gx = x / step, x0 = Math.floor(gx), fx = ease(gx - x0), c0 = x0 % c, c1 = (x0 + 1) % c;
        n[y * size + x] += weight * ((grid[r0 + c0] * (1 - fx) + grid[r0 + c1] * fx) * (1 - fy) + (grid[r1 + c0] * (1 - fx) + grid[r1 + c1] * fx) * fy);
      }
    }
    weight *= 0.5;
  }
  const BINS = 4096, count = new Float64Array(BINS + 1); // every value is under 2
  for (let i = 0; i < n.length; i++) count[Math.floor(n[i] * BINS / 2) + 1]++;
  for (let b = 1; b <= BINS; b++) count[b] += count[b - 1];
  for (let i = 0; i < n.length; i++) n[i] = count[Math.floor(n[i] * BINS / 2)] / n.length;
  return n;
}
let driftNoise = null, puddleNoise = null, roofNoise = null; // made when first wanted
const ROOF = 64; // the snow on roofs: a small picture of its own
const coverPictures = new Map(); // snow step * 8 + wet step -> [open ground, roads, trees and buildings] or null
let coverKey = 0;
function coverPicture(key) {
  let pics = coverPictures.get(key);
  if (pics) return pics;
  if (coverPictures.size >= 6) { for (const ps of coverPictures.values()) for (const c of ps) c.width = c.height = 0; coverPictures.clear(); }
  if (!driftNoise) { driftNoise = rankedNoise(COVER, [12, 24, 64], 11); puddleNoise = rankedNoise(COVER, [40, 80], 23); }
  const snow = (key >> 3) / SNOW_STEPS, wet = (key & 7) / WET_STEPS;
  // [how much of the ground the snow covers, how thick it lies, whether puddles stand] for the three kinds of ground
  // A road has no puddles: wet, it is darker and shines in patches (the user, 2026-12-13: "the puddles on the road look
  // a bit much. Maybe the road should just have a texture that looks wet").
  const kinds = [[snow, 0.94, 1], [Math.max(0, snow - 0.25) * 0.9, 0.6, 2], [snow * 0.9, 0.66, 0]];
  pics = kinds.map(([cover, thick, ground]) => {
    const pools = ground === 1;
    const c = document.createElement("canvas");
    c.width = c.height = COVER;
    const g = c.getContext("2d"), im = g.createImageData(COVER, COVER), a = im.data, pool = wet * 0.07;
    for (let i = 0, o = 0; i < COVER * COVER; i++, o += 4) {
      const d = driftNoise[i], q = puddleNoise[i];
      if (d < cover) { a[o] = 238; a[o + 1] = 243; a[o + 2] = 250; a[o + 3] = 255 * thick * (d > cover - 0.07 ? 0.55 : 1); } // thin at its edge
      else if (pools && q < pool) { const rim = q > pool * 0.72; a[o] = rim ? 150 : 84; a[o + 1] = rim ? 178 : 116; a[o + 2] = rim ? 214 : 172; a[o + 3] = rim ? 150 : 215; }
      else if (pools && wet) { a[o] = 14; a[o + 1] = 24; a[o + 2] = 44; a[o + 3] = 18 * wet; } // wet ground is darker
      else if (ground === 2 && wet) {
        if (hash01(i) < 0.012 * wet) { a[o] = 225; a[o + 1] = 234; a[o + 2] = 248; a[o + 3] = 110; }         // a glint
        else if (q < 0.34 * wet) { a[o] = 150; a[o + 1] = 172; a[o + 2] = 210; a[o + 3] = q < 0.2 * wet ? 46 : 26; } // the sky in the wet
        else { a[o] = 6; a[o + 1] = 10; a[o + 2] = 22; a[o + 3] = 64 * wet; }
      }
    }
    g.putImageData(im, 0, 0);
    return c;
  });
  coverPictures.set(key, pics);
  return pics;
}
/** Which of the cover's pictures goes over a tile: 0 open ground, 1 roads, rails and wires, 2 trees and buildings; -1 none (water, fire, floods). */
// The game has eight kinds of church, and the sheet of tiles has the picture of one: tiles 956 to 1018 (churches 1 to 7, nine
// tiles each) are past its end. They were drawn as bare ground -- the user, 2026-12-13: "sometimes residential zones do not
// render on any player.... they are there cus you can't build there. but they just do not appear--maybe a sprite is missing".
// Every church is drawn as the first (tiles 414 to 422).
const pictured = (t) => (t >= 956 ? (t <= 1018 ? 414 + (t - 956) % 9 : 0) : t);
function coverKind(t) {
  if (t >= DIAG) return 1;
  if (t < 2 || (t >= 44 && t <= 47) || (t >= 840 && t <= 843)) return 0;
  if (t <= 20 || (t >= 48 && t <= 63) || t === 208 || t === 209 || t === 224 || t === 225) return -1;
  if (t <= 43) return 2;
  if (t <= 238) return 1;
  return 2;
}

const pictures = new Map(); // district * 2 + small -> { canvas, ctx, drawn, used }
let frameNo = 0;
const MAX_FULL_PICTURES = 9, COVER_STRIP = 6; // columns of the districts' pictures given their new snow or puddles in one frame
let sweepLeft = 0;

function picture(d, small, blink) {
  const key = d * 2 + (small ? 1 : 0), px = small ? SMALL : TILE;
  let p = pictures.get(key);
  if (!p) {
    const canvas = document.createElement("canvas");
    canvas.width = WORLD_W * px; canvas.height = WORLD_H * px;
    p = { canvas, ctx: canvas.getContext("2d"), drawn: new Uint16Array(WORLD_W * WORLD_H).fill(0xffff), used: 0, small, cover: coverKey, sweep: WORLD_W, sweepKey: coverKey };
    pictures.set(key, p);
  }
  // Seen from far off, many districts are on the screen at once and each is a few pixels a tile: they take turns to be
  // brought up to date, one a frame, or a busy world of cities slows the whole page to a crawl.
  const turns = small ? Math.min(60, seen.length) : 0;
  if (turns > 1 && p.used && (frameNo + d) % turns) { p.used = frameNo; return p.canvas; }
  p.used = frameNo;
  // The snow or the puddles have changed: all of it again, a strip a frame (the whole of every district at once was a stop of
  // several frames, every few seconds while it rained or snowed).
  if (p.cover !== coverKey && (p.sweepKey !== coverKey || p.sweep >= WORLD_W)) { p.sweepKey = coverKey; p.sweep = 0; }
  if (p.sweep < WORLD_W && sweepLeft > 0) {
    const to = Math.min(WORLD_W, p.sweep + sweepLeft);
    sweepLeft -= to - p.sweep;
    p.drawn.fill(0xffff, p.sweep * WORLD_H, to * WORLD_H);
    p.sweep = to;
    if (to === WORLD_W) p.cover = p.sweepKey;
  }
  const map = sim.maps[d], drawn = p.drawn, g = p.ctx, src = small ? smallTiles : softTiles, diag = small ? diagSmall : diagTiles;
  const cover = coverKey ? coverPicture(coverKey) : null, bx = (d % sim.gw) * WORLD_W, by = Math.floor(d / sim.gw) * WORLD_H;
  for (let x = 0, i = 0; x < WORLD_W; x++) {
    for (let y = 0; y < WORLD_H; y++, i++) {
      const v = map[i];
      let t = v & LOMASK;
      if (blink && (v & ZONEBIT) && !(v & PWRBIT)) t = LIGHTNING;
      t = pictured(t);
      if (t >= CURVE_FIRST && t <= CURVE_LAST) t = railPiece(t, bx + x, by + y, worldTile); // a corner of rail beside another corner: a piece of a diagonal
      if (drawn[i] !== t) {
        drawn[i] = t;
        if (t >= DIAG) g.drawImage(diag, (t - DIAG) * px, 0, px, px, x * px, y * px, px, px);
        else g.drawImage(src, (t & 15) * px, (t >> 4) * px, px, px, x * px, y * px, px, px);
        const kind = cover ? coverKind(t) : -1;
        if (kind >= 0) g.drawImage(cover[kind], ((bx + x) * TILE) % COVER, ((by + y) * TILE) % COVER, TILE, TILE, x * px, y * px, px, px);
      }
    }
  }
  return p.canvas;
}
// Drop the full-size pictures of districts that went out of view, oldest first.
function forgetPictures() {
  let full = [];
  for (const [key, p] of pictures) if (!p.small && p.used !== frameNo) full.push([key, p]);
  let n = 0;
  for (const p of pictures.values()) if (!p.small) n++;
  full.sort((a, b) => a[1].used - b[1].used);
  for (const [key, p] of full) {
    if (n <= MAX_FULL_PICTURES) break;
    p.canvas.width = p.canvas.height = 0;
    pictures.delete(key);
    n--;
  }
}
function forgetAllPictures() { for (const p of pictures.values()) p.drawn.fill(0xffff); }

const cam = { x: MAP_PW / 2, y: MAP_PH / 2, zoom: 1, iso: false }; // map pixel at the centre of the view; screen px per map px (CSS px); iso: the ground seen at an angle
try { cam.iso = localStorage.getItem("mt-iso") === "1"; } catch { /* no storage */ }
// The view is one linear map from map pixels (relative to the middle of the
// view) to screen pixels: plain scaling, or the classic 2:1 diamond, in which
// a tile is 32 x 16 at zoom 1. Only the drawing and the pointer use it; the
// city knows nothing of it.
// The angled view looks from the south-west, the side the game's pictures of buildings are drawn from.
const project = (dx, dy) => (cam.iso ? [(dx + dy) * cam.zoom, (dy - dx) * cam.zoom / 2] : [dx * cam.zoom, dy * cam.zoom]);
const unproject = (u, v) => (cam.iso ? [(u - 2 * v) / 2 / cam.zoom, (u + 2 * v) / 2 / cam.zoom] : [u / cam.zoom, v / cam.zoom]);
const toScreen = (mx, my) => { const [u, v] = project(mx - cam.x, my - cam.y); return [u + vw / 2, v + vh / 2]; };
const toMap = (sx, sy) => { const [dx, dy] = unproject(sx - vw / 2, sy - vh / 2); return [cam.x + dx, cam.y + dy]; };
/** Move the view so that map point (mx, my) is under screen point (sx, sy). */
function camPut(mx, my, sx, sy) { const [dx, dy] = unproject(sx - vw / 2, sy - vh / 2); cam.x = mx - dx; cam.y = my - dy; }
function setIso(on) {
  const follow = byKeys && handSeen();
  cam.iso = phone.on || !!on; // a phone's view is always the angled one
  const box = document.getElementById("isoBox");
  if (box) box.checked = cam.iso;
  const sky = document.getElementById("skyTop");
  if (sky) sky.hidden = !cam.iso; // the sky is the angled view's
  try { if (!phone.on) localStorage.setItem("mt-iso", cam.iso ? "1" : "0"); } catch { /* no storage */ }
  cam.zoom = Math.max(minZoom(), cam.zoom);
  clampCam();
  if (follow) followPointer(); // the keys' pointer stays in view
}
const ZOOMS = [0.03125, 0.046875, 0.0625, 0.09375, 0.125, 0.1875, 0.25, 0.375, 0.5, 0.75, 1, 1.5, 2, 3, 4];
// far enough out to see all of it; at an angle the map is twice as wide on the screen
const minZoom = () => (isWorld() ? (cam.iso ? 0.03125 : 0.0625) : cam.iso ? 0.125 : 0.25);
const PHONE_ZOOM = 1.5; // a tile is 48 x 24 then, which a finger can hit
let worldKey = "";
// The size of the world can change under us: a new city, a loaded one, the room's.
function sizeWorld() {
  const key = sim.gw + "x" + sim.gh;
  MAP_PW = sim.gw * DPW; MAP_PH = sim.gh * DPH;
  if (key === worldKey) return;
  const first = !worldKey;
  worldKey = key;
  forgetAllPictures();
  if (isWorld()) { // start in a district near the middle, close enough to build
    cam.x = (Math.floor(sim.gw / 2) + 0.5) * DPW; cam.y = (Math.floor(sim.gh / 2) + 0.5) * DPH; cam.zoom = 0.5;
  } else {
    cam.x = MAP_PW / 2; cam.y = MAP_PH / 2;
    if (!first) cam.zoom = 1;
  }
  if (phone.on) cam.zoom = PHONE_ZOOM;
}
// The district under the middle of the view: the one the bar and the dialogs speak of.
function focusDistrict() {
  const dx = Math.min(sim.gw - 1, Math.max(0, Math.floor(cam.x / DPW))), dy = Math.min(sim.gh - 1, Math.max(0, Math.floor(cam.y / DPH)));
  return dy * sim.gw + dx;
}
let dpr = 1, vw = 1, vh = 1;

function resize() {
  dpr = Math.min(phone.on ? 2 : 3, window.devicePixelRatio || 1);
  vw = Math.max(1, view.clientWidth); vh = Math.max(1, view.clientHeight); // its own pixels: the page may be turned
  const w = Math.round(vw * dpr), h = Math.round(vh * dpr);
  if (view.width !== w || view.height !== h) { view.width = w; view.height = h; }
}
function clampCam() {
  // The middle of the view stays on the map, so the map's edge can come as far as the middle of the screen -- the user, 2026-12-13:
  // "it would be nice to be able to scroll up to 50% off the edge to make it easier to click stuff in the center of the screen"
  cam.x = Math.min(MAP_PW, Math.max(0, cam.x)); cam.y = Math.min(MAP_PH, Math.max(0, cam.y));
}
function zoomAt(sx, sy, z) {
  z = Math.min(ZOOMS[ZOOMS.length - 1], Math.max(minZoom(), z));
  const [mx, my] = toMap(sx, sy);
  cam.zoom = z;
  camPut(mx, my, sx, sy);
  clampCam();
}
function zoomStep(dir, sx = vw / 2, sy = vh / 2) {
  let i = 0;
  for (let k = 0; k < ZOOMS.length; k++) if (Math.abs(ZOOMS[k] - cam.zoom) < Math.abs(ZOOMS[i] - cam.zoom)) i = k;
  zoomAt(sx, sy, ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, i + dir))]);
}
function goTo(tx, ty) { cam.x = tx * TILE + 8; cam.y = ty * TILE + 8; clampCam(); }

const spriteImages = new Map();
function spriteImage(type, frame) {
  const key = type + "_" + (frame - 1);
  let e = spriteImages.get(key);
  if (!e) {
    e = { img: new Image(), ok: false };
    e.img.onload = () => { e.ok = true; };
    e.img.src = "img/sprite_" + key + ".png";
    spriteImages.set(key, e);
  }
  return e.ok ? e.img : null;
}

function toolRect(tool, tx, ty) {
  const n = tool === PAN ? 1 : TOOL_SIZE[tool], off = n >= 3 ? 1 : 0;
  return [tx - off, ty - off, n];
}
// A building has to stand inside one district.
const spansBorder = (rx, ry, n) => Math.floor(rx / WORLD_W) !== Math.floor((rx + n - 1) / WORLD_W) || Math.floor(ry / WORLD_H) !== Math.floor((ry + n - 1) / WORLD_H);

// ---------------------------------------------------------------- buildings that stand up
//
// Seen at an angle, buildings stand up (upright.js reads their shapes out of
// the game's own pictures). The ground, with everything flat on it, is drawn
// first, then the buildings from the back of the view to the front, so the
// near ones hide the far ones. Footprints are squares that do not overlap,
// for which the order of their centres along the line of sight is exact.

/** Tiles along a side of the building whose centre tile is t; 0 if it is no building. */
function buildingSide(t) {
  if ((t >= 265 && t <= 422) || (t >= 436 && t <= 609) || (t >= 625 && t <= 692) || t === 765 || t === 774) return 3;
  if (t === 698 || t === 750 || t === 784 || t === 816 || (t >= 800 && t <= 810)) return 4;
  if (t === 716) return 6;
  return 0;
}
const HOUSE_FIRST = 249, HOUSE_LAST = 260; // single houses on a tile of their own
const sheet = (() => { // the tile sheet's colours, to read the buildings' shapes from
  const c = document.createElement("canvas");
  c.width = tilesImg.width; c.height = tilesImg.height;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(tilesImg, 0, 0);
  return g.getImageData(0, 0, c.width, c.height).data;
})();
// What the user said of particular buildings, looking at them one by one (2026-12-11), as far as
// the reading of the pictures can be steered: see heights() in upright.js for what each word does.
const BUILDING_NOTES = {
  490: { minZ: 4 },                         // the connector is grass at ground level, not a building
  499: { maxZ: 8, others: 5 },              // a 3 storey upside-down U with a simple block coming up in it
  508: { minZ: 8 },                         // the grey is roads at street level, not roofs
  526: { maxZ: 4 },                         // a shopping mall: two storeys only
  535: { maxZ: 8, others: 5, cone: true },  // a 3 storey L with a round tower under a cone roof
  544: { equalTall: 1, others: 5 },         // two towers of equal height on a low 3 storey base
  553: { others: 4, pyramids: true },       // a big 2 storey base with pyramid roofs, a tall tower in the middle
  562: { equalTall: 1, others: 6 },         // mostly a plain rectangle; a right section of 3 or 4 storeys
  571: { maxZ: 3 },                         // a very low convenience store
  580: { maxZ: 5, gable: true },            // a bank: 2 or 3 storeys under an angled roof
  589: { equalTall: 2, others: 4 },         // a C, its left part a storey taller than the rest
  598: { taper: true },                     // each floor set in from the one below: a stepped pyramid
  634: { gable: true },                     // a warehouse with a symmetric roof
};
const shapes = new Map(); // centre tile -> heights of its roofs (at most one per kind of building: under 200)
// Machinery that moves follows the engine's own animation of its tile: 625's pump tile (its top left one) runs
// through 852 to 859 while the zone has power, and its pistons go in and out with it. Lights blink by the clock.
const PUMP_FIRST = 852, PUMP_LAST = 859;
const BLINKING = new Set(Object.keys(MODELS).filter((t) => MODELS[t].some((s) => s.blink)).map(Number));
const ROUND_TOWERS = new Set([391, 607]); // the round buildings whose windows light at night (the user, 2026-12-12: "only a few key cylinders"): the residential pair, the office tower
const MODEL_OF = { 800: 784 }; // a stadium with a game on is the stadium
const blinkNow = () => (Math.floor(performance.now() / 600) & 1) === 1;
function shapeOf(t, n, frame = -1, blink = false) {
  const key = t + (frame + 1) * 4096 + (blink ? 65536 : 0);
  let H = shapes.get(key);
  if (H) return H;
  if (shapes.size >= 600) shapes.clear(); // kinds of building, times the frames of the few that move
  const side = n * TILE, C = new Int32Array(side * side), first = n === 1 ? t : t - n - 1;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const id = first + r * n + c, tx = (id & 15) * TILE, ty = (id >> 4) * TILE;
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const o = ((ty + y) * tilesImg.width + tx + x) * 4;
      C[(r * TILE + y) * side + c * TILE + x] = (sheet[o] << 16) | (sheet[o + 1] << 8) | sheet[o + 2];
    }
  }
  const model = MODELS[MODEL_OF[t] || t];
  if (model) { H = modelHeights(model, side, undefined, { frame, blink, C, roundWindows: ROUND_TOWERS.has(t) }); shapes.set(key, H); return H; } // modelled by hand: see models.js
  H = heights(C, side, n === 1 ? 3 : t === 716 ? 6 : t === 784 || (t >= 800 && t <= 810) ? 8 : t === 698 ? 10 : t === 750 || t === 816 ? 16 : undefined, BUILDING_NOTES[t]); // the big flat places are mostly paving
  shapes.set(key, H);
  return H;
}
// The walls: enhanced (storeys redrawn at their real size) or exactly the picture's pixels, stretched. Key X.
let exactArt = false;
try { exactArt = localStorage.getItem("mt-exact-art") === "1"; } catch { /* no storage */ }
function setExactArt(on) { exactArt = !!on; try { localStorage.setItem("mt-exact-art", exactArt ? "1" : "0"); } catch { /* no storage */ } }

// ---- the sky: light, time of day and weather
//
// The angled view is lit (the user, 2026-12-12: "In isometric view lets also export the normal map -- this will let us
// have realistic lighting ... also weather might be nice and day/night cycles"). Each standing building's picture comes
// with the way every pixel faces (upright.js), so the sun can light roofs and the two walls differently as it moves from
// east to west; the ground takes the light of a flat thing; at night some windows are lit. This page's picture only:
// nothing here is part of the city. The time of day and the weather come from the clock, so players see the same sky.
const DAY_MS = 8 * 60 * 1000, SPELL_MS = 2 * 60 * 1000; // a day and night; how long one kind of weather lasts
const SKIES = ["cycle", "noon", "evening", "night", "newmoon", "off"], WEATHERS = ["auto", "clear", "cloud", "rain", "snow", "fog"];
const SKY_NAMES = { cycle: "day and night in turn", noon: "noon", evening: "evening", night: "night", newmoon: "new moon: a dark night", off: "no lighting" };
const WEATHER_NAMES = { auto: "as it comes", clear: "clear", cloud: "overcast", rain: "rain", snow: "snow", fog: "fog" };
let skyMode = SKIES.includes(store.get("mt-sky")) ? store.get("mt-sky") : "cycle";
let weatherMode = WEATHERS.includes(store.get("mt-weather")) ? store.get("mt-weather") : "auto";
let showNormals = false; // the normal map itself, instead of the lit picture (key N)
const light = { key: "off", on: false, L: [0, 0, 1], sun: [0, 0, 0], amb: [1, 1, 1], ground: [1, 1, 1], night: 0, shadow: 0, weather: "clear", snow: 0, wet: 0 };
// How much snow lies and how wet the ground is, 0 to 1: they come while it snows or rains and go afterwards.
const SNOW_MS = 50000, MELT_MS = 70000, SOAK_MS = 20000, DRY_MS = 80000;
const lying = { snow: 0, wet: 0, at: 0 };
const hash01 = (n) => { n = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); n ^= n >>> 13; n = Math.imul(n, 0xc2b2ae35); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
function weatherNow() {
  if (weatherMode !== "auto") return weatherMode;
  const r = hash01(Math.floor(Date.now() / SPELL_MS)), month = Math.floor(sim.st[S.CITY_TIME] / 4) % 12, winter = month === 11 || month < 2;
  if (r < 0.5) return "clear";
  if (r < 0.7) return "cloud";
  if (r < 0.9) return winter ? "snow" : "rain";
  return "fog";
}
function updateLight() {
  light.on = cam.iso && (skyMode !== "off" || showNormals);
  const lit = light.on && !showNormals, w = lit ? weatherNow() : "clear";
  // what lies on the ground (it stays as it is while the sky is not shown)
  const nowMs = performance.now(), dt = Math.min(1000, nowMs - lying.at);
  lying.at = nowMs;
  if (lit) {
    const melting = w !== "snow" && lying.snow > 0;
    lying.snow = Math.max(0, Math.min(1, lying.snow + (w === "snow" ? dt / SNOW_MS : -dt / (w === "rain" ? MELT_MS / 3 : MELT_MS))));
    lying.wet = Math.max(0, Math.min(1, lying.wet + (w === "rain" ? dt / SOAK_MS : -dt / DRY_MS)));
    if (melting) lying.wet = Math.max(lying.wet, 0.5); // melting snow leaves puddles
  }
  const snowStep = lit ? Math.round(lying.snow * SNOW_STEPS) : 0, wetStep = lit ? Math.round(lying.wet * WET_STEPS) : 0;
  coverKey = snowStep * 8 + wetStep;
  light.snow = snowStep / SNOW_STEPS; light.wet = wetStep / WET_STEPS;
  if (!light.on) { light.key = "off"; light.weather = "clear"; return; }
  if (showNormals) { light.key = "normals"; light.weather = "clear"; light.shadow = 0; light.night = 0; return; }
  const t = skyMode === "cycle" ? (Date.now() % DAY_MS) / DAY_MS : skyMode === "noon" ? 0.5 : skyMode === "evening" ? 0.725 : 0;
  const th = Math.PI * (t - 0.25) / 0.5, up = Math.sin(th);                 // the sun is up from a quarter to three quarters of the day
  const day = Math.max(0, Math.min(1, up * 3 + 0.2)), q = (v, n) => Math.round(v * n) / n;
  let L = up > -0.05 ? [Math.cos(th) * 0.9, 0.45, Math.max(0.14, up) * 1.3] : [-0.35, 0.4, 0.85]; // to the sun: east, then south, then west; or to the moon
  const len = Math.hypot(L[0], L[1], L[2]);
  L = L.map((v) => q(v / len, 14));
  const warm = 1 - Math.min(1, Math.max(0, up) * 2.2);                      // 1 on the horizon: the light goes orange
  // Bad weather takes some of the sun and gives most of it back as light from the whole sky, so a wet day is soft, not dark.
  const dim = { clear: 1, cloud: 0.55, rain: 0.42, snow: 0.5, fog: 0.5 }[w], lift = { clear: 1, cloud: 1, rain: 0.96, snow: 1.08, fog: 1.06 }[w];
  // The night is blue and bright enough to build in (the user, 2026-12-13: "at evening night maybe add some blue light
  // ... so it's still possible to play"): moonlight from the west, and a sky that still gives light.
  // With no moon it is as dark as it first was (the user, the same day: "I did like the dark night view. Maybe there should be a new moon option").
  const dimNight = skyMode === "newmoon", MOON = dimNight ? [0.1, 0.12, 0.2] : [0.17, 0.2, 0.3], NIGHT_SKY = dimNight ? [0.13, 0.16, 0.3] : [0.36, 0.44, 0.7];
  const sun = [1, 0.96 - 0.3 * warm, 0.88 - 0.5 * warm].map((v, k) => q(v * 0.66 * day * dim + MOON[k] * (1 - day), 32));
  const dusk = 4 * day * (1 - day); // the sun is low and lights little of the ground: the sky makes up for it
  const amb = NIGHT_SKY.map((v, k) => q((v + ([0.5, 0.53, 0.6][k] - v) * day + [0.16, 0.13, 0.12][k] * dusk) * lift + (1 - dim) * 0.3 * day, 32));
  light.L = L; light.sun = sun; light.amb = amb;
  light.ground = amb.map((v, k) => Math.min(1, v + sun[k] * Math.max(0, L[2])));
  light.night = day < 0.75 ? 1 : 0; // the lamps come on at dusk
  light.dark = q(1 - day, 10);
  light.shadow = q(day * (w === "clear" ? 0.3 : w === "cloud" ? 0.1 : 0), 20);
  light.weather = w;
  light.key = L.join() + sun.join() + amb.join() + light.night + "s" + snowStep;
}
// the ways pixels face, numbered as they are met (a few hundred at most), and what the light of the moment makes of each
const facing = new Map(), FACINGS = 4096, faceOf = new Int8Array(FACINGS * 3), litBy = new Float32Array(FACINGS * 3);
let litKey = "";
function facingIndex(nx, ny, nz) {
  const k = (nx << 16) | (ny << 8) | nz;
  let i = facing.get(k);
  if (i === undefined) {
    if (facing.size >= FACINGS - 1) return 0; // more ways than there is room for: that one is lit as the first
    i = facing.size; facing.set(k, i);
    faceOf[i * 3] = nx - 128; faceOf[i * 3 + 1] = ny - 128; faceOf[i * 3 + 2] = nz - 128;
    litKey = "";
  }
  return i;
}
const tones = new Map(); // a plain colour (of a train, a ship, a pole) in the light of the moment
function tone(hex) {
  if (!light.on || showNormals) return hex;
  let c = tones.get(hex);
  if (c === undefined) {
    if (tones.size > 400) tones.clear();
    const n = parseInt(hex.slice(1, 7), 16), g = light.ground;
    c = "rgb(" + Math.round(((n >> 16) & 255) * g[0]) + "," + Math.round(((n >> 8) & 255) * g[1]) + "," + Math.round((n & 255) * g[2]) + ")";
    tones.set(hex, c);
  }
  return c;
}
let relightUntil = 0; // this frame's time for relighting is up then
/** A building's picture in the light of the moment (done again only when the light has changed). */
function relight(sp) {
  if (sp.lit === light.key) return;
  // The light moves a step every few seconds, and then every building on the screen is due: a few milliseconds' worth a frame,
  // the rest keeping the light they had a moment longer, so the picture does not stop for it -- the user, 2026-12-13: "in
  // isometric view it's really hitching a lot ... it slows down every 5-10 seconds for a few frames"
  if (sp.lit !== null && performance.now() > relightUntil) return;
  sp.lit = light.key;
  const a = sp.albedo, n = sp.facing, gl = sp.glow, count = gl.length, img = sp.ctx.createImageData(sp.canvas.width, sp.canvas.height), out = img.data;
  if (light.key === "off") out.set(a);
  else if (showNormals) {
    for (let i = 0, o = 0; i < count; i++, o += 4) if (a[o + 3]) { const f = n[i] * 3; out[o] = faceOf[f] + 128; out[o + 1] = faceOf[f + 1] + 128; out[o + 2] = faceOf[f + 2] + 128; out[o + 3] = 255; }
  } else {
    if (litKey !== light.key) { // what each way of facing gets, once for all pictures
      litKey = light.key; tones.clear();
      const L = light.L, sun = light.sun, amb = light.amb;
      for (let i = 0; i < facing.size; i++) {
        const d = Math.max(0, (faceOf[i * 3] * L[0] + faceOf[i * 3 + 1] * L[1] + faceOf[i * 3 + 2] * L[2]) / 127);
        for (let k = 0; k < 3; k++) litBy[i * 3 + k] = amb[k] + sun[k] * d;
      }
    }
    const lamps = light.night, snow = light.snow, W = sp.canvas.width;
    if (snow && !roofNoise) roofNoise = rankedNoise(ROOF, [6, 12], 37);
    for (let i = 0, o = 0; i < count; i++, o += 4) {
      if (!a[o + 3]) continue;
      const f = n[i] * 3;
      if (lamps && gl[i] && gl[i] < 110) { out[o] = 255; out[o + 1] = 214; out[o + 2] = 130; } // somebody is at home
      else if (lamps && gl[i] === 255) { out[o] = 214; out[o + 1] = 160; out[o + 2] = 92; } // a low lamp by a door
      else if (snow && faceOf[f + 2] > 70) { // snow lies on what faces up: roofs, and the ground of the lot
        const d = roofNoise[((((i / W) | 0) >> 1) & (ROOF - 1)) * ROOF + (((i % W) >> 1) & (ROOF - 1))];
        const k = d < snow ? (d > snow - 0.07 ? 0.5 : 0.92) : 0;
        out[o] = (a[o] + (238 - a[o]) * k) * litBy[f]; out[o + 1] = (a[o + 1] + (243 - a[o + 1]) * k) * litBy[f + 1]; out[o + 2] = (a[o + 2] + (250 - a[o + 2]) * k) * litBy[f + 2];
      } else { out[o] = a[o] * litBy[f]; out[o + 1] = a[o + 1] * litBy[f + 1]; out[o + 2] = a[o + 2] * litBy[f + 2]; }
      out[o + 3] = 255;
    }
  }
  sp.ctx.putImageData(img, 0, 0);
}
/** The corners of the smallest shape with no dents that holds all the points, going round one way. */
function hull(pts) {
  pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lo = [], hi = [];
  for (const p of pts) { while (lo.length > 1 && turn(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (hi.length > 1 && turn(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop(); hi.push(p); }
  lo.pop(); hi.pop();
  return lo.concat(hi);
}
const groundTint = () => "rgb(" + light.ground.map((v) => Math.round(v * 255)).join(",") + ")";
function setSky(mode) { skyMode = mode; store.set("mt-sky", mode); for (const id of ["sky", "skyPick"]) if ($(id)) $(id).value = mode; }
function setWeather(mode) { weatherMode = mode; store.set("mt-weather", mode); for (const id of ["weather", "weatherPick"]) if ($(id)) $(id).value = mode; }
// After dusk the cars have their headlights on (the user, 2026-12-13, of the street lamps tried first: "don't look
// good ... I wonder if the car and train could have headlights instead"). The cars are part of the road tiles'
// pictures, so the lights are too: a sheet like the tile sheet, with a light at the front of every car and a short
// beam ahead of it, drawn over the traffic tiles. Which end is the front is read from where the car is in the next
// picture of the tile's animation (animate.cpp: 128 -> 112 -> 96 -> 80 -> 128, and the same from 192 for heavy traffic).
const LAMP = 64, lampGlow = document.createElement("canvas"); // a pool of light: the beam of a train
lampGlow.width = lampGlow.height = LAMP;
{
  const g = lampGlow.getContext("2d"), r = g.createRadialGradient(LAMP / 2, LAMP / 2, 0, LAMP / 2, LAMP / 2, LAMP / 2);
  r.addColorStop(0, "rgba(255,236,180,0.6)"); r.addColorStop(0.4, "rgba(255,220,150,0.22)"); r.addColorStop(1, "rgba(255,210,140,0)");
  g.fillStyle = r; g.fillRect(0, 0, LAMP, LAMP);
}
const TRAFFIC_FIRST = 80, TRAFFIC_LAST = 207;
let headlights = null;
function headlightSheet() {
  if (headlights) return headlights;
  headlights = document.createElement("canvas");
  headlights.width = tilesImg.width; headlights.height = tilesImg.height;
  const g = headlights.getContext("2d"), im = g.createImageData(headlights.width, headlights.height), out = im.data, Wd = tilesImg.width;
  const at = (t, x, y) => (((t >> 4) * TILE + y) * Wd + (t & 15) * TILE + x) * 4;
  const cars = (t) => { // the cars of a traffic tile: what is not in the empty road's picture, in pieces that touch
    const road = 64 + ((t - TRAFFIC_FIRST) & 15), mark = new Int8Array(TILE * TILE).fill(-1), found = [];
    const isCar = (x, y) => { const a = at(t, x, y), b = at(road, x, y); return sheet[a] !== sheet[b] || sheet[a + 1] !== sheet[b + 1] || sheet[a + 2] !== sheet[b + 2]; };
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      if (mark[y * TILE + x] >= 0 || !isCar(x, y)) continue;
      const px = [], todo = [[x, y]];
      mark[y * TILE + x] = found.length;
      while (todo.length) {
        const [cx, cy] = todo.pop();
        px.push([cx, cy]);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx, ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= TILE || ny >= TILE || mark[ny * TILE + nx] >= 0 || !isCar(nx, ny)) continue;
          mark[ny * TILE + nx] = found.length; todo.push([nx, ny]);
        }
      }
      found.push({ px, x: px.reduce((n, q) => n + q[0], 0) / px.length, y: px.reduce((n, q) => n + q[1], 0) / px.length });
    }
    return found;
  };
  for (let t = TRAFFIC_FIRST; t <= TRAFFIC_LAST; t++) {
    const first = t < 144 ? 80 : 144, next = t < first + 16 ? t + 48 : t - 16, then = cars(next);
    for (const car of cars(t)) {
      let best = null, far = 7;
      for (const c of then) { const d = Math.hypot(c.x - car.x, c.y - car.y); if (d > 0.5 && d < far) { far = d; best = c; } }
      if (!best) continue; // it leaves the tile, or stands still
      const vx = (best.x - car.x) / far, vy = (best.y - car.y) / far;
      let front = car.px[0];
      for (const q of car.px) if (q[0] * vx + q[1] * vy > front[0] * vx + front[1] * vy + 0.01) front = q;
      for (let k = 0; k < 4; k++) { // the lamp, then its beam on the road ahead
        const x = Math.round(front[0] + vx * k), y = Math.round(front[1] + vy * k);
        if (x < 0 || y < 0 || x >= TILE || y >= TILE) break;
        const o = at(t, x, y);
        out[o] = 255; out[o + 1] = k ? 232 : 248; out[o + 2] = k ? 160 : 214; out[o + 3] = Math.max(out[o + 3], [255, 150, 90, 45][k]);
      }
    }
  }
  g.putImageData(im, 0, 0);
  return headlights;
}
function drawHeadlights(districts) {
  const lights = headlightSheet(), reach = TILE * cam.zoom * 2;
  ctx.globalCompositeOperation = "lighter";
  for (const d of districts) {
    const map = sim.maps[d], bx = (d % sim.gw) * WORLD_W, by = Math.floor(d / sim.gw) * WORLD_H;
    for (let x = 0, i = 0; x < WORLD_W; x++) for (let y = 0; y < WORLD_H; y++, i++) {
      const t = map[i] & LOMASK;
      if (t < TRAFFIC_FIRST || t > TRAFFIC_LAST) continue;
      const mx = (bx + x) * TILE, my = (by + y) * TILE, [sx, sy] = toScreen(mx + 8, my + 8);
      if (sx < -reach || sx > vw + reach || sy < -reach || sy > vh + reach) continue;
      const up = (t & 15) < 2 ? BRIDGE_HEIGHT : 0; // on a bridge: as high as its deck
      ctx.drawImage(lights, (t & 15) * TILE, (t >> 4) * TILE, TILE, TILE, mx + up, my - up, TILE, TILE);
    }
  }
  ctx.globalCompositeOperation = "source-over";
}
/** Rain, snow, fog and the shadows of clouds: over the picture, in screen pixels. */
function drawWeather(now) {
  if (!light.on || showNormals) return;
  const w = light.weather, W = view.width, Hh = view.height;
  if (w === "clear") return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if ((w === "cloud" || w === "rain" || w === "snow") && !light.night) { // clouds go over, by day
    for (let i = 0; i < 6; i++) {
      const r = (220 + 160 * hash01(i * 7 + 1)) * dpr, x = ((hash01(i * 7 + 2) * (W + 4 * r) + now * 0.012 * dpr * (0.6 + hash01(i * 7 + 3))) % (W + 4 * r)) - 2 * r, y = hash01(i * 7 + 4) * Hh;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, "rgba(10,14,30,0.10)"); g.addColorStop(1, "rgba(10,14,30,0)");
      ctx.fillStyle = g; ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
  }
  if (w === "rain") {
    ctx.strokeStyle = "rgba(196,210,235,0.5)"; ctx.lineWidth = Math.max(1, dpr);
    ctx.beginPath();
    for (let i = 0; i < 260; i++) {
      const x = hash01(i * 3 + 11) * (W + 80), y = (hash01(i * 3 + 12) * Hh + now * (0.8 + 0.5 * hash01(i * 3 + 13)) * dpr) % (Hh + 30) - 30;
      ctx.moveTo(x, y); ctx.lineTo(x - 5 * dpr, y + 16 * dpr);
    }
    ctx.stroke();
  } else if (w === "snow") {
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    for (let i = 0; i < 220; i++) {
      const x = (hash01(i * 3 + 21) * W + Math.sin(now / 900 + i) * 14 * dpr + W) % W, y = (hash01(i * 3 + 22) * Hh + now * 0.05 * (0.5 + hash01(i * 3 + 23)) * dpr) % Hh, r = (1 + hash01(i * 3 + 24)) * dpr;
      ctx.fillRect(x, y, r, r);
    }
  } else if (w === "fog") {
    const g = ctx.createLinearGradient(0, 0, 0, Hh);
    g.addColorStop(0, "rgba(214,220,228,0.5)"); g.addColorStop(1, "rgba(214,220,228,0.22)");
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, Hh);
  }
}

// A building is drawn once, as a small picture, and that picture is reused
// for every building made of the same tiles (and every frame).
const SPRITE_SCALE = 2, MAX_BOX_SPRITES = 320; // each keeps its colours, the way its pixels face and its windows, for the light
const DIRT = [0xcc, 0x7f, 0x66], SOFT_DIRT = [0xb9, 0x97, 0x72]; // bare ground: the sheet's salmon, and the quieter tan it is drawn in
const CHURCH = 418, DIM_LIGHT = 255; // a window numbered DIM_LIGHT is a low lamp, lit every night
const boxSprites = new Map(); // the tiles of the footprint, as drawn -> { canvas, top } or null (nothing stands there)

function boxSprite(p, t, cx, cy, n) {
  const blink = BLINKING.has(t) && blinkNow(), pump = t === 625 ? p.drawn[cx * WORLD_H + cy] : 0;
  const frame = pump >= PUMP_FIRST && pump <= PUMP_LAST ? pump - PUMP_FIRST : -1;
  let key = (exactArt ? "x" : "") + (blink ? "b" : "");
  for (let x = cx; x < cx + n; x++) for (let y = cy; y < cy + n; y++) key += p.drawn[x * WORLD_H + y] + ",";
  let sp = boxSprites.get(key);
  if (sp !== undefined) { if (sp) sp.used = frameNo; return sp; }
  if (boxSprites.size >= MAX_BOX_SPRITES) { // room for more: the ones not drawn lately go, not the ones on the screen (making those again is a stop)
    for (const [k, c] of boxSprites) if (!c || c.used < frameNo - 30) { if (c) c.canvas.width = c.canvas.height = 0; boxSprites.delete(k); }
    if (boxSprites.size >= MAX_BOX_SPRITES) { for (const c of boxSprites.values()) if (c) c.canvas.width = c.canvas.height = 0; boxSprites.clear(); }
  }
  const side = n * TILE, H = shapeOf(t, n, frame, blink);
  sp = null;
  if (H.some((z) => z > 0)) {
    const art = new Uint8ClampedArray(side * side * 4); // the footprint as it is drawn now, from the tile sheet
    for (let c = 0; c < n; c++) for (let r = 0; r < n; r++) {
      const id = p.drawn[(cx + c) * WORLD_H + cy + r], tx = (id & 15) * TILE, ty = (id >> 4) * TILE;
      for (let y = 0; y < TILE; y++) {
        const from = ((ty + y) * tilesImg.width + tx) * 4;
        art.set(sheet.subarray(from, from + TILE * 4), ((r * TILE + y) * side + c * TILE) * 4);
      }
    }
    const made = sprite(art, H, side, SPRITE_SCALE, !exactArt);
    const canvas = document.createElement("canvas"), px = made.glow.length, a = made.data, facingOf = new Uint16Array(px);
    canvas.width = made.width; canvas.height = made.height;
    for (let i = 0, o = 0; i < px; i++, o += 4) {
      if (!a[o + 3]) continue;
      if (a[o] === DIRT[0] && a[o + 1] === DIRT[1] && a[o + 2] === DIRT[2]) { a[o] = SOFT_DIRT[0]; a[o + 1] = SOFT_DIRT[1]; a[o + 2] = SOFT_DIRT[2]; }
      facingOf[i] = facingIndex(made.normal[i * 3], made.normal[i * 3 + 1], made.normal[i * 3 + 2]);
    }
    const gl = made.glow, W = made.width;
    if (t === CHURCH) { // not an office: dark at night but for a few low lights by the door, in the middle of its front, the wall that faces south
      // -- the user, 2026-12-13: "the churches have a huge number of ligths--look more like offices ... probably somewhat dark at
      // night with some subtle front lights maybe around the columnwork or door"
      const front = (i) => made.normal[i * 3 + 1] > 200; // the way a pixel faces is kept as 128 + 127 times its direction
      const low = new Int32Array(W).fill(-1); let x0 = W, x1 = 0;
      for (let i = 0; i < px; i++) if (gl[i] && front(i)) { const x = i % W; low[x] = (i / W) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; }
      const mid = (x0 + x1) / 2, half = (x1 - x0) * 0.34;
      for (let i = 0; i < px; i++) if (gl[i]) { const x = i % W, y = (i / W) | 0; gl[i] = front(i) && Math.abs(x - mid) <= half && low[x] - y < 5 * SPRITE_SCALE ? DIM_LIGHT : 0; }
    } else for (let i = 0; i < px; i++) if (gl[i] === DIM_LIGHT) gl[i] = DIM_LIGHT - 1;
    // where it stands and how tall, for its shadow
    let gx0 = side, gx1 = 0, gy0 = side, gy1 = 0, zmax = 0;
    if (H.G) { for (let i = 0; i < side * side; i++) if (H.G[i] > 1) { const x = i % side, y = (i / side) | 0; if (x < gx0) gx0 = x; if (x > gx1) gx1 = x; if (y < gy0) gy0 = y; if (y > gy1) gy1 = y; if (H.G[i] > zmax) zmax = H.G[i]; } }
    sp = { canvas, ctx: canvas.getContext("2d"), top: made.top / SPRITE_SCALE, albedo: a, facing: facingOf, glow: made.glow, lit: null, used: frameNo, box: zmax ? [gx0, gy0, gx1 + 1, gy1 + 1, zmax] : null };
  }
  boxSprites.set(key, sp);
  return sp;
}

// ---- trains for show
//
// In the angled view the railways carry trains of several cars. They are this
// page's decoration only: they follow whatever rails are on the map, are not
// part of the city, and every player sees trains of their own.
// Few of them (the user, 2026-12-13: "the trains are way too much ... average 2 trains for an entire simulation area
// tops"): one to a district with rails, a second where there is a lot of rail.
// A train does not go from the middle of one tile to the middle of the next but from the middle of one tile's edge
// to the middle of the next edge it crosses. Along a straight line that is the same line; round a corner it cuts
// across at 45 degrees; and where the rails go corner after corner (a diagonal, as the game lays one) it is a
// straight line at 45 degrees, not a snake (the user, the same day).
const MAX_TRAINS = 24, TRAINS_PER_DISTRICT = 2, RAILS_PER_TRAIN = 120, TRAIN_SPEED = 1.8 /* tiles a second */, CAR_GAP = 0.85, TRAIL = 16;
const BUMP = 0.75 /* tiles: nearer than this to another train ahead, a train turns back */, TURN_REST = 1500 /* ms before it may turn again */;
const TRAIN_COLOURS = ["#e2483d", "#2f7fd6", "#f0a81c", "#2da66a", "#8a56c9"];
const trains = []; // { home, path: [[tx, ty], ...] newest first, next: [tx, ty], p, cars, colour }
const isRail = (t) => { t &= LOMASK; return (t >= 224 && t <= 238) || t === 221 || t === 222; };
const isPowerLine = (t) => { t &= LOMASK; return (t >= 208 && t <= 222) || t === 77 || t === 78; };
let trainTick = 0, trainsAt = 0;
const STEPS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

function nextRail(tr) {
  const [hx, hy] = tr.path[0], prev = tr.path[1];
  const open = [];
  for (const [dx, dy] of STEPS) {
    const x = hx + dx, y = hy + dy;
    if (prev && prev[0] === x && prev[1] === y) continue;
    if (isRail(sim.tile(x, y))) open.push([x, y]);
  }
  if (open.length) {
    // mostly straight on, so that trains run the length of a line
    if (prev) { const sx = hx + hx - prev[0], sy = hy + hy - prev[1]; const ahead = open.find((o) => o[0] === sx && o[1] === sy); if (ahead && Math.random() < 0.8) return ahead; }
    return open[Math.floor(Math.random() * open.length)];
  }
  return null; // the end of the line
}

/**
 * The line a train is on, from its head back: [x, y] in tiles (tile middles at whole numbers). The head is in tile
 * path[0], between the edge it came in by and the edge it leaves by; then the edges it has crossed, newest first;
 * then the middle of the oldest tile it remembers. Piece k of the line lies in tile path[k].
 */
function trainLine(tr) {
  const path = tr.path, mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const out = mid(path[0], tr.next), came = path.length > 1 ? mid(path[0], path[1]) : path[0];
  const pts = [[came[0] + (out[0] - came[0]) * tr.p, came[1] + (out[1] - came[1]) * tr.p]];
  for (let k = 1; k < path.length; k++) pts.push(mid(path[k - 1], path[k]));
  pts.push(path[path.length - 1]);
  return pts;
}
/** Walk the line: each car's place as [piece, how far along it, the piece's length], the head first. */
function carPlaces(tr, pts) {
  const places = [];
  let seg = 0, along = 0;
  for (let c = 0; c < tr.cars; c++) {
    let need = c === 0 ? 0 : CAR_GAP;
    while (seg < pts.length - 1) {
      const len = Math.hypot(pts[seg + 1][0] - pts[seg][0], pts[seg + 1][1] - pts[seg][1]);
      if (along + need <= len) break;
      need -= len - along; along = 0; seg++;
    }
    if (seg >= pts.length - 1) break; // the rest of the train has not come out yet
    along += need;
    places.push([seg, along, Math.hypot(pts[seg + 1][0] - pts[seg][0], pts[seg + 1][1] - pts[seg][1]) || 1]);
  }
  return places;
}

/**
 * A train has a cab at each end: to go back it does not turn round, its last car leads. The cars stay where they
 * are; only which end is the head changes.
 */
function reverseTrain(tr, now) {
  const places = tr.next ? carPlaces(tr, trainLine(tr)) : [];
  let j = 0, f = 0; // the tile the last car is in, and how far through it the new head is
  if (places.length) {
    const [seg, along, len] = places[places.length - 1];
    j = seg; f = seg === 0 ? 1 - tr.p + along * tr.p / len : along / len; // in the head's own tile: back towards the edge it was making for
  }
  if (j + 1 >= tr.path.length) { j = tr.path.length - 2; f = 0.99; } // not all of it has come out yet
  if (j < 0 || !isRail(sim.tile(tr.path[j + 1][0], tr.path[j + 1][1]))) return false;
  const path = [];
  for (let k = j; k >= 0; k--) path.push(tr.path[k]);
  if (tr.next) path.push(tr.next);
  tr.next = tr.path[j + 1]; tr.path = path; tr.p = Math.max(0, Math.min(0.99, f)); tr.turned = now;
  return true;
}

function runTrains(districts, now) {
  const dt = Math.min(0.1, Math.max(0, (now - trainsAt) / 1000));
  trainsAt = now;
  if (++trainTick % 30 === 0) { // now and then: trains for the districts in view, none for the rest
    for (let k = trains.length - 1; k >= 0; k--) {
      const tr = trains[k];
      if (!districts.includes(tr.home) || !isRail(sim.tile(tr.path[0][0], tr.path[0][1])) || !tr.next) trains.splice(k, 1);
    }
    for (const d of districts) {
      if (trains.length >= MAX_TRAINS) break;
      const map = sim.maps[d];
      let rails = 0, pick = -1;
      for (let i = 0; i < map.length; i++) if (isRail(map[i]) && Math.random() * ++rails < 1) pick = i; // one of them, each as likely
      let have = 0;
      for (const tr of trains) if (tr.home === d) have++;
      if (pick < 0 || have >= Math.min(TRAINS_PER_DISTRICT, Math.ceil(rails / RAILS_PER_TRAIN))) continue;
      const tx = (d % sim.gw) * WORLD_W + Math.floor(pick / WORLD_H), ty = Math.floor(d / sim.gw) * WORLD_H + pick % WORLD_H;
      const tr = { home: d, path: [[tx, ty]], next: null, p: 0, cars: 3 + Math.floor(Math.random() * 4), colour: TRAIN_COLOURS[Math.floor(Math.random() * TRAIN_COLOURS.length)] };
      tr.next = nextRail(tr);
      if (tr.next) trains.push(tr);
    }
  }
  if (sim.st[S.SPEED] === 0) return; // the city is paused: so are they
  for (const tr of trains) {
    if (!tr.next) continue;
    tr.p += dt * TRAIN_SPEED;
    while (tr.p >= 1 && tr.next) {
      tr.p -= 1;
      tr.path.unshift(tr.next);
      if (tr.path.length > TRAIL) tr.path.length = TRAIL;
      tr.next = nextRail(tr);
      if (!tr.next) { tr.p = 0; reverseTrain(tr, now); break; } // the end of the line: back the way it came
    }
  }
  // Two trains that meet turn back from one another.
  for (const tr of trains) { carsOf(tr, carList); tr.spots = carList.map((c) => [c[0] / TILE, c[1] / TILE, c[2], c[3]]); }
  for (const a of trains) {
    if (!a.spots.length || now - (a.turned || 0) < TURN_REST) continue;
    const [ax, ay, hx, hy] = a.spots[0];
    let met = false;
    for (const b of trains) {
      if (b === a || b.home !== a.home || met) continue;
      for (const [bx, by] of b.spots) if (Math.abs(bx - ax) + Math.abs(by - ay) < BUMP && (bx - ax) * hx + (by - ay) * hy > 0) { met = true; break; }
    }
    if (met) reverseTrain(a, now);
  }
}

/** Where each car of a train is: [map x, map y, heading x, heading y] (pixels; the heading's length is 1), the engine first. */
function carsOf(tr, out) {
  out.length = 0;
  if (!tr.next) return out;
  const pts = trainLine(tr);
  for (const [seg, along, len] of carPlaces(tr, pts)) {
    const a = pts[seg], b = pts[seg + 1], f = along / len;
    out.push([(a[0] + (b[0] - a[0]) * f + 0.5) * TILE, (a[1] + (b[1] - a[1]) * f + 0.5) * TILE, (a[0] - b[0]) / len, (a[1] - b[1]) / len]);
  }
  return out;
}

const standing = []; // reused each frame: [depth, kind, ...]; kinds: 0 building, 1 power pole, 2 train car
let standingCount = 0;
function stand(depth, kind, a, b, c, d, e) {
  let it = standing[standingCount];
  if (!it) it = standing[standingCount] = new Array(7);
  it[0] = depth; it[1] = kind; it[2] = a; it[3] = b; it[4] = c; it[5] = d; it[6] = e;
  standingCount++;
}
const MAX_STANDING = 20000; // things drawn standing in one frame
const POLE_HEIGHT = 9, CONDBIT = 0x4000, BRIDGE_HEIGHT = 4, SPRITE_SHIP = 4, SPRITE_TORNADO = 6;
const carList = [];
// A road over water is tiles 64 (east-west) and 65 (north-south), and the same with traffic on them. When a ship comes the game
// swings a drawbridge open: two leaves (828 and 830, or 948 and 950) with open water between, the other tiles being only the
// rest of the flat picture of the raised leaves.
const isBridge = (t) => t >= 64 && t <= TRAFFIC_LAST && (t & 15) < 2;
const LEAVES = new Set([828, 830, 948, 950]), OPEN_BRIDGE = new Set([79, 95, 828, 829, 830, 831, 948, 949, 950, 951]);

function drawBuildings(districts, s, ox, oy, now) {
  standingCount = 0;
  relightUntil = performance.now() + 3;
  const onScreen = (mx, my, reach) => {
    const [sx, sy] = toScreen(mx, my);
    return sx >= -reach && sx <= vw + reach && sy >= -reach && sy <= vh + reach + 100 * cam.zoom;
  };
  for (const d of districts) {
    const p = pictures.get(d * 2);
    if (!p) continue;
    const map = sim.maps[d], bx = (d % sim.gw) * WORLD_W, by = Math.floor(d / sim.gw) * WORLD_H;
    for (let x = 0, i = 0; x < WORLD_W; x++) for (let y = 0; y < WORLD_H; y++, i++) {
      const v = map[i], t = pictured(v & LOMASK);
      if (standingCount >= MAX_STANDING) break;
      if (isBridge(t) || OPEN_BRIDGE.has(t)) { // a road bridge: its deck is raised over the water; a drawbridge's leaves stand open
        const mx = (bx + x) * TILE, my = (by + y) * TILE;
        if (onScreen(mx + 8, my + 8, TILE * cam.zoom)) stand(my - mx, 3, p.canvas, x * TILE, y * TILE, mx, my);
        continue;
      }
      if (isPowerLine(t)) {
        const mx = (bx + x) * TILE + 8, my = (by + y) * TILE + 8;
        if (onScreen(mx, my, TILE * cam.zoom)) stand(my - mx, 1, bx + x, by + y);
        continue;
      }
      let n, cx = x, cy = y;
      if (v & ZONEBIT) {
        n = buildingSide(t);
        if (!n) continue;
        cx = x - 1; cy = y - 1; // the centre tile is the second of the side
        if (cx < 0 || cy < 0 || cx + n > WORLD_W || cy + n > WORLD_H) continue;
      } else if (t >= HOUSE_FIRST && t <= HOUSE_LAST) n = 1; else continue;
      const mx = (bx + cx) * TILE, my = (by + cy) * TILE, side = n * TILE;
      if (!onScreen(mx + side / 2, my + side / 2, side * cam.zoom)) continue;
      const sp = boxSprite(p, t, cx, cy, n);
      if (sp) stand(my - mx, 0, sp, side, mx, my);
    }
  }
  runTrains(districts, now);
  for (const tr of trains) {
    const cars = carsOf(tr, carList);
    for (let c = 0; c < cars.length; c++) {
      const [mx, my, hx, hy] = cars[c];
      const under = sim.tile(Math.floor(mx / TILE), Math.floor(my / TILE)) & LOMASK;
      if (under === 224 || under === 225) continue; // rails under water run in a tunnel: the train is out of sight
      if (standingCount < MAX_STANDING && onScreen(mx, my, TILE * cam.zoom)) stand(my - mx, 2, mx, my, hx, hy, tr.colour + (c === 0 ? "!" : c === tr.cars - 1 ? "?" : ""));
    }
  }
  const ships = sim.sprites();
  for (let k = 0; k < ships.n; k++) {
    const o = k * 8;
    if (ships.w[o] === SPRITE_TORNADO) { // the foot of its flat picture is where it touches the ground
      const mx = ships.w[o + 2] + ships.w[o + 4] + 24, my = ships.w[o + 3] + ships.w[o + 5] + 40;
      if (standingCount < MAX_STANDING && onScreen(mx, my, 100 * cam.zoom)) stand(my - mx + 1, 5, mx, my);
      continue;
    }
    if (ships.w[o] !== SPRITE_SHIP) continue;
    const mx = ships.w[o + 2] + ships.w[o + 4] + 24, my = ships.w[o + 3] + ships.w[o + 5] + 24;
    if (standingCount < MAX_STANDING && onScreen(mx, my, 48 * cam.zoom)) stand(my - mx, 4, mx, my, ships.w[o + 1]);
  }
  const list = standing.slice(0, standingCount).sort((a, b) => a[0] - b[0]); // far to near
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const P = (mx, my, h) => [ox + (mx + my) * s, oy + ((my - mx) / 2 - h) * s];
  if (light.on && light.shadow > 0) { // the shadows of the buildings, all in one piece, on the ground
    const L = light.L, k = 2.4 / Math.max(0.3, L[2]);
    ctx.setTransform(s, -s / 2, s, s / 2, ox, oy);
    ctx.fillStyle = "rgba(8,10,30," + light.shadow + ")";
    ctx.beginPath();
    for (const it of list) {
      if (it[1] !== 0 || !it[2].box) continue;
      const [x0, y0, x1, y1, z] = it[2].box, len = Math.min(70, z * k), dx = -L[0] * len, dy = -L[1] * len, bx = it[4], by = it[5];
      // the footprint swept along the ground away from the sun
      const out = hull([[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0 + dx, y0 + dy], [x1 + dx, y0 + dy], [x1 + dx, y1 + dy], [x0 + dx, y1 + dy]]);
      out.forEach((p, q) => (q ? ctx.lineTo(bx + p[0], by + p[1]) : ctx.moveTo(bx + p[0], by + p[1])));
      ctx.closePath();
    }
    ctx.fill();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  const quad = (a, b, c, d, fill, own) => { ctx.fillStyle = own ? fill : tone(fill); /* own: a light, which the dark does not dim */ ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(c[0], c[1]); ctx.lineTo(d[0], d[1]); ctx.closePath(); ctx.fill(); };
  for (const it of list) {
    if (it[1] === 0) {
      const sp = it[2], side = it[3], mx = it[4], my = it[5];
      relight(sp);
      ctx.drawImage(sp.canvas, ox + (mx + my) * s, oy + ((my - mx) / 2 - sp.top - side / 2) * s, sp.canvas.width / SPRITE_SCALE * s, sp.canvas.height / SPRITE_SCALE * s);
    } else if (it[1] === 1) { // a pole, and its wires half way to each neighbour that carries power
      const tx = it[2], ty = it[3], mx = tx * TILE + 8, my = ty * TILE + 8;
      const foot = P(mx, my, 0), head = P(mx, my, POLE_HEIGHT);
      ctx.lineWidth = Math.max(1, 0.7 * s); ctx.strokeStyle = tone("#0e0e10");
      ctx.beginPath();
      let along = 0; // 1: wires run east-west, 2: north-south
      for (const [dx, dy] of STEPS) {
        const nv = sim.tile(tx + dx, ty + dy);
        if (!(nv & CONDBIT)) continue;
        const line = isPowerLine(nv);
        along |= dx ? 1 : 2;
        for (const off of [-2, 2]) { // two wires, on the ends of the cross arm
          const ax = dx ? 0 : off, ay = dx ? off : 0;
          const a = P(mx + ax, my + ay, POLE_HEIGHT - 1), b = P(mx + dx * 8 + ax, my + dy * 8 + ay, line ? POLE_HEIGHT - 2 : 4);
          ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
        }
      }
      ctx.stroke();
      ctx.lineWidth = Math.max(1, 1.2 * s); ctx.strokeStyle = tone("#4a321c");
      ctx.beginPath();
      ctx.moveTo(foot[0], foot[1]); ctx.lineTo(head[0], head[1]);
      const arm = along === 2 ? [3, 0] : [0, 3], a = P(mx - arm[0], my - arm[1], POLE_HEIGHT - 1), b = P(mx + arm[0], my + arm[1], POLE_HEIGHT - 1);
      ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    } else if (it[1] === 3) { // a bridge tile: water where it was drawn flat, then its deck up on a girder, or its leaf standing open
      const canvas = it[2], px = it[3], py = it[4], mx = it[5], my = it[6], h = BRIDGE_HEIGHT, tx = mx / TILE, ty = my / TILE, t = sim.tile(tx, ty) & LOMASK;
      const shade = (x, y, w, hh) => { if (light.on && !showNormals) { ctx.globalCompositeOperation = "multiply"; ctx.fillStyle = groundTint(); ctx.fillRect(x, y, w, hh); ctx.globalCompositeOperation = "source-over"; } };
      ctx.setTransform(s, -s / 2, s, s / 2, ox, oy); // the water under it
      const smooth = ctx.imageSmoothingEnabled; ctx.imageSmoothingEnabled = cam.zoom < 2; // as the ground is drawn
      ctx.drawImage(softTiles, 2 * TILE, 0, TILE, TILE, mx, my, TILE, TILE);
      shade(mx, my, TILE, TILE);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const pier = (x, y) => { ctx.strokeStyle = tone("#3d3f45"); ctx.lineWidth = Math.max(1, 1.6 * s); ctx.beginPath(); const f0 = P(x, y, 0), f1 = P(x, y, h - 1); ctx.moveTo(f0[0], f0[1]); ctx.lineTo(f1[0], f1[1]); ctx.stroke(); };
      if (isBridge(t)) {
        const vert = t & 1, joined = (dx, dy) => { const n = sim.tile(tx + dx, ty + dy) & LOMASK; return isBridge(n) || LEAVES.has(n); };
        const before = vert ? joined(0, -1) : joined(-1, 0), after = vert ? joined(0, 1) : joined(1, 0);
        if (!before && !after) { ctx.imageSmoothingEnabled = smooth; continue; } // one tile of bridge: it stays as it was drawn flat
        // level between two tiles of bridge; at a bank it slopes up from the road
        const h0 = before ? h : 0, k = before && after ? 0 : (before ? -h : h) / TILE, h1 = h0 + k * TILE;
        if (!k) pier(mx + 8, my + 8);
        if (vert) ctx.setTransform(s, -s / 2, s, s / 2 - k * s, ox, oy - (h0 - k * my) * s);
        else ctx.setTransform(s, -s / 2 - k * s, s, s / 2, ox, oy - (h0 - k * mx) * s);
        const ix = vert ? 2 : 0, iy = vert ? 0 : 2, w = TILE - ix * 2, d = TILE - iy * 2; // the deck in the tile's picture, without the water beside it
        ctx.drawImage(canvas, px + ix, py + iy, w, d, mx + ix, my + iy, w, d);
        shade(mx + ix, my + iy, w, d);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        const low = (z) => Math.max(0, z - 1.6); // the girder, on the side that faces us
        if (vert) quad(P(mx + 2, my, h0), P(mx + 2, my + TILE, h1), P(mx + 2, my + TILE, low(h1)), P(mx + 2, my, low(h0)), "#4b4e55");
        else quad(P(mx, my + 14, h0), P(mx + TILE, my + 14, h1), P(mx + TILE, my + 14, low(h1)), P(mx, my + 14, low(h0)), "#686c74");
      } else if (LEAVES.has(t)) { // half of an open drawbridge: the road swung up from its hinge at the outer edge
        const vert = t >= 948, dir = t === 828 || t === 948 ? 1 : -1, hinge = (vert ? my : mx) + (dir > 0 ? 0 : TILE), cross = vert ? mx : my;
        const LEN = 32, c = 0.5, up = 0.866, rise = LEN * up, top = dir * (vert ? -1 : 1) > 0; // we see the road on one leaf and the steel under the other
        pier(vert ? mx + 8 : hinge + dir * 2, vert ? hinge + dir * 2 : my + 8);
        const z = top ? h : h - 1.8;
        if (vert) ctx.setTransform(s, -s / 2, dir * c * s, (dir * c / 2 - up) * s, ox + hinge * s, oy + (hinge / 2 - z) * s);
        else ctx.setTransform(dir * c * s, (-dir * c / 2 - up) * s, s, s / 2, ox + hinge * s, oy - (hinge / 2 + z) * s);
        const rect = (u, n, across, wide) => (vert ? [cross + across, u, wide, n] : [u, cross + across, n, wide]);
        if (top) {
          for (let u = 0; u < LEN; u += TILE) {
            const n = Math.min(TILE, LEN - u);
            if (vert) ctx.drawImage(softTiles, TILE + 2, 4 * TILE, 12, n, cross + 2, u, 12, n);
            else ctx.drawImage(softTiles, 0, 4 * TILE + 2, n, 12, u, cross + 2, n, 12);
          }
          shade(...rect(0, LEN, 2, 12));
        } else {
          ctx.fillStyle = tone("#5d626b"); ctx.fillRect(...rect(0, LEN, 2, 12));
          ctx.fillStyle = tone("#3a3d44");
          for (let u = 0; u < LEN; u += 8) ctx.fillRect(...rect(u, 1.5, 2, 12));
          ctx.fillRect(...rect(0, LEN, 2, 2)); ctx.fillRect(...rect(0, LEN, 12, 2));
        }
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        const A = vert ? [mx + 2, hinge] : [hinge, my + 14], B = vert ? [mx + 2, hinge + dir * LEN * c] : [hinge + dir * LEN * c, my + 14]; // its edge, on the side that faces us
        quad(P(A[0], A[1], h - 1.8), P(B[0], B[1], h - 1.8 + rise), P(B[0], B[1], h + rise), P(A[0], A[1], h), vert ? "#4b4e55" : "#686c74");
      }
      ctx.imageSmoothingEnabled = smooth;
    } else if (it[1] === 4) { // a ship: hull, deckhouse and funnel, turned the way the game's picture points
      const mx = it[2], my = it[3], ang = ((it[4] - 1) & 7) * Math.PI / 4, ca = Math.cos(ang), sa = Math.sin(ang);
      const at = (fwd, right) => [mx + sa * fwd + ca * right, my - ca * fwd + sa * right]; // frame 1 points north
      const prism = (pts, h0, h1, side, top) => {
        const edges = pts.map((p, i) => [p, pts[(i + 1) % pts.length]]).sort((e, f) => (e[0][1] + e[1][1] - e[0][0] - e[1][0]) - (f[0][1] + f[1][1] - f[0][0] - f[1][0]));
        for (const [p, q] of edges) quad(P(p[0], p[1], h0), P(q[0], q[1], h0), P(q[0], q[1], h1), P(p[0], p[1], h1), side);
        ctx.fillStyle = tone(top); ctx.beginPath();
        pts.forEach((p, i) => { const r = P(p[0], p[1], h1); if (i) ctx.lineTo(r[0], r[1]); else ctx.moveTo(r[0], r[1]); });
        ctx.closePath(); ctx.fill();
      };
      prism([at(20, 0), at(12, 5), at(-16, 5), at(-19, 3), at(-19, -3), at(-16, -5), at(12, -5)], 0, 4, "#2b3a55", "#c9ced6");
      prism([at(-2, 3.5), at(-13, 3.5), at(-13, -3.5), at(-2, -3.5)], 4, 9, "#e9ecef", "#ffffff");
      prism([at(-6, 1.5), at(-9, 1.5), at(-9, -1.5), at(-6, -1.5)], 9, 13, "#c0392b", "#7d2219");
    } else if (it[1] === 5) { // a tornado: a funnel of rings, narrow at the ground and wide in the cloud, that sways and turns
      // -- the user, 2026-12-13: "the tornado is only 2d not 3d"
      const mx = it[2], my = it[3], t = now / 1000, H = 70, N = 40;
      const ring = (x, y, z, r) => { const c = P(x, y, z); ctx.beginPath(); ctx.ellipse(c[0], c[1], r * 1.414 * s, r * 0.707 * s, 0, 0, 6.2832); };
      const grey = (v) => { const h = Math.round(v).toString(16).padStart(2, "0"); return tone("#" + h + h + h); };
      ctx.globalAlpha = 0.35; ctx.fillStyle = "#14161c"; ring(mx, my, 0, 9); ctx.fill(); // its shadow and the dust at its foot
      ctx.globalAlpha = 0.85;
      for (let i = 0; i < N; i++) {
        const f = i / (N - 1), z = f * H, r = 2.2 + 3 * f + 15 * f * f;
        const x = mx + Math.sin(t * 2.3 + f * 5) * 6 * f, y = my + Math.cos(t * 1.9 + f * 4) * 6 * f; // the top sways more than the foot
        ctx.fillStyle = grey(96 + 70 * f); ring(x, y, z, r); ctx.fill();
        // bands across it -- the user, 2026-12-13: "add more horizontal lines texture to the whirlwind": the near edge of
        // every ring, dark and light by turns, and darker and paler streaks going round
        const c = P(x, y, z), a = t * 7 + i * 0.9, rx = r * 1.414 * s, ry = r * 0.707 * s;
        ctx.lineWidth = Math.max(0.6, 0.5 * s);
        ctx.strokeStyle = grey((i % 3 ? 78 : 132) + 60 * f);
        ctx.beginPath(); ctx.ellipse(c[0], c[1], rx, ry, 0, 0.15, 2.99); ctx.stroke();
        ctx.lineWidth = Math.max(1, 1.1 * s);
        ctx.strokeStyle = grey(52 + 50 * f);
        ctx.beginPath(); ctx.ellipse(c[0], c[1], rx, ry, 0, a, a + 1.3); ctx.stroke();
        ctx.strokeStyle = grey(150 + 70 * f);
        ctx.beginPath(); ctx.ellipse(c[0], c[1], rx, ry, 0, a + 2.6, a + 3.3); ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = tone("#3b3026"); // what it has picked up
      for (let k = 0; k < 9; k++) {
        const a = t * (4 + (k % 3)) + k * 2.1, r = 6 + (k * 5) % 9, c = P(mx + Math.cos(a) * r, my + Math.sin(a) * r, 2 + (k * 7) % 16 + Math.sin(t * 3 + k) * 2);
        ctx.fillRect(c[0] - s, c[1] - s, 2 * s, 2 * s);
      }
    } else { // a train car: a long low box with a row of windows; the cars at the two ends are cabs with sloping noses
      const mx = it[2], my = it[3], hx = it[4], hy = it[5], end = it[6].endsWith("!") ? 1 : it[6].endsWith("?") ? -1 : 0, colour = end ? it[6].slice(0, -1) : it[6];
      const L = 6.2, W = 2.8, base = 1.5, roof = 7, nose = 3.6, dark = light.on && !showNormals && light.night;
      if (dark && end === 1) { // its headlight on the track ahead
        ctx.setTransform(s, -s / 2, s, s / 2, ox, oy);
        ctx.globalCompositeOperation = "lighter";
        ctx.drawImage(lampGlow, mx + hx * 17 - 15, my + hy * 17 - 15, 30, 30);
        ctx.globalCompositeOperation = "source-over";
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
      const at = (fwd, right) => [mx + hx * fwd - hy * right, my + hy * fwd + hx * right]; // it may head any way, diagonals too
      const h = (fwd) => (end && fwd * end > 0 ? nose : roof);
      const face = (f0, r0, f1, r1, shade, glass, long) => {
        const a = at(f0, r0), b = at(f1, r1), ha = h(f0), hb = h(f1);
        quad(P(a[0], a[1], base), P(b[0], b[1], base), P(b[0], b[1], hb), P(a[0], a[1], ha), shade);
        quad(P(a[0], a[1], base + 0.2), P(b[0], b[1], base + 0.2), P(b[0], b[1], base + 1.4), P(a[0], a[1], base + 1.4), colour);
        const on = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], top = (t) => Math.min(ha + (hb - ha) * t - 1, 5.6);
        const panes = long ? [[0.07, 0.24], [0.3, 0.47], [0.53, 0.7], [0.76, 0.93]] : [[0.14, 0.86]]; // windows along the side, one screen at the end
        for (const [t0, t1] of panes) {
          const q = on(t0), r = on(t1), hq = top(t0), hr = top(t1);
          if (hq > 3.4 || hr > 3.4) quad(P(q[0], q[1], 3.4), P(r[0], r[1], 3.4), P(r[0], r[1], Math.max(3.4, hr)), P(q[0], q[1], Math.max(3.4, hq)), dark ? "#ffe6a0" : glass, dark); // lit inside at night
        }
        if (long && !end) { const q = on(0.495), r = on(0.505); quad(P(q[0], q[1], base + 1.4), P(r[0], r[1], base + 1.4), P(r[0], r[1], 6), P(q[0], q[1], 6), "#5f6873"); } // the doors' seam
        if (!long && end) for (const t of [0.2, 0.8]) { const q = on(t - 0.08), r = on(t + 0.08); quad(P(q[0], q[1], base + 0.3), P(r[0], r[1], base + 0.3), P(r[0], r[1], base + 1.2), P(q[0], q[1], base + 1.2), dark ? (f0 * end > 0 ? "#fffbe0" : "#ff4a3a") : "#fff3b0", dark); } // lamps: white ahead and red behind at night
      };
      // The four sides, each with the way it faces: [from, to, facing x, facing y, long]. Those turned to the viewer
      // (who looks from the south-west) are drawn, the one facing more to the west in the darker shade.
      const sides = [[L, -W, L, W, hx, hy, false], [-L, W, -L, -W, -hx, -hy, false], [L, W, -L, W, -hy, hx, true], [-L, -W, L, -W, hy, -hx, true]];
      for (const [f0, r0, f1, r1, nx, ny, long] of sides) {
        if (ny - nx <= 0.01) continue;
        const west = -nx > ny;
        face(f0, r0, f1, r1, west ? "#8d97a3" : "#b4bcc6", west ? "#17202b" : "#243140", long);
      }
      const c = [[L, -W], [L, W], [-L, W], [-L, -W]].map(([f, r]) => { const q = at(f, r); return P(q[0], q[1], h(f)); });
      quad(c[0], c[1], c[2], c[3], "#e4e8ed");
      if (!end) { const v = [[L - 1.4, -0.9], [L - 1.4, 0.9], [1.4 - L, 0.9], [1.4 - L, -0.9]].map(([f, r]) => { const q = at(f, r); return P(q[0], q[1], roof + 0.5); }); quad(v[0], v[1], v[2], v[3], "#aab2bc"); } // the vents along the roof
    }
  }
}

function render(now) {
  resize();
  sim.refresh(); sizeWorld(); clampCam();
  sim.focus = focusDistrict();
  sim.refresh();
  frameNo++; sweepLeft = COVER_STRIP;
  const live = session.had && !session.bad;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#0b0e10";
  ctx.fillRect(0, 0, view.width, view.height);
  if (!live) return;
  const s = cam.zoom * dpr;
  let ox = Math.round(view.width / 2 - cam.x * s), oy = Math.round(view.height / 2 - cam.y * s);
  if (now < shakeUntil) { ox += Math.round((Math.random() - 0.5) * 12 * dpr); oy += Math.round((Math.random() - 0.5) * 12 * dpr); }
  if (cam.iso) {
    ox = view.width / 2 - (cam.x + cam.y) * s + (ox - Math.round(view.width / 2 - cam.x * s));
    oy = view.height / 2 - (cam.y - cam.x) * s / 2 + (oy - Math.round(view.height / 2 - cam.y * s));
  }
  const mapTransform = () => { if (cam.iso) ctx.setTransform(s, -s / 2, s, s / 2, ox, oy); else ctx.setTransform(s, 0, 0, s, ox, oy); };
  mapTransform();
  const small = cam.zoom < 0.5, blink = Math.floor(now / 500) % 2 === 0;
  // the districts the view touches: the box around the view's four corners on the map
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [cx, cy] of [[0, 0], [vw, 0], [0, vh], [vw, vh]]) { const [mx, my] = toMap(cx, cy); x0 = Math.min(x0, mx); x1 = Math.max(x1, mx); y0 = Math.min(y0, my); y1 = Math.max(y1, my); }
  const dx0 = Math.max(0, Math.floor((x0 - 16) / DPW)), dx1 = Math.min(sim.gw - 1, Math.floor((x1 + 16) / DPW));
  const dy0 = Math.max(0, Math.floor((y0 - 16) / DPH)), dy1 = Math.min(sim.gh - 1, Math.floor((y1 + 16) / DPH));
  // seen at an angle that box has corners the view does not reach: a district wholly off one side is left out
  const inView = (dx, dy) => {
    if (!cam.iso) return true;
    let l = 0, r = 0, t = 0, b = 0;
    for (const [mx, my] of [[dx * DPW, dy * DPH], [(dx + 1) * DPW, dy * DPH], [dx * DPW, (dy + 1) * DPH], [(dx + 1) * DPW, (dy + 1) * DPH]]) {
      const [sx, sy] = toScreen(mx, my);
      if (sx < -32) l++; if (sx > vw + 32) r++; if (sy < -32) t++; if (sy > vh + 32) b++;
    }
    return l < 4 && r < 4 && t < 4 && b < 4;
  };
  ctx.imageSmoothingEnabled = cam.iso ? cam.zoom < 2 : small ? cam.zoom < 0.25 : cam.zoom < 1;
  const lap = cam.iso ? 0.5 / cam.zoom : 0; // turned pictures would show hairlines between them
  const upright = cam.iso && !small ? [] : null; // close enough for buildings to stand up
  const districtsInView = seen; seen.length = 0;
  updateLight();
  for (let dy = dy0; dy <= dy1; dy++) {
    for (let dx = dx0; dx <= dx1; dx++) if (inView(dx, dy)) {
      const pic = picture(dy * sim.gw + dx, small, blink);
      ctx.drawImage(pic, dx * DPW, dy * DPH, DPW + lap, DPH + lap);
      districtsInView.push(dy * sim.gw + dx);
      if (upright) upright.push(dy * sim.gw + dx);
    }
  }
  if (light.on) { // the ground in the light of the moment (or, for the normal map, facing straight up)
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (showNormals) { ctx.fillStyle = "rgb(128,128,255)"; ctx.fillRect(0, 0, view.width, view.height); }
    else {
      ctx.globalCompositeOperation = "multiply"; ctx.fillStyle = groundTint(); ctx.fillRect(0, 0, view.width, view.height);
      ctx.globalCompositeOperation = "source-over";
      if (light.night && !small) { mapTransform(); ctx.imageSmoothingEnabled = false; drawHeadlights(districtsInView); }
    }
    mapTransform();
  }
  if (upright) { ctx.imageSmoothingEnabled = cam.zoom !== SPRITE_SCALE; drawBuildings(upright, s, ox, oy, now); mapTransform(); } else trains.length = 0;
  if (light.on) { drawWeather(now); mapTransform(); }
  // words stand upright whatever the ground does: drawn in screen pixels at a map point
  const words = (text, mx, my, offX, offY, fill, back) => {
    const [sx, sy] = toScreen(mx, my);
    ctx.setTransform(dpr, 0, 0, dpr, ox - (cam.iso ? view.width / 2 - (cam.x + cam.y) * s : Math.round(view.width / 2 - cam.x * s)), oy - (cam.iso ? view.height / 2 - (cam.y - cam.x) * s / 2 : Math.round(view.height / 2 - cam.y * s)));
    if (back) { ctx.fillStyle = back; ctx.fillRect(sx + offX - 4, sy + offY - 14, ctx.measureText(text).width + 8, 15); }
    ctx.fillStyle = fill; ctx.fillText(text, sx + offX, sy + offY);
    mapTransform();
  };
  forgetPictures();
  ctx.imageSmoothingEnabled = false;
  if (isWorld()) { // the borders between districts, and their names
    ctx.strokeStyle = "#ffffff55"; ctx.lineWidth = Math.max(1, 1.5 / cam.zoom);
    ctx.setLineDash([8 / cam.zoom, 8 / cam.zoom]);
    ctx.beginPath();
    for (let dx = Math.max(1, dx0); dx <= dx1; dx++) { ctx.moveTo(dx * DPW, dy0 * DPH); ctx.lineTo(dx * DPW, (dy1 + 1) * DPH); }
    for (let dy = Math.max(1, dy0); dy <= dy1; dy++) { ctx.moveTo(dx0 * DPW, dy * DPH); ctx.lineTo((dx1 + 1) * DPW, dy * DPH); }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = "600 13px system-ui, sans-serif";
    ctx.textBaseline = "top";
    for (let dy = dy0; dy <= dy1; dy++) for (let dx = dx0; dx <= dx1; dx++) {
      const label = distName(dy * sim.gw + dx), ax = cam.iso ? 14 : 5, ay = cam.iso ? -6 : 4; // inside the corner of the diamond
      words(label, dx * DPW, dy * DPH, ax + 1, ay + 1, "#000a");
      words(label, dx * DPW, dy * DPH, ax, ay, "#fffc");
    }
  }
  const sp = sim.sprites();
  for (let k = 0; k < sp.n; k++) {
    const o = k * 8, img = spriteImage(sp.w[o], sp.w[o + 1]);
    if (upright && (sp.w[o] === 1 || sp.w[o] === SPRITE_SHIP || sp.w[o] === SPRITE_TORNADO)) continue; // in this view the railways have trains of their own, and ships and tornadoes are drawn standing
    if (img) ctx.drawImage(img, sp.w[o + 2] + sp.w[o + 4], sp.w[o + 3] + sp.w[o + 5]);
  }
  // other players' hands, then mine
  const lw = Math.max(1.5, 2 / cam.zoom);
  ctx.font = "12px system-ui, sans-serif";
  ctx.textBaseline = "bottom";
  for (const [id, p] of peers) {
    if (!p.on || now - p.at > 6000) continue;
    const [rx, ry, n] = toolRect(p.tool, p.x, p.y);
    ctx.lineWidth = lw; ctx.strokeStyle = colorOf(id);
    ctx.strokeRect(rx * TILE, ry * TILE, n * TILE, n * TILE);
    words(p.name || "Player " + id, rx * TILE, ry * TILE, 3, -1, "#111", colorOf(id));
  }
  if (plan) { // what the finger on the screen will build when it is lifted
    ctx.lineWidth = lw; ctx.strokeStyle = plan.bad ? "#ff5a4d" : "#fff"; ctx.fillStyle = plan.bad ? "#ff5a4d66" : "#ffffff55";
    for (const [x, y] of plan.path) {
      const [rx, ry, n] = toolRect(tool, x, y);
      ctx.fillRect(rx * TILE, ry * TILE, n * TILE, n * TILE);
      ctx.strokeRect(rx * TILE, ry * TILE, n * TILE, n * TILE);
    }
  } else if (hand.over && (tool !== PAN || byKeys)) {
    const [rx, ry, n] = toolRect(tool, hand.tx, hand.ty);
    const bad = spansBorder(rx, ry, n) || now - refusedAt < 400;
    if (byKeys) { // nothing else on the screen says where the keys' pointer is: a dark edge round it, and a ring when it is tiny
      ctx.lineWidth = lw * 3; ctx.strokeStyle = "#000b";
      ctx.strokeRect(rx * TILE, ry * TILE, n * TILE, n * TILE);
      if (n * TILE * cam.zoom < 14) {
        const ring = () => { ctx.beginPath(); ctx.arc((rx + n / 2) * TILE, (ry + n / 2) * TILE, 14 / cam.zoom, 0, 7); ctx.stroke(); };
        ring(); ctx.lineWidth = lw; ctx.strokeStyle = "#fff"; ring();
      }
    }
    ctx.lineWidth = lw;
    ctx.strokeStyle = bad ? "#ff5a4d" : room ? colorOf(room.selfId) : "#fff";
    ctx.fillStyle = bad ? "#ff5a4d44" : "#ffffff22";
    ctx.fillRect(rx * TILE, ry * TILE, n * TILE, n * TILE);
    ctx.strokeRect(rx * TILE, ry * TILE, n * TILE, n * TILE);
  }
}

// ---------------------------------------------------------------- the small map

const tileColor = (() => {
  const c = document.createElement("canvas");
  c.width = pixelsImg.width; c.height = pixelsImg.height;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(pixelsImg, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  const out = new Uint32Array(1024);
  for (let t = 0; t < 960; t++) {
    const o = ((t >> 4) * c.width + (t & 15)) * 4;
    out[t] = d[o] | (d[o + 1] << 8) | (d[o + 2] << 16);
  }
  return out;
})();
const miniSmall = document.createElement("canvas");
const miniSmallCtx = miniSmall.getContext("2d");
let miniData = null;

function drawMini() {
  sim.refresh();
  const heap = sim.mod.HEAPU8, heap16 = sim.mod.HEAP16, gw = sim.gw;
  // one pixel a tile for a city; for a world, one pixel for 4 x 4 tiles, showing the most built-up of them
  // In a world the small map can show the district in view alone, a pixel a tile -- the user, 2026-12-13: "the pollution/crime
  // graph is too zoomed out to see it... would be great if I could zoom in on it to only see ... the segment I was looking at"
  const near = isWorld() && miniNear, fx = near ? (sim.focus % gw) * WORLD_W : 0, fy = near ? Math.floor(sim.focus / gw) * WORLD_H : 0;
  const tw = near ? WORLD_W : sim.tilesW, th = near ? WORLD_H : sim.tilesH;
  $("miniNear").hidden = !isWorld();
  const step = Math.max(1, Math.round(tw / mini.width));
  const W = Math.floor(tw / step), H = Math.floor(th / step);
  if (!miniData || miniData.width !== W || miniData.height !== H) {
    miniSmall.width = W; miniSmall.height = H;
    miniData = miniSmallCtx.createImageData(W, H);
  }
  const mode = $("overlay").value, px = miniData.data;
  const bytes = { pop: S.P_POP_DENSITY, traffic: S.P_TRAFFIC, pollution: S.P_POLLUTION, crime: S.P_CRIME, value: S.P_LAND_VALUE }[mode];
  const shorts = { growth: S.P_GROWTH, fire: S.P_FIRE_EFFECT, police: S.P_POLICE_EFFECT }[mode];
  const states = bytes !== undefined || shorts !== undefined ? sim.maps.map((_, d) => sim.stateOf(d)) : null;
  for (let py = 0; py < H; py++) {
    for (let pxl = 0; pxl < W; pxl++) {
      const X0 = fx + pxl * step, Y0 = fy + py * step, d = Math.floor(Y0 / WORLD_H) * gw + Math.floor(X0 / WORLD_W);
      const map = sim.maps[d], lx = X0 % WORLD_W, ly = Y0 % WORLD_H;
      let v = map[lx * WORLD_H + ly], x = lx, y = ly;
      for (let a = 0; a < step; a++) for (let b = 0; b < step; b++) {
        const w = map[(lx + a) * WORLD_H + ly + b];
        if ((w & LOMASK) > (v & LOMASK) && (w & LOMASK) < 960) { v = w; x = lx + a; y = ly + b; }
      }
      const c = tileColor[pictured(v & LOMASK)], o = (py * W + pxl) * 4;
      let r = c & 255, g = (c >> 8) & 255, bl = (c >> 16) & 255;
      if (mode !== "none") {
        const grey = (r * 3 + g * 5 + bl * 2) / 20 + 20; // dim the city under an overlay
        r = g = bl = grey;
        let a = 0, cr = 255, cg = 60, cb = 40;
        if (mode === "power") {
          if (v & ZONEBIT) { a = 1; if (v & PWRBIT) { cr = 80; cg = 220; cb = 90; } }
          else if (v & 0x4000 && (v & LOMASK) !== 0) { a = 0.5; cr = 230; cg = 210; cb = 60; }
        } else if (bytes !== undefined) {
          const val = heap[states[d][bytes] + (x >> 1) * 50 + (y >> 1)];
          a = Math.min(1, val / 160);
          if (mode === "value") { cr = 80; cg = 200; cb = 255; }
        } else if (shorts !== undefined) {
          const val = heap16[(states[d][shorts] >> 1) + (x >> 3) * 13 + (y >> 3)];
          if (mode === "growth") { a = Math.min(1, Math.abs(val) / 100); if (val > 0) { cr = 80; cg = 220; cb = 90; } }
          else { a = Math.min(1, val / 600); cr = 90; cg = 150; cb = 255; }
        }
        a *= 0.85;
        r += (cr - r) * a; g += (cg - g) * a; bl += (cb - bl) * a;
      }
      px[o] = r; px[o + 1] = g; px[o + 2] = bl; px[o + 3] = 255;
    }
  }
  miniSmallCtx.putImageData(miniData, 0, 0);
  mctx.imageSmoothingEnabled = false;
  mctx.drawImage(miniSmall, 0, 0, mini.width, mini.height);
  const k = mini.width / (tw * TILE), ax = fx * TILE, ay = fy * TILE; // map pixels to the small map's
  miniBox = [ax, ay, tw * TILE, th * TILE];
  if (isWorld() && !near) {
    mctx.strokeStyle = "#ffffff30"; mctx.lineWidth = 1;
    mctx.beginPath();
    for (let i = 1; i < sim.gw; i++) { const x = Math.round(i * DPW * k) + 0.5; mctx.moveTo(x, 0); mctx.lineTo(x, mini.height); }
    for (let i = 1; i < sim.gh; i++) { const y = Math.round(i * DPH * k) + 0.5; mctx.moveTo(0, y); mctx.lineTo(mini.width, y); }
    mctx.stroke();
  }
  mctx.strokeStyle = "#fff"; mctx.lineWidth = 1;
  if (cam.iso) { // the view is a diamond on the map
    mctx.beginPath();
    [[0, 0], [vw, 0], [vw, vh], [0, vh]].forEach(([cx, cy], i) => { const [mx, my] = toMap(cx, cy); if (i) mctx.lineTo((mx - ax) * k, (my - ay) * k); else mctx.moveTo((mx - ax) * k, (my - ay) * k); });
    mctx.closePath(); mctx.stroke();
  } else {
    mctx.strokeRect(Math.round((cam.x - vw / 2 / cam.zoom - ax) * k) + 0.5, Math.round((cam.y - vh / 2 / cam.zoom - ay) * k) + 0.5,
      Math.max(3, Math.round(vw / cam.zoom * k)), Math.max(3, Math.round(vh / cam.zoom * k)));
  }
  for (const [id, p] of peers) {
    if (!p.on) continue;
    mctx.fillStyle = colorOf(id);
    mctx.fillRect(Math.round((p.x * TILE - ax) * k) - 2, Math.round((p.y * TILE - ay) * k) - 2, 5, 5);
  }
}
let miniNear = false, miniBox = [0, 0, 1, 1]; // the part of the map the small map shows, in map pixels: x, y, width, height
try { miniNear = localStorage.getItem("mt-mini-near") === "1"; } catch { /* no storage */ }
function showMiniNear() { const b = $("miniNear"); b.textContent = miniNear ? "Whole world" : "This district"; b.title = miniNear ? "Show the whole world on the small map" : "Show only the district in view on the small map, larger"; }
showMiniNear();
$("miniNear").addEventListener("click", () => { miniNear = !miniNear; try { localStorage.setItem("mt-mini-near", miniNear ? "1" : "0"); } catch { /* no storage */ } showMiniNear(); drawMini(); });
function miniGo(e) {
  const [x, y] = within(mini, e);
  cam.x = miniBox[0] + x / mini.offsetWidth * miniBox[2]; cam.y = miniBox[1] + y / mini.offsetHeight * miniBox[3];
  clampCam();
}
mini.addEventListener("pointerdown", (e) => { mini.setPointerCapture(e.pointerId); miniGo(e); });
mini.addEventListener("pointermove", (e) => { if (e.buttons || e.pointerType === "touch") miniGo(e); });

// ---------------------------------------------------------------- tools and the hand

let tool = PAN;
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
// Letters that pick tools (the user's choice of them, 2026-12-12); a letter with two takes the other on a second press.
const TOOL_KEYS = {
  b: [TOOL.BULLDOZER], q: [TOOL.QUERY], r: [TOOL.ROAD], e: [TOOL.WIRE], t: [TOOL.RAILROAD],
  h: [TOOL.RESIDENTIAL], c: [TOOL.COMMERCIAL], i: [TOOL.INDUSTRIAL],
  f: [TOOL.FIRESTATION, TOOL.POLICESTATION], p: [TOOL.PARK, TOOL.STADIUM],
};
const HOLD_MS = 350;
let beforeDozer = PAN, dozerDown = 0;
let plan = null;      // a finger on the map with a tool: what it will build (below)
let byKeys = false;   // the arrow keys, not the mouse, moved the pointer last
let refusedAt = -1e9; // when the city last refused what I tried to build: the outline turns red for a moment
const hand = { over: false, tx: 0, ty: 0, sentAt: 0, sx: -1, sy: -1, stool: -2, son: false };
const toolsEl = $("tools");
for (const [id, icon, label] of TOOLS) {
  const b = document.createElement("button");
  b.dataset.tool = id;
  const cost = id >= 0 && TOOL_COST[id] ? ` ($${TOOL_COST[id]})` : "";
  const key = Object.keys(TOOL_KEYS).find((k) => TOOL_KEYS[k].includes(id));
  b.title = label + cost + (key ? " (" + key.toUpperCase() + ")" : id === PAN ? " (Esc)" : "");
  if (icon) { const im = document.createElement("img"); im.src = `img/tool_${icon}.png`; im.alt = label; b.append(im); }
  else { b.textContent = "✋"; b.className = "hand"; }
  b.addEventListener("click", () => { setTool(id); view.focus(); }); // the keys go back to the map
  toolsEl.append(b);
}
// under the tools: the angled view, a box to tick (the same as the V key)
{
  const label = document.createElement("label"), box = document.createElement("input");
  label.className = "iso"; label.title = "The angled view: buildings stand up, with light and weather (V)";
  box.type = "checkbox"; box.id = "isoBox"; box.checked = cam.iso;
  box.addEventListener("change", () => { setIso(box.checked); box.blur(); });
  label.append(box, " Isometric");
  toolsEl.append(label);
  // Not in the help: double click the word, so that it is highlighted, and type "fund" for $10,000 (the original
  // game's cheat; the user, 2026-12-12). While it is highlighted those letters pick no tools; another key or a click ends it.
  const WORD = "fund";
  let typed = -1; // letters of the word so far, -1: not listening
  const end = () => { if (typed < 0) return; typed = -1; getSelection().removeAllRanges(); };
  label.addEventListener("dblclick", () => { typed = 0; getSelection().selectAllChildren(label); });
  addEventListener("pointerdown", end, true);
  addEventListener("blur", end);
  addEventListener("keydown", (e) => {
    if (typed < 0 || e.key === "Shift" || e.key === "CapsLock") return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.key.toLowerCase() !== WORD[typed]) { end(); return; }
    e.preventDefault(); e.stopPropagation();
    if (e.repeat || ++typed < WORD.length) return;
    typed = 0; // again, if you like
    if (!session.had) return;
    session.submit(["gift"]);
    banner("$10,000", 2000);
  }, true);
}
// The tools by keys: Enter or Space with the hand comes here (below); arrows go from button to button,
// Enter or Space picks, Esc goes back to the map with the tool as it was.
toolsEl.addEventListener("keydown", (e) => {
  const at = e.target.closest("button"), dir = ARROWS[e.key];
  if (!at || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); view.focus(); return; }
  if (!dir) return;
  e.stopPropagation(); e.preventDefault();
  const mid = (b) => { const r = b.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  const [x, y] = mid(at);
  let best = null, least = Infinity;
  for (const b of toolsEl.querySelectorAll("button")) {
    const [bx, by] = mid(b), along = (bx - x) * dir[0] + (by - y) * dir[1], aside = Math.abs((bx - x) * dir[1]) + Math.abs((by - y) * dir[0]);
    if (along > 4 && along >= aside && along + 2 * aside < least) { best = b; least = along + 2 * aside; }
  }
  if (best) best.focus();
});
const toolText = (id) => TOOLS.find((x) => x[0] === id)[2] + (id >= 0 && TOOL_COST[id] ? " · $" + TOOL_COST[id] : "");
toolsEl.addEventListener("focusin", (e) => { if (e.target.dataset.tool) $("toolInfo").textContent = toolText(+e.target.dataset.tool); });
toolsEl.addEventListener("focusout", () => { $("toolInfo").textContent = toolText(tool); });
const rail = toolRail($("rail"), [
  ["Move the map", [PAN]], ["Bulldozer", [TOOL.BULLDOZER]], ["Zones", [TOOL.RESIDENTIAL, TOOL.COMMERCIAL, TOOL.INDUSTRIAL]],
  ["Roads, rails, power lines", [TOOL.ROAD, TOOL.WIRE, TOOL.RAILROAD]],
  ["Services", [TOOL.POLICESTATION, TOOL.FIRESTATION, TOOL.PARK, TOOL.STADIUM]],
  ["Power and ports", [TOOL.COALPOWER, TOOL.NUCLEARPOWER, TOOL.SEAPORT, TOOL.AIRPORT]],
], (id) => { const t = TOOLS.find((x) => x[0] === id); return { icon: t[1], label: t[2], cost: id >= 0 ? TOOL_COST[id] : 0 }; }, (id) => setTool(id), PAN);
function setTool(id) {
  tool = id;
  plan = null; $("planTip").hidden = true;
  rail.sync(id);
  for (const b of toolsEl.children) b.classList.toggle("on", +b.dataset.tool === id);
  view.classList.toggle("pan", id === PAN);
  $("toolInfo").textContent = toolText(id);
  $("zone").hidden = true;
}
setTool(PAN);

const pointers = new Map(); // pointerId -> { x, y }
let drag = null;            // { kind: "pan"|"tool", ... }
let pinch = null;

const local = (e) => within(view, e);
const tileAt = (sx, sy) => { const [mx, my] = toMap(sx, sy); return [Math.floor(mx / TILE), Math.floor(my / TILE)]; };
const onMap = (tx, ty) => tx >= 0 && ty >= 0 && tx < sim.tilesW && ty < sim.tilesH;

function useTool(tx, ty, first, from) {
  if (!onMap(tx, ty) || !session.had) return;
  if (tool === TOOL.QUERY) { if (first) ask(tx, ty); return; }
  if (first) session.submit(["t", tool, tx, ty, tx, ty, 1]);
  else session.submit(["t", tool, from[0], from[1], tx, ty, 0]);
}
const drawsLines = () => TOOL_SIZE[tool] === 1 && tool !== TOOL.QUERY; // held down and moved, it goes on building
let queryAt = null;

view.addEventListener("pointerdown", (e) => {
  view.focus();
  const [sx, sy] = local(e);
  setByKeys(false);
  fling = null; rail.close();
  if (phone.on && document.body.classList.contains("side")) return; // this touch only closes the panel
  pointers.set(e.pointerId, { x: sx, y: sy });
  try { view.setPointerCapture(e.pointerId); } catch { /* gone */ }
  $("zone").hidden = true;
  if (pointers.size === 2) { // two fingers: move and zoom, whatever the tool
    const [a, b] = [...pointers.values()];
    const [pmx, pmy] = toMap((a.x + b.x) / 2, (a.y + b.y) / 2);
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom: cam.zoom, mx: pmx, my: pmy };
    drag = null; dropPlan(); // and a finger that was about to build does not
    return;
  }
  if (pointers.size > 2) return;
  if (e.pointerType === "touch") { touchDown(sx, sy); return; }
  const panning = tool === PAN || e.button === 1 || e.button === 2;
  if (panning) {
    const [dmx, dmy] = toMap(sx, sy);
    drag = { kind: "pan", mx: dmx, my: dmy };
    view.classList.add("panning");
  } else if (e.button === 0) {
    const [tx, ty] = tileAt(sx, sy);
    hand.over = true; hand.tx = tx; hand.ty = ty;
    drag = { kind: "tool", last: [tx, ty], line: drawsLines() };
    useTool(tx, ty, true);
  }
});
view.addEventListener("pointermove", (e) => {
  const [sx, sy] = local(e);
  const p = pointers.get(e.pointerId);
  if (p) { p.x = sx; p.y = sy; }
  if (byKeys) { // a nudge of the mouse does not take the pointer from the keys, a real move does
    mouseRest = mouseRest || [sx, sy];
    if (Math.hypot(sx - mouseRest[0], sy - mouseRest[1]) < 10) return;
    setByKeys(false);
  }
  mouseAt = [sx, sy];
  if (pinch && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    cam.zoom = Math.min(4, Math.max(minZoom(), pinch.zoom * d / Math.max(1, pinch.d)));
    camPut(pinch.mx, pinch.my, cx, cy);
    clampCam();
    return;
  }
  if (e.pointerType === "touch") { if (p) touchMove(sx, sy); return; }
  const [tx, ty] = tileAt(sx, sy);
  hand.over = true;
  hand.tx = tx; hand.ty = ty;
  if (!drag) return;
  if (drag.kind === "pan") {
    camPut(drag.mx, drag.my, sx, sy);
    clampCam();
  } else if (drag.line && (tx !== drag.last[0] || ty !== drag.last[1]) && onMap(tx, ty)) {
    useTool(tx, ty, false, drag.last);
    drag.last = [tx, ty];
  }
});
function pointerEnd(e) {
  const had = pointers.delete(e.pointerId);
  if (had && e.pointerType === "touch") touchUp(e.type === "pointerup");
  if (pointers.size < 2) pinch = null;
  if (pointers.size === 0) { drag = null; view.classList.remove("panning"); if (e.pointerType === "touch") hand.over = false; }
}

// ---- fingers
//
// With the hand, a finger drags the map (which glides on when let go) and a tap asks what is there. With a tool
// the finger first shows what it will build, and builds when it is lifted, so that there is time to aim, and a
// second finger (which moves and zooms the map) calls it off. A building is shown above the finger once the
// finger has moved or stayed, as it would be under it; a tap builds where it taps. Roads, rails and lines run
// straight from where the finger came down, with one corner; the bulldozer and parks follow the finger.
const TAP_PX = 10, STAY_MS = 220, LIFT_PX = 64, LIFT_MS = 120;
const STRAIGHT = [TOOL.ROAD, TOOL.RAILROAD, TOOL.WIRE];
const WATER_COST = { [TOOL.ROAD]: 50, [TOOL.RAILROAD]: 100, [TOOL.WIRE]: 25 }; // a bridge, a tunnel, a cable: connect.cpp
let fling = null; // the map gliding on: screen px a ms

function dropPlan() { plan = null; $("planTip").hidden = true; hand.over = false; }
function touchDown(sx, sy) {
  const now = performance.now();
  if (tool === PAN) {
    const [mx, my] = toMap(sx, sy);
    drag = { kind: "pan", mx, my, tap: { x: sx, y: sy, at: now }, trail: [[now, sx, sy]] };
    return;
  }
  if (!onMap(...tileAt(sx, sy))) return;
  plan = { x: sx, y: sy, x0: sx, y0: sy, at: now, liftAt: 0, from: tileAt(sx, sy), path: [], across: null, bad: false, cost: 0 };
  thinkPlan(now, 0);
}
function touchMove(sx, sy) {
  if (plan) { plan.x = sx; plan.y = sy; return; } // frame() does the rest
  if (!drag || drag.kind !== "pan") return;
  if (drag.tap) {
    if (Math.hypot(sx - drag.tap.x, sy - drag.tap.y) < TAP_PX) return;
    drag.tap = null;
    [drag.mx, drag.my] = toMap(sx, sy); // from here, without a jump
  }
  drag.trail.push([performance.now(), sx, sy]);
  if (drag.trail.length > 8) drag.trail.shift();
  camPut(drag.mx, drag.my, sx, sy);
  clampCam();
}
/** A finger left the screen; lifted, or taken away by the phone (a call, a gesture of its own). */
function touchUp(lifted) {
  const now = performance.now();
  if (pointers.size === 1 && pinch) { // one of two: the other goes on moving the map
    const [q] = pointers.values(), [mx, my] = toMap(q.x, q.y);
    drag = { kind: "pan", mx, my, tap: null, trail: [[now, q.x, q.y]] };
    return;
  }
  if (pointers.size) return;
  if (plan) {
    if (lifted) { thinkPlan(now, 0); buildPlan(); }
    dropPlan();
  } else if (lifted && drag && drag.kind === "pan") {
    if (drag.tap) { if (now - drag.tap.at < 500) ask(...tileAt(drag.tap.x, drag.tap.y)); return; }
    const end = drag.trail[drag.trail.length - 1][0], t = now - end < 120 ? drag.trail.filter((s) => end - s[0] < 100) : []; // held still before it was lifted: no glide
    if (t.length < 2) return;
    const a = t[0], b = t[t.length - 1], dt = Math.max(8, b[0] - a[0]), vx = (b[1] - a[1]) / dt, vy = (b[2] - a[2]) / dt;
    if (Math.hypot(vx, vy) > 0.15) fling = { vx, vy };
  }
}
function ask(tx, ty) { if (onMap(tx, ty) && session.had) { queryAt = { tx, ty }; sim.query(tx, ty); } }

/** May something be built on this tile? As the engine decides it (tool.cpp: prepareBuildingSite, tally). */
function free(x, y, bulldozes) {
  if (!onMap(x, y)) return false;
  const t = sim.tile(x, y) & LOMASK;
  return t === 0 || (bulldozes && ((t >= 5 && t <= 47) || (t >= 210 && t <= 220) || (t >= 860 && t <= 869)));
}
/** Work out what the finger means now. */
function thinkPlan(now, dt) {
  const p = plan;
  if (!p) return;
  if (!p.liftAt && (Math.hypot(p.x - p.x0, p.y - p.y0) > TAP_PX || now - p.at > STAY_MS)) p.liftAt = now;
  if (p.liftAt && dt) { // near an edge, and going that way, the map comes along
    const L = phone.on ? $("rail").offsetLeft + $("rail").offsetWidth : 0, T = phone.on ? $("top").offsetHeight : 0, m = 44, away = 24;
    const u = p.x < L + m && p.x < p.x0 - away ? -1 : p.x > vw - m && p.x > p.x0 + away ? 1 : 0;
    const w = p.y < T + m && p.y < p.y0 - away ? -1 : p.y > vh - m && p.y > p.y0 + away ? 1 : 0;
    if (u || w) { const [dx, dy] = unproject(u * 0.4 * dt, w * 0.4 * dt); cam.x += dx; cam.y += dy; clampCam(); }
  }
  const n = TOOL_SIZE[tool], lift = n > 1 && p.liftAt ? LIFT_PX * Math.min(1, (now - p.liftAt) / LIFT_MS) : 0;
  let [tx, ty] = p.liftAt ? tileAt(p.x, p.y - lift) : p.from; // a tap is where it came down
  tx = Math.min(sim.tilesW - 1, Math.max(0, tx)); ty = Math.min(sim.tilesH - 1, Math.max(0, ty));
  const [fx, fy] = p.from;
  if (n > 1 || tool === TOOL.QUERY) {
    const [rx, ry] = toolRect(tool, tx, ty), dozes = !!sim.st[S.AUTO_BULLDOZE];
    p.path = [[tx, ty]]; p.cost = TOOL_COST[tool];
    p.bad = tool !== TOOL.QUERY && spansBorder(rx, ry, n);
    if (tool !== TOOL.QUERY) for (let i = 0; i < n && !p.bad; i++) for (let j = 0; j < n; j++) if (!free(rx + i, ry + j, dozes)) { p.bad = true; break; }
  } else if (STRAIGHT.includes(tool)) {
    let dx = tx - fx, dy = ty - fy;
    if (Math.abs(dy) * 6 <= Math.abs(dx)) dy = 0; else if (Math.abs(dx) * 6 <= Math.abs(dy)) dx = 0; // a finger is not a ruler
    if (!dx && !dy) p.across = null; else if (p.across === null) p.across = Math.abs(dx) >= Math.abs(dy); // the way it set out
    p.path = [[fx, fy]];
    const go = (sx, sy, k) => { for (let i = 0; i < k; i++) { const [x, y] = p.path[p.path.length - 1]; p.path.push([x + sx, y + sy]); } };
    if (p.across) { go(Math.sign(dx), 0, Math.abs(dx)); go(0, Math.sign(dy), Math.abs(dy)); }
    else { go(0, Math.sign(dy), Math.abs(dy)); go(Math.sign(dx), 0, Math.abs(dx)); }
    p.cost = 0;
    for (const [x, y] of p.path) { const t = sim.tile(x, y) & LOMASK; p.cost += t >= 2 && t <= 4 ? WATER_COST[tool] : TOOL_COST[tool]; }
  } else {
    if (!p.path.length) p.path.push([fx, fy]);
    let [x, y] = p.path[p.path.length - 1];
    while ((x !== tx || y !== ty) && p.path.length < 1500) { if (Math.abs(tx - x) >= Math.abs(ty - y)) x += Math.sign(tx - x); else y += Math.sign(ty - y); p.path.push([x, y]); }
    p.cost = new Set(p.path.map((q) => q.join())).size * TOOL_COST[tool];
  }
  const end = p.path[p.path.length - 1];
  hand.over = true; hand.tx = end[0]; hand.ty = end[1]; // the others see where
  const tip = $("planTip");
  tip.hidden = !p.liftAt || tool === TOOL.QUERY;
  if (tip.hidden) return;
  tip.textContent = p.bad ? "Not here" : (n === 1 && p.path.length > 1 ? "~" : "") + "$" + p.cost.toLocaleString("en-US");
  tip.classList.toggle("bad", p.bad);
  tip.style.left = Math.min(vw - 50, Math.max(50, p.x)) + "px";
  tip.style.top = Math.max(50, p.y - (n > 1 ? LIFT_PX + 24 * n * cam.zoom / 2 + 34 : 74)) + "px";
}
function buildPlan() {
  const path = plan.path, put = (a, b, first) => session.submit(["t", tool, a[0], a[1], b[0], b[1], first]);
  if (tool === TOOL.QUERY) { ask(...path[0]); return; }
  if (!session.had) return;
  put(path[0], path[0], 1);
  for (let i = 0, j; i < path.length - 1; i = j) { // a run of tiles in one direction is one command
    const dx = path[i + 1][0] - path[i][0], dy = path[i + 1][1] - path[i][1];
    for (j = i + 1; j + 1 < path.length && path[j + 1][0] - path[j][0] === dx && path[j + 1][1] - path[j][1] === dy;) j++;
    put(path[i], path[j], 0);
  }
  try { navigator.vibrate?.(plan.bad ? [12, 40, 12] : 10); } catch { /* not here */ }
}
function glide(dt) {
  if (!fling) return;
  const [dx, dy] = unproject(-fling.vx * dt, -fling.vy * dt), was = cam.x + cam.y * 7919;
  cam.x += dx; cam.y += dy; clampCam();
  const k = Math.exp(-dt / 320);
  fling.vx *= k; fling.vy *= k;
  if (Math.hypot(fling.vx, fling.vy) < 0.02 || cam.x + cam.y * 7919 === was) fling = null;
}
view.addEventListener("pointerup", pointerEnd);
view.addEventListener("pointercancel", pointerEnd);
view.addEventListener("pointerleave", () => { mouseAt = null; if (byKeys) mouseRest = null; else if (!drag) hand.over = false; });
view.addEventListener("contextmenu", (e) => e.preventDefault());
view.addEventListener("wheel", (e) => {
  e.preventDefault();
  const [sx, sy] = local(e);
  if (e.ctrlKey) zoomAt(sx, sy, cam.zoom * Math.exp(-e.deltaY / 100)); // trackpad pinch
  else zoomStep(e.deltaY < 0 ? 1 : -1, sx, sy);
}, { passive: false });

// The pointer by keys, for those who would rather not use a mouse: the arrows move it a tile at a time and the
// view follows; with Shift they scroll the map and the pointer goes along, staying where it is on the screen (the
// user, 2026-12-12: "shift arrow should scroll the map also dragging the cursor"). Space or Enter uses the tool there, and held down while the pointer moves
// draws roads, rails and lines. With the hand, Space or Enter goes to the tools to pick one.
const STEP_WAIT = 260, STEP_MS = 70, SCROLL = 900; // ms, ms, screen pixels a second (as WASD)
const arrows = new Set();
let mouseAt = null, mouseRest = null, stepAt = 0, shift = false, scrolled = 0;
let dropKey = "", dropPicks = false; // the key held down to build; whether letting it go opens the tools
function setByKeys(on) {
  if (on === byKeys) return;
  byKeys = on;
  if (on) mouseRest = mouseAt; else dropKey = "";
  view.classList.toggle("keys", on);
}
const handAt = () => toScreen(hand.tx * TILE + TILE / 2, hand.ty * TILE + TILE / 2);
function handSeen() {
  const [sx, sy] = handAt();
  return hand.over && onMap(hand.tx, hand.ty) && sx >= 0 && sy >= 0 && sx <= vw && sy <= vh;
}
/** The keys take the pointer. False if it was nowhere to be seen: it is now in the middle of the view. */
function takePointer() {
  if (document.activeElement !== view) view.focus();
  setByKeys(true);
  if (handSeen()) return true;
  const [tx, ty] = tileAt(vw / 2, vh / 2);
  hand.over = true; dropKey = "";
  hand.tx = Math.min(sim.tilesW - 1, Math.max(0, tx)); hand.ty = Math.min(sim.tilesH - 1, Math.max(0, ty));
  return false;
}
function movePointer(dx, dy, scroll) {
  const from = [hand.tx, hand.ty];
  hand.tx = Math.min(sim.tilesW - 1, Math.max(0, hand.tx + dx)); hand.ty = Math.min(sim.tilesH - 1, Math.max(0, hand.ty + dy));
  if (hand.tx === from[0] && hand.ty === from[1]) return;
  $("zone").hidden = true;
  if (scroll) { cam.x += (hand.tx - from[0]) * TILE; cam.y += (hand.ty - from[1]) * TILE; clampCam(); } // at the map's edge the view stops and the pointer goes on
  if (dropKey && drawsLines()) useTool(hand.tx, hand.ty, false, from);
  followPointer();
}
/** Scroll the view when the keys' pointer comes near its edge. */
function followPointer() {
  const [sx, sy] = handAt(), m = Math.min(120, vw / 5, vh / 5);
  const u = Math.min(0, sx - m) + Math.max(0, sx - (vw - m)), w = Math.min(0, sy - m) + Math.max(0, sy - (vh - m));
  if (!u && !w) return;
  const [dx, dy] = unproject(u, w);
  cam.x += dx; cam.y += dy;
  clampCam();
}
function keyStep(now, dt) { // arrows held down
  if (!arrows.size || !byKeys) return;
  let n;
  if (shift) { // every frame, so that the map glides; whole tiles, the rest kept for the next frame
    scrolled += SCROLL * dt / 1000 / (TILE * cam.zoom);
    n = Math.floor(scrolled); scrolled -= n;
    if (!n) return;
  } else {
    if (now < stepAt) return;
    stepAt = now + STEP_MS;
    n = Math.max(1, Math.round(1 / cam.zoom)); // far out, tiles are small: more of them
  }
  for (const k of arrows) movePointer(ARROWS[k][0] * n, ARROWS[k][1] * n, shift); // one way, then the other: a line drawn has no gaps
}
function keyZoom(dir) { // about the pointer, if the keys have it
  if (!byKeys) { zoomStep(dir); return; }
  takePointer();
  zoomStep(dir, ...handAt());
  followPointer();
}

const keys = new Set();
addEventListener("keydown", (e) => {
  shift = e.shiftKey;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || document.querySelector("dialog[open]")) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (["a", "d", "w", "s"].includes(k)) { keys.add(k); e.preventDefault(); }
  else if (ARROWS[k]) {
    e.preventDefault();
    if (arrows.has(k) || drag) return;
    if (!arrows.size) stepAt = performance.now() + STEP_WAIT;
    arrows.add(k); scrolled = 0;
    // the same way on the map in both views: at an angle, up is up and to the left, the way the streets run
    if (takePointer()) movePointer(ARROWS[k][0], ARROWS[k][1], shift);
  }
  else if (k === " " || k === "Enter") {
    if (e.target instanceof Element && e.target.closest("button, a")) return; // it presses that
    e.preventDefault();
    if (e.repeat || dropKey || drag) return;
    if (tool === PAN) { dropKey = k; dropPicks = true; return; }
    if (!takePointer()) return; // first show where it would go
    dropKey = k; dropPicks = false;
    useTool(hand.tx, hand.ty, true);
  }
  else if (k === "+" || k === "=") keyZoom(1);
  else if (k === "-") keyZoom(-1);
  else if (k === "Escape") setTool(PAN);
  else if (k === "v") setIso(!cam.iso); // the view: the ground flat on, or at an angle
  else if (TOOL_KEYS[k] && !e.repeat) {
    // a letter picks a tool; where a letter has two, pressing it again takes the other
    const list = TOOL_KEYS[k], at = list.indexOf(tool);
    if (k === "b") { beforeDozer = tool === TOOL.BULLDOZER ? beforeDozer : tool; dozerDown = performance.now(); }
    setTool(list[(at + 1) % list.length]);
    if (document.activeElement !== view) view.focus(); // Space and Enter are the tool's now, not the last button's
  }
  else if (k === "l") { setSky(SKIES[(SKIES.indexOf(skyMode) + 1) % SKIES.length]); banner("Light: " + SKY_NAMES[skyMode], 2500); }
  else if (k === "k") { setWeather(WEATHERS[(WEATHERS.indexOf(weatherMode) + 1) % WEATHERS.length]); banner("Weather: " + WEATHER_NAMES[weatherMode], 2500); }
  else if (k === "n") { showNormals = !showNormals; banner(showNormals ? "The normal map: which way every surface faces" : "The lit picture", 2500); }
  else if (k === "x") { setExactArt(!exactArt); banner(exactArt ? "Buildings: the original pixels, stretched" : "Buildings: enhanced walls", 2500); }
  else if (k >= "0" && k <= "4") session.submit(["speed", +k]);
});
addEventListener("keyup", (e) => {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  keys.delete(k); arrows.delete(k); shift = e.shiftKey;
  if (k === dropKey) {
    dropKey = "";
    // on letting go, so that the same press does not also press the button
    if (dropPicks && tool === PAN && !document.querySelector("dialog[open]")) toolsEl.querySelector('[data-tool="' + TOOL.ROAD + '"]').focus();
  }
  // B held down while clicking is the bulldozer for just that long: let go and the tool from before is back. A tap keeps it.
  if (k === "b" && dozerDown && tool === TOOL.BULLDOZER && performance.now() - dozerDown > HOLD_MS) setTool(beforeDozer);
  if (k === "b") dozerDown = 0;
});
addEventListener("blur", () => { keys.clear(); arrows.clear(); dropKey = ""; shift = false; dozerDown = 0; });
function keyPan(dt) {
  if (!keys.size) return;
  const v = 900 * dt / 1000; // screen pixels: the keys move the view the way they point
  let u = 0, w = 0;
  if (keys.has("a")) u -= v;
  if (keys.has("d")) u += v;
  if (keys.has("w")) w -= v;
  if (keys.has("s")) w += v;
  const [dx, dy] = unproject(u, w);
  cam.x += dx; cam.y += dy;
  clampCam();
}

// ---------------------------------------------------------------- what the city says

function addNews(text, x, y, dist = -1) {
  const at = onMap(x, y) ? [x, y] : null;
  if (dist >= 0 && isWorld()) text = distName(dist) + ": " + text;
  if (news.length && news[0].text === text && performance.now() - news[0].t < 4000) return;
  news.unshift({ text, at, t: performance.now() });
  if (news.length > 12) news.length = 12;
  const tk = $("ticker");
  tk.textContent = text; tk.dataset.at = at ? at.join(",") : "";
  const ol = $("news");
  ol.textContent = "";
  for (const n of news) {
    const li = document.createElement("li");
    li.textContent = n.text;
    if (n.at) { li.className = "at"; li.title = "Go there"; li.addEventListener("click", () => goTo(n.at[0], n.at[1])); }
    ol.append(li);
  }
}
$("ticker").addEventListener("click", () => { const a = $("ticker").dataset.at; if (a) { const [x, y] = a.split(",").map(Number); goTo(x, y); } });

const sounds = new Map();
function playSound(name) {
  if (!soundOn || !/^[A-Za-z]+$/.test(name)) return; // the bulldozer's "Explosion-High" and "-Low" have no file: silent, as they always were
  const now = performance.now();
  let s = sounds.get(name);
  if (!s) { s = { audio: new Audio("sounds/" + name + ".mp3"), at: 0 }; sounds.set(name, s); }
  if (now - s.at < 400) return;
  s.at = now;
  try { s.audio.currentTime = 0; s.audio.volume = 0.5; s.audio.play().catch(() => {}); } catch { /* not allowed yet */ }
}

function banner(text, ms = 8000) {
  const b = $("banner");
  b.textContent = text; b.hidden = false;
  clearTimeout(banner.timer);
  banner.timer = setTimeout(() => { b.hidden = true; }, ms);
}

function onSimEvent(kind, a, b, c, d, text, actor, dist) {
  const mine = actor === session.selfId;
  switch (kind) {
    case EV.MESSAGE: {
      if (actor && !mine) break; // "not enough funds" is for the one who tried
      // an empty district's advice ("more residential zones needed") is noise, unless it is the one in view
      if (!actor && isWorld() && dist !== sim.focus && sim.stateOf(dist)[S.POP] === 0) break;
      // With many cities going, the news is of the ones on the screen (zoomed far out: of the one in the middle) -- the user,
      // 2026-12-13: "maybe it should only show log messages for cities which you're directly looking at"
      if (!actor && isWorld() && dist !== sim.focus && (seen.length > 4 || !seen.includes(dist))) break;
      const msg = MESSAGES[a - 1];
      if (msg && msg !== "x") addNews(msg, b, c, actor ? -1 : dist);
      if (msg && msg !== "x" && actor && phone.on) banner(msg, 2200); // a phone's news line is short or not there
      break;
    }
    case EV.SOUND: {
      const [channel, name] = text.split("/");
      // Only the city itself is heard (the district in view). The tools say nothing, and neither does a refusal
      // ("uh-uh", "sorry"): the outline turns red and the news says why.
      if (channel === "interface") { if (mine) refusedAt = performance.now(); }
      else if (dist === sim.focus) playSound(name);
      break;
    }
    case EV.ZONE: {
      if (!queryAt) break;
      const z = $("zone"), lv = (i) => ZONE_LEVELS[((b >> (i * 5)) & 31) - 1] || "";
      z.textContent = "";
      const h = document.createElement("b");
      h.textContent = ZONE_KINDS[a - 1] || "Land";
      z.append(h);
      for (const [label, i] of [["Density", 0], ["Value", 1], ["Crime", 2], ["Pollution", 3], ["Growth", 4]]) {
        const row = document.createElement("div"), l = document.createElement("span");
        l.textContent = label; row.append(l, lv(i)); z.append(row);
      }
      const [sx, sy] = toScreen(queryAt.tx * TILE + TILE, queryAt.ty * TILE + TILE);
      z.style.left = Math.min(vw - 190, Math.max(4, sx + 8)) + "px";
      z.style.top = Math.min(vh - 140, Math.max(4, sy + 8)) + "px";
      z.hidden = false;
      queryAt = null;
      break;
    }
    case EV.BUDGET:
      if (!sim.refresh()[S.AUTO_BUDGET]) addNews("A new year: the budget is in your hands (Budget).", -1, -1);
      break;
    case EV.EARTHQUAKE: if (dist === sim.focus) shakeUntil = performance.now() + 3000; break;
    case EV.WIN: banner("The scenario is won. The city is yours to keep building."); break;
    case EV.LOSE: banner("The scenario is lost. You can keep playing, or start another city."); break;
    case EV.LOADED: forgetAllPictures(); break;
    default: break;
  }
}

// ---------------------------------------------------------------- top bar

let lastName = "";
function drawBar() {
  const st = sim.refresh();
  const shown = sim.cityName + (isWorld() ? " · " + distName(sim.focus) : "");
  if (shown !== lastName) { lastName = shown; $("cityName").textContent = shown; document.title = sim.cityName + " · Micropolis Together"; }
  const t = st[S.CITY_TIME];
  $("date").textContent = MONTHS[Math.floor(t / 4) % 12] + " " + (Math.floor(t / 48) + st[S.START_YEAR]);
  $("funds").textContent = money(st[S.FUNDS]);
  $("pop").textContent = st[S.WORLD_POP].toLocaleString("en-US");
  const bars = $("rci").querySelectorAll("b");
  [st[S.RES_VALVE] / 2000, st[S.COM_VALVE] / 1500, st[S.IND_VALVE] / 1500].forEach((v, i) => {
    v = Math.max(-1, Math.min(1, v));
    bars[i].style.height = Math.abs(v) * 50 + "%";
    bars[i].style.top = v >= 0 ? (50 - v * 50) + "%" : "50%";
  });
  for (const b of $("speed").children) b.classList.toggle("on", +b.dataset.speed === st[S.SPEED]);
}
for (const b of $("speed").children) b.addEventListener("click", () => session.submit(["speed", +b.dataset.speed]));
$("cityName").addEventListener("click", () => {
  const n = prompt("Name of the city" + (room ? " (for everyone in the room)" : ""), sim.cityName);
  if (n && cleanText(n, 40)) session.submit(["name", cleanText(n, 40)]);
});
$("menuBtn").addEventListener("click", () => document.body.classList.toggle("side"));
$("stage").addEventListener("pointerdown", () => document.body.classList.remove("side"));

// ---------------------------------------------------------------- dialogs

const focused = (el) => document.activeElement === el;
for (const d of document.querySelectorAll("dialog")) d.addEventListener("toggle", () => { $("zone").hidden = true; if (phone.on) d.scrollTop = 0; }); // its Done button, focused, would scroll a small one to the end
for (const b of document.querySelectorAll("#side button")) b.addEventListener("click", () => { $("zone").hidden = true; if (phone.on && b.id.endsWith("Btn")) document.body.classList.remove("side"); });
function drawBudget() {
  if (!$("budgetDlg").open) return;
  const st = sim.st;
  const set = (id, v) => { const el = $(id); if (!focused(el) && +el.value !== v) el.value = v; };
  set("tax", st[S.TAX]); set("road", st[S.ROAD_PCT]); set("police", st[S.POLICE_PCT]); set("fire", st[S.FIRE_PCT]);
  $("taxOut").textContent = $("tax").value + "%";
  $("roadOut").textContent = $("road").value + "% of " + money(st[S.ROAD_FUND]);
  $("policeOut").textContent = $("police").value + "% of " + money(st[S.POLICE_FUND]);
  $("fireOut").textContent = $("fire").value + "% of " + money(st[S.FIRE_FUND]);
  $("taxFund").textContent = money(st[S.TAX_FUND]);
  $("budgetFunds").textContent = money(st[S.FUNDS]);
  $("autoBudget").checked = !!st[S.AUTO_BUDGET];
  $("budgetAllRow").hidden = !isWorld();
  $("budgetWhere").textContent = isWorld() ? "district " + distName(sim.focus) + ", one treasury for the world" : "one budget for everyone in the room";
}
// A world's tax and funding are each district's own, unless the box says all of them.
const budgetScope = () => (isWorld() && !$("budgetAll").checked ? sim.focus : -1);
$("budgetBtn").addEventListener("click", () => { $("budgetDlg").showModal(); drawBudget(); });
$("tax").addEventListener("change", () => session.submit(["tax", +$("tax").value, budgetScope()]));
for (const id of ["road", "police", "fire"]) {
  $(id).addEventListener("change", () => { session.submit(["fund", +$("road").value, +$("police").value, +$("fire").value, budgetScope()]); $(id).blur(); });
}
$("tax").addEventListener("change", () => $("tax").blur());
$("autoBudget").addEventListener("change", () => session.submit(["opt", 0, $("autoBudget").checked ? 1 : 0]));

function drawEval() {
  if (!$("evalDlg").open) return;
  const st = sim.st, rows = [];
  if (isWorld()) rows.push(["District", distName(sim.focus)], ["World population", st[S.WORLD_POP].toLocaleString("en-US")]);
  rows.push(["City class", CLASSES[st[S.CLASS]] || ""], ["Population", st[S.POP].toLocaleString("en-US") + " (" + (st[S.POP_DELTA] >= 0 ? "+" : "") + st[S.POP_DELTA].toLocaleString("en-US") + ")"],
    ["Assessed value", money(st[S.ASSESSED])], ["Level", LEVELS[st[S.LEVEL]] || ""],
    ["Is the mayor doing a good job?", st[S.YES] + "% yes"]);
  const body = $("evalBody");
  body.textContent = "";
  const big = document.createElement("div");
  big.className = "big";
  big.textContent = "Score " + st[S.SCORE] + " (" + (st[S.SCORE_DELTA] >= 0 ? "+" : "") + st[S.SCORE_DELTA] + ")";
  const table = document.createElement("table");
  const add = (a, b) => { const tr = table.insertRow(); tr.insertCell().textContent = a; tr.insertCell().textContent = b; };
  for (const [a, b] of rows) add(a, b);
  const h = document.createElement("h3");
  h.textContent = "Worst problems";
  const probs = document.createElement("table");
  let any = false;
  for (let k = 0; k < 4; k++) {
    const p = st[S.PROBLEM + k], v = st[S.PROBLEM_VOTES + k];
    if (p >= 0 && p < PROBLEMS.length && v > 0) { const tr = probs.insertRow(); tr.insertCell().textContent = PROBLEMS[p]; tr.insertCell().textContent = v + "%"; any = true; }
  }
  if (!any) { const tr = probs.insertRow(); tr.insertCell().textContent = "None yet"; tr.insertCell(); }
  body.append(big, table, h, probs);
}
$("evalBtn").addEventListener("click", () => { $("evalDlg").showModal(); drawEval(); });

const GRAPHS = [["Residential", "#58c26a", S.P_RES_HIST], ["Commercial", "#5b9bf0", S.P_COM_HIST], ["Industrial", "#e7c64a", S.P_IND_HIST],
  ["Funds", "#8fd694", S.P_MONEY_HIST], ["Crime", "#e0605a", S.P_CRIME_HIST], ["Pollution", "#b08a5a", S.P_POLLUTION_HIST]];
const graphOn = GRAPHS.map(() => true);
GRAPHS.forEach(([label, color], i) => {
  const l = document.createElement("label"), c = document.createElement("input"), k = document.createElement("i");
  c.type = "checkbox"; c.checked = true; k.style.background = color;
  c.addEventListener("change", () => { graphOn[i] = c.checked; drawGraph(); });
  l.append(c, k, label);
  $("graphKey").append(l);
});
function drawGraph() {
  if (!$("graphDlg").open) return;
  const st = sim.refresh(), h16 = sim.mod.HEAP16, cv = $("graph"), g = cv.getContext("2d");
  const span = +document.querySelector('input[name="span"]:checked').value; // 0: 120 months, 1: 120 years
  const W = cv.width, H = cv.height, pad = 8;
  g.clearRect(0, 0, W, H);
  g.strokeStyle = "#36414c"; g.lineWidth = 1;
  for (let k = 0; k <= 10; k++) { const x = pad + (W - 2 * pad) * k / 10; g.beginPath(); g.moveTo(x, pad); g.lineTo(x, H - pad); g.stroke(); }
  const series = GRAPHS.map(([, , ptr]) => { const base = (st[ptr] >> 1) + span * 120; return Array.from({ length: 120 }, (_, k) => h16[base + k]); });
  // the three zone curves share one scale, as in the game; the others run 0 to 255
  const zoneMax = Math.max(255, ...series[0], ...series[1], ...series[2]);
  series.forEach((v, i) => {
    if (!graphOn[i]) return;
    const max = i < 3 ? zoneMax : 255;
    g.strokeStyle = GRAPHS[i][1]; g.lineWidth = 3; g.lineJoin = "round";
    g.beginPath();
    for (let k = 0; k < 120; k++) { // index 0 is the newest: it goes on the right
      const x = W - pad - (W - 2 * pad) * k / 119, y = H - pad - (H - 2 * pad) * Math.max(0, Math.min(max, v[k])) / max;
      if (k) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.stroke();
  });
}
$("graphBtn").addEventListener("click", () => { $("graphDlg").showModal(); drawGraph(); });
for (const r of document.querySelectorAll('input[name="span"]')) r.addEventListener("change", drawGraph);

const shared = () => !!room && session.playerIds.length > 1;
const sure = (what) => !shared() || confirm(what + " replaces the city for everyone in the room. Go on?");
const pretty = (f) => f.replace(/_/g, " ").replace(/\b[a-z]/g, (c) => c.toUpperCase());
// In a world, a city (a file or one of the list) goes into the district in
// view and the rest of the world stays, unless the box is unticked.
const intoDistrict = (box = "intoDistrict") => isWorld() && $(box).checked;
const closeDialogs = () => { for (const d of document.querySelectorAll("dialog[open]")) d.close(); };
function putCity(bytes, name) {
  const d = sim.focus;
  if (shared() && !confirm(name + " replaces district " + distName(d) + " for everyone in the room. Go on?")) return false;
  session.submit(["put", d, bytesToBase64(bytes), randomSeed()]);
  banner(name + " is now district " + distName(d), 5000);
  return true;
}
async function loadShipped(file, scenario, name) {
  const into = !scenario && intoDistrict();
  if (!into && !sure(name)) return;
  try {
    const bytes = new Uint8Array(await (await fetch("cities/" + file + ".cty")).arrayBuffer());
    if (into) { if (putCity(bytes, name)) closeDialogs(); return; }
    session.submit(["load", bytesToBase64(bytes), randomSeed(), scenario, name]);
    closeDialogs();
    if (scenario) banner("Scenario: " + name, 6000);
  } catch (e) { alert("Could not fetch that city: " + e); }
}
// The ready-made cities and the scenarios are each a list to choose from (the user, 2026-12-13: "the built in cities
// could be a dropdown", "same with scenarios").
for (const f of CITIES) $("cityPick").append(new Option(pretty(f), f));
SCENARIOS.forEach(([f, title], i) => $("scenarioPick").append(new Option(title, String(i))));
$("cityOpen").addEventListener("click", () => { const f = $("cityPick").value; loadShipped(f, 0, pretty(f)); });
$("scenarioOpen").addEventListener("click", () => { const i = +$("scenarioPick").value, [f, title] = SCENARIOS[i]; loadShipped("scenario_" + f, i + 1, title.split(":")[0]); });
// Save and Load are menus of their own, and no menu is longer than the screen (the user, 2026-12-13: "save and load
// should be toplevel things. The city menu had a scroll bar which was super confusing. Couldn't find save. No menu
// should have a scroll; split up if needed"). New city has the new land, the ready-made cities and the scenarios.
const whenSaved = (rec) => (rec && rec.at ? new Date(rec.at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
async function savedRecord(key) {
  let rec = await saves.get(key), quick = null;
  try { quick = JSON.parse(store.get(key) || "null"); } catch { quick = null; }
  if (quick && (!rec || !(rec.at >= (quick.at || 0)))) rec = quick;
  return rec && savedCommands(rec) ? rec : null;
}
$("saveMenuBtn").addEventListener("click", async () => {
  const rec = await savedRecord("mt-saved");
  $("saveNote").textContent = rec ? "Saved in this browser: " + rec.name + ", " + whenSaved(rec) + ". Saving again replaces it." : "Nothing is saved in this browser yet.";
  $("saveDlg").showModal();
});
$("saveBrowserBtn").addEventListener("click", () => {
  saveNow("mt-saved", true);
  closeDialogs();
  banner(sim.cityName + " is saved in this browser. Load brings it back.", 5000);
});
$("loadMenuBtn").addEventListener("click", async () => {
  const [kept, auto] = await Promise.all([savedRecord("mt-saved"), savedRecord("mt-auto")]);
  $("loadSavedBtn").disabled = !kept; $("loadAutoBtn").disabled = !auto;
  $("loadSavedBtn").textContent = kept ? "Saved in this browser: " + kept.name + ", " + whenSaved(kept) : "Nothing saved in this browser yet";
  $("loadAutoBtn").textContent = auto ? "Saved by itself: " + auto.name + ", " + whenSaved(auto) : "Not yet saved by itself (every 3 minutes)";
  $("loadShared").hidden = !shared();
  $("restoreBtn").hidden = !hasStash;
  $("intoFileRow").hidden = !isWorld();
  $("intoFileText").textContent = "Put a .cty file into district " + distName(sim.focus) + " only; the rest of the world stays";
  $("loadDlg").showModal();
});
for (const [id, key, what] of [["loadSavedBtn", "mt-saved", "The saved city"], ["loadAutoBtn", "mt-auto", "The city as it saved itself"]]) {
  $(id).addEventListener("click", async () => {
    const rec = await savedRecord(key), cmds = savedCommands(rec);
    if (!cmds || !sure(what)) return;
    for (const c of cmds) session.submit(c);
    closeDialogs();
  });
}
$("cityBtn").addEventListener("click", () => {
  $("cityShared").hidden = !shared();
  $("intoRow").hidden = !isWorld();
  $("intoText").textContent = "Put the ready-made city into district " + distName(sim.focus) + " only; the rest of the world stays";
  $("cityDlg").showModal();
});
$("newBtn").addEventListener("click", () => {
  if (!sure("A new city")) return;
  const g = +$("size").value;
  session.submit(["gen", randomSeed(), +$("level").value, "Micropolis", g, g]);
  closeDialogs();
});
$("saveBtn").addEventListener("click", () => {
  const a = document.createElement("a");
  sim.refresh();
  a.href = URL.createObjectURL(new Blob([isWorld() ? sim.saveWorld() : sim.saveCity(0)], { type: "application/octet-stream" }));
  a.download = (sim.cityName.replace(/[^A-Za-z0-9 _-]/g, "").trim() || "city") + (isWorld() ? ".mtw" : ".cty");
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  closeDialogs();
});
$("loadBtn").addEventListener("click", () => $("fileInput").click());
$("fileInput").addEventListener("change", async () => {
  const f = $("fileInput").files[0];
  $("fileInput").value = "";
  if (!f) return;
  const name = cleanText(f.name.replace(/\.(cty|mtw)$/i, ""), 40) || "City";
  if (f.size > 64 + 64 * (CITY_FILE_BYTES + 1)) { alert("That is not a city or world file of this game."); return; }
  const bytes = new Uint8Array(await f.arrayBuffer());
  const world = Sim.worldCommands(bytes, randomSeed);
  if (!world && f.size !== CITY_FILE_BYTES && f.size !== CITY_FILE_BYTES + MACBINARY_BYTES && f.size !== CITY_FILE_BYTES_MOP) { alert("That is not a Micropolis city file (.cty of 27,120 bytes) or a world file (.mtw)."); return; }
  if (!world && intoDistrict("intoFile")) { if (putCity(bytes, name)) closeDialogs(); return; }
  if (!sure(name)) return;
  if (world) for (const c of world) session.submit(c);
  else session.submit(["load", bytesToBase64(bytes), randomSeed(), 0, name]);
  closeDialogs();
});
$("restoreBtn").addEventListener("click", async () => {
  const cmds = savedCommands(await saves.get("mt-before-room"));
  if (!cmds || !sure("Your city")) return;
  for (const c of cmds) session.submit(c);
  closeDialogs();
});

$("disasterBtn").addEventListener("click", () => $("disasterDlg").showModal());
for (const b of $("disasterDlg").querySelectorAll("[data-disaster]")) {
  b.addEventListener("click", () => {
    if (shared() && !confirm(b.textContent + ": in everyone's city. Go on?")) return;
    session.submit(["disaster", +b.dataset.disaster, sim.focus]);
    $("disasterDlg").close();
  });
}
$("optionsBtn").addEventListener("click", () => {
  $("autoBulldoze").checked = !!sim.st[S.AUTO_BULLDOZE];
  $("disasters").checked = !!sim.st[S.DISASTERS];
  $("sound").checked = soundOn;
  $("optionsDlg").showModal();
});
$("autoBulldoze").addEventListener("change", () => session.submit(["opt", 1, $("autoBulldoze").checked ? 1 : 0]));
$("disasters").addEventListener("change", () => session.submit(["opt", 2, $("disasters").checked ? 1 : 0]));
$("sky").value = skyMode; $("weather").value = weatherMode; $("skyPick").value = skyMode; $("weatherPick").value = weatherMode;
$("skyPick").addEventListener("change", () => { setSky($("skyPick").value); $("skyPick").blur(); });   // back to the map: the keys work again
$("weatherPick").addEventListener("change", () => { setWeather($("weatherPick").value); $("weatherPick").blur(); });
$("skyTop").hidden = !cam.iso;
$("sky").addEventListener("change", () => setSky($("sky").value));
$("weather").addEventListener("change", () => setWeather($("weather").value));
$("sound").addEventListener("change", () => { soundOn = $("sound").checked; store.set("mt-sound", soundOn ? "1" : "0"); });

// ---------------------------------------------------------------- the room

let roomDirty = true, joining = false;
$("name").value = myName;
$("name").addEventListener("change", () => {
  myName = cleanText($("name").value, 20) || myName;
  $("name").value = myName;
  store.set("mt-name", myName);
  hand.sentAt = 0;
});
$("code").value = cleanText(decodeURIComponent(location.hash.slice(1)) || params.get("room") || "", 32);

let hasStash = !!(await saves.get("mt-before-room"));
// leaving: the page is going away, and IndexedDB may not finish writing. A copy goes
// into localStorage too, which writes at once; the newer of the two is used next time.
function saveNow(key = "mt-city", leaving = false) {
  if (!session.had || session.bad) return;
  sim.refresh();
  const rec = { name: sim.cityName, at: Date.now() };
  if (isWorld()) rec.world = sim.saveWorld(); else rec.city = sim.saveCity(0);
  saves.set(key, rec);
  if (key === "mt-before-room") hasStash = true;
  if (leaving || !db) {
    const text = JSON.stringify({ name: rec.name, at: rec.at, [rec.world ? "world" : "city"]: bytesToBase64(rec.world || rec.city) });
    if (!store.set(key, text)) store.del(key); // too big for it: an old copy must not win
  }
}
// The commands that bring a saved record back, or null.
function savedCommands(rec) {
  if (!rec || typeof rec !== "object") return null;
  if (rec.world instanceof Uint8Array) return Sim.worldCommands(rec.world, randomSeed);
  if (typeof rec.world === "string") { try { return Sim.worldCommands(base64ToBytes(rec.world), randomSeed); } catch { return null; } }
  if (rec.city instanceof Uint8Array) return [["load", bytesToBase64(rec.city), randomSeed(), 0, rec.name]];
  if (typeof rec.city === "string") return [["load", rec.city, randomSeed(), 0, rec.name]]; // as older versions kept it
  return null;
}

async function join() {
  if (room || joining) return;
  let code = cleanText($("code").value, 32).toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  if (!code) code = "CITY-" + (1000 + Math.floor(Math.random() * 9000));
  if (!CODE_RE.test(code)) { $("roomStatus").textContent = "A room name is 4 to 32 letters, digits, - or _."; return; }
  $("code").value = code;
  joining = true; roomDirty = true;
  $("roomStatus").textContent = "Connecting…";
  saveNow("mt-before-room"); // this city, in case the room has another
  try {
    room = await joinRoom(session, code, {
      server: params.get("server") || "",
      onClosed: (why) => { room = null; peers.clear(); roomDirty = true; banner("The room closed (" + why + "). You keep the city."); },
    });
    history.replaceState(null, "", location.pathname + location.search + "#" + code);
  } catch (e) {
    $("roomStatus").textContent = "Could not open the room: " + (e && e.message ? e.message : e);
    joining = false;
    return;
  }
  joining = false; roomDirty = true; hand.sentAt = 0;
}
function leave() {
  if (!room) return;
  room.leave();
  room = null;
  peers.clear();
  history.replaceState(null, "", location.pathname + location.search);
  roomDirty = true;
}
$("join").addEventListener("click", join);
$("code").addEventListener("keydown", (e) => { if (e.key === "Enter") join(); });
$("leave").addEventListener("click", leave);
$("veilCancel").addEventListener("click", () => {
  leave();
  // No city arrived: take back the one from before.
  if (!session.had) session.had = true;
});
$("invite").addEventListener("click", async () => {
  const url = location.origin + location.pathname + "#" + room.code;
  try { await navigator.clipboard.writeText(url); $("invite").textContent = "Link copied"; }
  catch { prompt("Copy this link", url); }
  setTimeout(() => { $("invite").textContent = "Copy invite link"; }, 2000);
});

const chatLog = [];
let lastSaid = 0;
function addChat(id, name, text) {
  chatLog.push({ id, name, text });
  if (chatLog.length > 40) chatLog.shift();
  const ol = $("chatLog");
  ol.textContent = "";
  for (const c of chatLog) {
    const li = document.createElement("li"), b = document.createElement("b");
    b.textContent = c.name; b.style.color = colorOf(c.id);
    li.append(b, c.text);
    ol.append(li);
  }
  ol.scrollTop = ol.scrollHeight;
}
$("say").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || !room) return;
  const text = cleanText($("say").value, 160), now = performance.now();
  if (!text || now - lastSaid < 700) return;
  lastSaid = now;
  $("say").value = "";
  session.sendOther({ t: "say", n: myName, s: text });
  addChat(room.selfId, myName, text);
});
const saidAt = new Map(); // id -> time of its last line: one line a half second from anyone
function onPeerMessage(from, msg) {
  if (msg.t === "say") {
    const now = performance.now(), text = cleanText(msg.s, 160);
    if (!text || now - (saidAt.get(from) || 0) < 500 || !session.open.has(from)) return;
    if (saidAt.size > 64) saidAt.clear();
    saidAt.set(from, now);
    addChat(from, cleanText(msg.n, 20) || "Player " + from, text);
    if (!document.body.classList.contains("side") && (phone.on || matchMedia("(max-width: 820px)").matches)) banner(text, 4000);
    return;
  }
  if (msg.t !== "p") return;
  if (peers.size >= 64 && !peers.has(from)) return;
  const x = Number(msg.x), y = Number(msg.y), tl = Number(msg.tool);
  peers.set(from, {
    name: cleanText(msg.n, 20), on: !!msg.on && onMap(x | 0, y | 0),
    x: x | 0, y: y | 0, tool: Number.isInteger(tl) && tl >= 0 && tl <= 15 ? tl : PAN, at: performance.now(),
  });
  roomDirty = true;
}
function sendHand(now) {
  if (!room) return;
  const on = hand.over && onMap(hand.tx, hand.ty);
  const changed = on !== hand.son || (on && (hand.tx !== hand.sx || hand.ty !== hand.sy || tool !== hand.stool));
  if (now - hand.sentAt < (changed ? 100 : 2000)) return;
  hand.sentAt = now; hand.sx = hand.tx; hand.sy = hand.ty; hand.stool = tool; hand.son = on;
  session.sendOther({ t: "p", n: myName, x: hand.tx, y: hand.ty, tool, on: on ? 1 : 0 });
}

function drawRoom() {
  roomDirty = false;
  const st = session.state, inRoom = !!room;
  $("join").hidden = inRoom; $("leave").hidden = !inRoom; $("invite").hidden = !inRoom;
  $("code").disabled = inRoom || joining; $("join").disabled = joining;
  const ids = session.playerIds;
  for (const id of [...peers.keys()]) if (!session.open.has(id)) peers.delete(id);
  const veil = $("veil");
  veil.hidden = !(inRoom && st === "joining") && !session.bad;
  if (session.bad) {
    $("veilTitle").textContent = "The city stopped";
    $("veilText").textContent = "Something went wrong inside the simulator. Reload the page: your city was saved a moment ago.";
    $("veilCancel").hidden = true;
  } else if (!veil.hidden) {
    $("veilTitle").textContent = "Joining " + room.code + "…";
    $("veilText").textContent = "Receiving the city from the players already there.";
    $("veilCancel").hidden = false;
  }
  if (!joining) {
    $("roomStatus").textContent = !inRoom ? "Playing alone. Open a room and anyone with its name or link drops into this city."
      : st === "joining" ? "Joining room " + room.code + "…"
      : st === "rehost" ? "The host left: carrying on…"
      : ids.length === 1 ? "Room " + room.code + " is open. Nobody else is here yet: send a friend the link."
      : ids.length + " players are building in room " + room.code + ".";
  }
  $("chat").hidden = !inRoom || st === "joining";
  const ul = $("players");
  ul.textContent = "";
  if (!inRoom || st === "joining") return;
  const host = st === "host" ? session.selfId : session.hostId;
  for (const id of ids) {
    const li = document.createElement("li"), dot = document.createElement("i"), note = document.createElement("small");
    dot.style.background = colorOf(id);
    const me = id === session.selfId;
    li.append(dot, me ? myName : (peers.get(id)?.name || "Player " + id), note);
    note.textContent = [me ? "you" : "", id === host ? "host" : ""].filter(Boolean).join(", ");
    ul.append(li);
  }
}

// The city from the last visit, or fresh land.
{
  let saved = await saves.get("mt-city"), quick = null;
  try { quick = JSON.parse(store.get("mt-city") || "null"); } catch { quick = null; }
  if (quick && (!saved || !(saved.at >= (quick.at || 0)))) saved = quick; // written as the page closed, or by an older version
  const cmds = savedCommands(saved);
  let ok = false;
  if (cmds) {
    for (const c of cmds) session.submit(c);
    ok = sim.refresh()[S.CITY_ID] === cmds[0][cmds[0][0] === "gen" ? 1 : 2];
  }
  if (!ok) session.submit(["gen", randomSeed(), 0, "Micropolis"]);
  session.submit(["speed", 2]);
}
layOut();
{ // a phone's own ways
  fullScreenButton($("fullBtn"));
  for (const type of ["gesturestart", "dblclick"]) document.addEventListener(type, (e) => { if (phone.on) e.preventDefault(); }); // the page itself does not zoom
  askInstead($("name"), "Your name", (i) => i.dispatchEvent(new Event("change")));
  askInstead($("code"), "Room", () => join());
  askInstead($("say"), "Say to the room", (i) => i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })));
}
sim.refresh(); sizeWorld(); // place the view now: once the page is up, only a change of world moves it

// ---------------------------------------------------------------- the clocks

// The city's clock: a worker's timer keeps going when the tab is in the background,
// so a host who looks away does not stop everyone's city.
try {
  const w = new Worker(URL.createObjectURL(new Blob(["setInterval(()=>postMessage(0),16)"], { type: "text/javascript" })));
  w.onmessage = () => session.update();
} catch {
  setInterval(() => session.update(), 16);
}

let lastFrame = performance.now(), lastSlow = 0, lastSave = performance.now(), lastAuto = performance.now();
const AUTOSAVE_MS = 3 * 60 * 1000; // a copy of its own that Load offers, beside the one the page opens with next time
function frame(now) {
  requestAnimationFrame(frame);
  keyPan(Math.min(100, now - lastFrame));
  keyStep(now, Math.min(100, now - lastFrame));
  glide(Math.min(100, now - lastFrame));
  thinkPlan(now, Math.min(100, now - lastFrame));
  lastFrame = now;
  render(now);
  sendHand(now);
  if (now - lastSlow > 250) {
    lastSlow = now;
    drawBar(); drawMini(); drawBudget(); drawEval(); drawGraph();
    if (roomDirty) drawRoom();
  }
  if (now - lastSave > 20000) { lastSave = now; saveNow(); }
  if (now - lastAuto > AUTOSAVE_MS) { lastAuto = now; saveNow("mt-auto"); }
}
requestAnimationFrame(frame);
addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveNow("mt-city", true); });
addEventListener("pagehide", () => saveNow("mt-city", true));
function layOut() {
  if (lookAtPhone()) {
    $("zone").hidden = true; dropPlan(); pointers.clear(); drag = pinch = null;
    if (phone.on) setIso(true);
  }
  resize(); clampCam();
}
addEventListener("resize", layOut);
setInterval(() => { roomDirty = true; }, 1000);

// For the tests and the curious.
// For looking the buildings over: every kind, flat and standing, on one canvas.
function buildingSheet() {
  const kinds = [];
  for (let t = 265; t <= 418; t += 9) kinds.push([t, 3]);
  for (let t = 436; t <= 609; t += 9) kinds.push([t, 3]);
  for (let t = 625; t <= 692; t += 9) kinds.push([t, 3]);
  kinds.push([765, 3], [774, 3], [698, 4], [750, 4], [784, 4], [816, 4], [716, 6]);
  for (let t = HOUSE_FIRST; t <= HOUSE_LAST; t++) kinds.push([t, 1]);
  const c = document.createElement("canvas"), per = 10, cw = 200, chh = 250;
  c.width = per * cw; c.height = Math.ceil(kinds.length / per) * chh;
  const g = c.getContext("2d");
  g.fillStyle = "#223"; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingEnabled = false; g.fillStyle = "#fff"; g.font = "11px sans-serif";
  kinds.forEach(([t, n], k) => {
    const side = n * TILE, H = shapeOf(t, n), first = n === 1 ? t : t - n - 1, art = new Uint8ClampedArray(side * side * 4);
    for (let cc = 0; cc < n; cc++) for (let r = 0; r < n; r++) {
      const id = first + r * n + cc, tx = (id & 15) * TILE, ty = (id >> 4) * TILE;
      for (let y = 0; y < TILE; y++) { const from = ((ty + y) * tilesImg.width + tx) * 4; art.set(sheet.subarray(from, from + TILE * 4), ((r * TILE + y) * side + cc * TILE) * 4); }
    }
    const x0 = (k % per) * cw, y0 = Math.floor(k / per) * chh;
    const flat = document.createElement("canvas"); flat.width = flat.height = side;
    flat.getContext("2d").putImageData(new ImageData(art, side, side), 0, 0);
    g.drawImage(flat, x0 + 4, y0 + 14, Math.min(96, side), Math.min(96, side));
    const made = sprite(art, H, side, 2), sc = document.createElement("canvas"); sc.width = made.width; sc.height = made.height;
    sc.getContext("2d").putImageData(new ImageData(made.data, made.width, made.height), 0, 0);
    const f = Math.min(1, 190 / made.width, 130 / made.height * 1);
    g.drawImage(sc, x0 + 4, y0 + 114, made.width * f, made.height * f);
    g.fillText(t + " z " + [...new Set(H)].filter((z) => z).join(","), x0 + 104, y0 + 24);
  });
  return c.toDataURL("image/png");
}
window.mt = { get tool() { return tool; }, get byKeys() { return byKeys; }, get plan() { return plan; }, phone, project, hand, sounds, light, lying, carsOf, diagonalPiece(list) { const at = new Map(list.map(([t, x, y]) => [x + "," + y, t])); return list.map(([t, x, y]) => railPiece(t, x, y, (a, b) => at.get(a + "," + b) || 0)); }, setSky, setWeather, setNormals(on) { showNormals = !!on; }, normalsOf(t, n) { const H = shapeOf(t, n), side = n * TILE, first = n === 1 ? t : t - n - 1, art = new Uint8ClampedArray(side * side * 4); for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) { const id = first + r * n + c, tx = (id & 15) * TILE, ty = (id >> 4) * TILE; for (let y = 0; y < TILE; y++) { const from = ((ty + y) * tilesImg.width + tx) * 4; art.set(sheet.subarray(from, from + TILE * 4), ((r * TILE + y) * side + c * TILE) * 4); } } const m = sprite(art, H, side, SPRITE_SCALE, !exactArt); return { width: m.width, height: m.height, colour: m.data, normal: m.normal, windows: m.glow }; }, trains, setExactArt, shapeOf, boxSprites, buildingSheet, sim, session, S, TOOL, cam, goTo, setTool, setIso, toScreen, toMap, join, leave, distName, saveNow, savedRecord, get room() { return room; }, peers, news, chatLog };

if ($("code").value) join();
