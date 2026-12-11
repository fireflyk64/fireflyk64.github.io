// app.js: the page. Draws the city, takes the player's hand, runs the room.
//
// Micropolis Together, a modified version of Micropolis. GPL-3.0-or-later
// with the additional terms of MicropolisGPLLicenseNotice.md.

import { Sim, S, EV, TOOL, TOOL_SIZE, TOOL_COST, WORLD_W, WORLD_H, bytesToBase64, base64ToBytes, CITY_FILE_BYTES, CITY_FILE_BYTES_MOP } from "./sim.js";
import { Session } from "./session.js";
import { joinRoom, CODE_RE } from "./net.js";
import { MESSAGES, ZONE_KINDS, ZONE_LEVELS } from "./strings.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const TILE = 16, MAP_PW = WORLD_W * TILE, MAP_PH = WORLD_H * TILE;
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
const TOOL_SOUNDS = { [TOOL.BULLDOZER]: "bulldozer", [TOOL.ROAD]: "road", [TOOL.RAILROAD]: "rail", [TOOL.WIRE]: "wire",
  [TOOL.PARK]: "park", [TOOL.RESIDENTIAL]: "zone", [TOOL.COMMERCIAL]: "zone", [TOOL.INDUSTRIAL]: "zone",
  [TOOL.POLICESTATION]: "police", [TOOL.FIRESTATION]: "fire", [TOOL.COALPOWER]: "coal", [TOOL.NUCLEARPOWER]: "coal",
  [TOOL.STADIUM]: "stadium", [TOOL.SEAPORT]: "seaport", [TOOL.AIRPORT]: "airport" };
const CLASSES = ["Village", "Town", "City", "Capital", "Metropolis", "Megalopolis"];
const PROBLEMS = ["Crime", "Pollution", "Housing costs", "Taxes", "Traffic", "Unemployment", "Fires"];
const LEVELS = ["Easy", "Medium", "Hard"];

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* private mode */ } },
};
const loadImage = (src) => new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("cannot load " + src)); i.src = src; });
const randomSeed = () => 1 + Math.floor(Math.random() * 0x7ffffffe);
const cleanText = (s, n) => (typeof s === "string" ? s : "").replace(/[^\x20-\x7e]/g, "").trim().slice(0, n);

// ---------------------------------------------------------------- start

const view = $("view"), ctx = view.getContext("2d");
const mini = $("mini"), mctx = mini.getContext("2d");
const [tilesImg, pixelsImg, sim] = await Promise.all([loadImage("img/tiles.png"), loadImage("img/tiles_pixels.png"), Sim.create()]);

let room = null;            // { code, selfId, leave } while in a lobbylink room
let myName = cleanText(params.get("name") || store.get("mt-name") || "", 20) || "Mayor " + (100 + Math.floor(Math.random() * 900));
const peers = new Map();    // id -> { name, x, y, tool, at }
const news = [];
let soundOn = store.get("mt-sound") !== "0";
let shakeUntil = 0;

const session = new Session(sim, {
  onState: () => { roomDirty = true; },
  onOther: onPeerMessage,
  log: (t) => { console.log("[session] " + t); },
});
sim.onEvent = onSimEvent;

// ---------------------------------------------------------------- the map picture

// The whole map is kept drawn in one canvas; each frame only tiles that changed are redrawn.
const mapCanvas = document.createElement("canvas");
mapCanvas.width = MAP_PW; mapCanvas.height = MAP_PH;
const mapCtx = mapCanvas.getContext("2d");
const drawn = new Uint16Array(WORLD_W * WORLD_H).fill(0xffff);

function drawTiles(blink) {
  const map = sim.map;
  for (let x = 0, i = 0; x < WORLD_W; x++) {
    for (let y = 0; y < WORLD_H; y++, i++) {
      const v = map[i];
      let t = v & LOMASK;
      if (blink && (v & ZONEBIT) && !(v & PWRBIT)) t = LIGHTNING;
      if (t >= 960) t = 0;
      if (drawn[i] !== t) {
        drawn[i] = t;
        mapCtx.drawImage(tilesImg, (t & 15) * TILE, (t >> 4) * TILE, TILE, TILE, x * TILE, y * TILE, TILE, TILE);
      }
    }
  }
}

const cam = { x: MAP_PW / 2, y: MAP_PH / 2, zoom: 1 }; // map pixel at the centre of the view; screen px per map px (CSS px)
const ZOOMS = [0.25, 0.375, 0.5, 0.75, 1, 1.5, 2, 3, 4];
let dpr = 1, vw = 1, vh = 1;

function resize() {
  dpr = Math.min(3, window.devicePixelRatio || 1);
  const r = view.getBoundingClientRect();
  vw = Math.max(1, Math.round(r.width)); vh = Math.max(1, Math.round(r.height));
  const w = Math.round(vw * dpr), h = Math.round(vh * dpr);
  if (view.width !== w || view.height !== h) { view.width = w; view.height = h; }
}
function clampCam() {
  const hw = vw / 2 / cam.zoom, hh = vh / 2 / cam.zoom;
  cam.x = hw * 2 >= MAP_PW ? MAP_PW / 2 : Math.min(MAP_PW - hw, Math.max(hw, cam.x));
  cam.y = hh * 2 >= MAP_PH ? MAP_PH / 2 : Math.min(MAP_PH - hh, Math.max(hh, cam.y));
}
const toMapX = (sx) => cam.x + (sx - vw / 2) / cam.zoom;
const toMapY = (sy) => cam.y + (sy - vh / 2) / cam.zoom;
function zoomAt(sx, sy, z) {
  z = Math.min(ZOOMS[ZOOMS.length - 1], Math.max(ZOOMS[0], z));
  const mx = toMapX(sx), my = toMapY(sy);
  cam.zoom = z;
  cam.x = mx - (sx - vw / 2) / z; cam.y = my - (sy - vh / 2) / z;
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

function render(now) {
  resize(); clampCam();
  sim.refresh();
  const live = session.had && !session.bad;
  if (live) drawTiles(Math.floor(now / 500) % 2 === 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#0b0e10";
  ctx.fillRect(0, 0, view.width, view.height);
  if (!live) return;
  const s = cam.zoom * dpr;
  let ox = Math.round(view.width / 2 - cam.x * s), oy = Math.round(view.height / 2 - cam.y * s);
  if (now < shakeUntil) { ox += Math.round((Math.random() - 0.5) * 12 * dpr); oy += Math.round((Math.random() - 0.5) * 12 * dpr); }
  ctx.setTransform(s, 0, 0, s, ox, oy);
  ctx.imageSmoothingEnabled = cam.zoom < 1;
  ctx.drawImage(mapCanvas, 0, 0);
  ctx.imageSmoothingEnabled = false;
  const sp = sim.sprites();
  for (let k = 0; k < sp.n; k++) {
    const o = k * 8, img = spriteImage(sp.w[o], sp.w[o + 1]);
    if (img) ctx.drawImage(img, sp.w[o + 2] + sp.w[o + 4], sp.w[o + 3] + sp.w[o + 5]);
  }
  // other players' hands, then mine
  const lw = Math.max(1.5, 2 / cam.zoom);
  ctx.font = `${Math.round(12 / cam.zoom)}px system-ui, sans-serif`;
  ctx.textBaseline = "bottom";
  for (const [id, p] of peers) {
    if (!p.on || now - p.at > 6000) continue;
    const [rx, ry, n] = toolRect(p.tool, p.x, p.y);
    ctx.lineWidth = lw; ctx.strokeStyle = colorOf(id);
    ctx.strokeRect(rx * TILE, ry * TILE, n * TILE, n * TILE);
    const label = p.name || "Player " + id, tw = ctx.measureText(label).width, th = 15 / cam.zoom;
    ctx.fillStyle = colorOf(id);
    ctx.fillRect(rx * TILE - lw / 2, ry * TILE - th, tw + 8 / cam.zoom, th);
    ctx.fillStyle = "#111";
    ctx.fillText(label, rx * TILE + 3 / cam.zoom, ry * TILE - 1 / cam.zoom);
  }
  if (hand.over && tool !== PAN) {
    const [rx, ry, n] = toolRect(tool, hand.tx, hand.ty);
    ctx.lineWidth = lw;
    ctx.strokeStyle = room ? colorOf(room.selfId) : "#fff";
    ctx.fillStyle = "#ffffff22";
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
miniSmall.width = WORLD_W; miniSmall.height = WORLD_H;
const miniSmallCtx = miniSmall.getContext("2d");
const miniData = miniSmallCtx.createImageData(WORLD_W, WORLD_H);

function drawMini() {
  const st = sim.refresh(), map = sim.map, heap = sim.mod.HEAPU8, heap16 = sim.mod.HEAP16;
  const mode = $("overlay").value, px = miniData.data;
  const bytes = { pop: S.P_POP_DENSITY, traffic: S.P_TRAFFIC, pollution: S.P_POLLUTION, crime: S.P_CRIME, value: S.P_LAND_VALUE }[mode];
  const shorts = { growth: S.P_GROWTH, fire: S.P_FIRE_EFFECT, police: S.P_POLICE_EFFECT }[mode];
  for (let y = 0; y < WORLD_H; y++) {
    for (let x = 0; x < WORLD_W; x++) {
      const v = map[x * WORLD_H + y], c = tileColor[v & LOMASK], o = (y * WORLD_W + x) * 4;
      let r = c & 255, g = (c >> 8) & 255, b = (c >> 16) & 255;
      if (mode !== "none") {
        const grey = (r * 3 + g * 5 + b * 2) / 20 + 20; // dim the city under an overlay
        r = g = b = grey;
        let a = 0, cr = 255, cg = 60, cb = 40;
        if (mode === "power") {
          if (v & ZONEBIT) { a = 1; if (v & PWRBIT) { cr = 80; cg = 220; cb = 90; } }
          else if (v & 0x4000 && (v & LOMASK) !== 0) { a = 0.5; cr = 230; cg = 210; cb = 60; }
        } else if (bytes !== undefined) {
          const val = heap[st[bytes] + (x >> 1) * 50 + (y >> 1)];
          a = Math.min(1, val / 160);
          if (mode === "value") { cr = 80; cg = 200; cb = 255; }
        } else if (shorts !== undefined) {
          const val = heap16[(st[shorts] >> 1) + (x >> 3) * 13 + (y >> 3)];
          if (mode === "growth") { a = Math.min(1, Math.abs(val) / 100); if (val > 0) { cr = 80; cg = 220; cb = 90; } }
          else { a = Math.min(1, val / 600); cr = 90; cg = 150; cb = 255; }
        }
        a *= 0.85;
        r += (cr - r) * a; g += (cg - g) * a; b += (cb - b) * a;
      }
      px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = 255;
    }
  }
  miniSmallCtx.putImageData(miniData, 0, 0);
  mctx.imageSmoothingEnabled = false;
  mctx.drawImage(miniSmall, 0, 0, mini.width, mini.height);
  const k = mini.width / MAP_PW;
  mctx.strokeStyle = "#fff"; mctx.lineWidth = 1;
  mctx.strokeRect(Math.round((cam.x - vw / 2 / cam.zoom) * k) + 0.5, Math.round((cam.y - vh / 2 / cam.zoom) * k) + 0.5,
    Math.round(vw / cam.zoom * k), Math.round(vh / cam.zoom * k));
  for (const [id, p] of peers) {
    if (!p.on) continue;
    mctx.fillStyle = colorOf(id);
    mctx.fillRect(p.x * 2 - 2, p.y * 2 - 2, 5, 5);
  }
}
function miniGo(e) {
  const r = mini.getBoundingClientRect();
  cam.x = (e.clientX - r.left) / r.width * MAP_PW; cam.y = (e.clientY - r.top) / r.height * MAP_PH;
  clampCam();
}
mini.addEventListener("pointerdown", (e) => { mini.setPointerCapture(e.pointerId); miniGo(e); });
mini.addEventListener("pointermove", (e) => { if (e.buttons || e.pointerType === "touch") miniGo(e); });

// ---------------------------------------------------------------- tools and the hand

let tool = PAN;
const hand = { over: false, tx: 0, ty: 0, sentAt: 0, sx: -1, sy: -1, stool: -2, son: false };
const toolsEl = $("tools");
for (const [id, icon, label] of TOOLS) {
  const b = document.createElement("button");
  b.dataset.tool = id;
  const cost = id >= 0 && TOOL_COST[id] ? ` ($${TOOL_COST[id]})` : "";
  b.title = label + cost;
  if (icon) { const im = document.createElement("img"); im.src = `img/tool_${icon}.png`; im.alt = label; b.append(im); }
  else { b.textContent = "✋"; b.className = "hand"; }
  b.addEventListener("click", () => setTool(id));
  toolsEl.append(b);
}
function setTool(id) {
  tool = id;
  for (const b of toolsEl.children) b.classList.toggle("on", +b.dataset.tool === id);
  view.classList.toggle("pan", id === PAN);
  const t = TOOLS.find((x) => x[0] === id);
  $("toolInfo").textContent = t[2] + (id >= 0 && TOOL_COST[id] ? " · $" + TOOL_COST[id] : "");
  $("zone").hidden = true;
}
setTool(PAN);

const pointers = new Map(); // pointerId -> { x, y }
let drag = null;            // { kind: "pan"|"tool", ... }
let pinch = null;

const local = (e) => { const r = view.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
const tileAt = (sx, sy) => [Math.floor(toMapX(sx) / TILE), Math.floor(toMapY(sy) / TILE)];
const onMap = (tx, ty) => tx >= 0 && ty >= 0 && tx < WORLD_W && ty < WORLD_H;

function useTool(tx, ty, first, from) {
  if (!onMap(tx, ty) || !session.had) return;
  if (tool === TOOL.QUERY) { if (first) { playSound("query"); queryAt = { tx, ty }; sim.query(tx, ty); } return; }
  if (first) playSound(TOOL_SOUNDS[tool] || "build");
  if (first) session.submit(["t", tool, tx, ty, tx, ty, 1]);
  else session.submit(["t", tool, from[0], from[1], tx, ty, 0]);
}
let queryAt = null;

view.addEventListener("pointerdown", (e) => {
  view.focus();
  const [sx, sy] = local(e);
  pointers.set(e.pointerId, { x: sx, y: sy });
  try { view.setPointerCapture(e.pointerId); } catch { /* gone */ }
  $("zone").hidden = true;
  if (pointers.size === 2) { // two fingers: move and zoom, whatever the tool
    const [a, b] = [...pointers.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom: cam.zoom, mx: toMapX((a.x + b.x) / 2), my: toMapY((a.y + b.y) / 2) };
    drag = null;
    return;
  }
  if (pointers.size > 2) return;
  const panning = tool === PAN || e.button === 1 || e.button === 2;
  if (panning) {
    drag = { kind: "pan", mx: toMapX(sx), my: toMapY(sy) };
    view.classList.add("panning");
  } else if (e.button === 0) {
    const [tx, ty] = tileAt(sx, sy);
    hand.over = true; hand.tx = tx; hand.ty = ty;
    drag = { kind: "tool", last: [tx, ty], line: TOOL_SIZE[tool] === 1 && tool !== TOOL.QUERY };
    useTool(tx, ty, true);
  }
});
view.addEventListener("pointermove", (e) => {
  const [sx, sy] = local(e);
  const p = pointers.get(e.pointerId);
  if (p) { p.x = sx; p.y = sy; }
  if (pinch && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    cam.zoom = Math.min(4, Math.max(0.25, pinch.zoom * d / Math.max(1, pinch.d)));
    cam.x = pinch.mx - (cx - vw / 2) / cam.zoom; cam.y = pinch.my - (cy - vh / 2) / cam.zoom;
    clampCam();
    return;
  }
  const [tx, ty] = tileAt(sx, sy);
  hand.over = e.pointerType !== "touch" || !!drag;
  hand.tx = tx; hand.ty = ty;
  if (!drag) return;
  if (drag.kind === "pan") {
    cam.x = drag.mx - (sx - vw / 2) / cam.zoom; cam.y = drag.my - (sy - vh / 2) / cam.zoom;
    clampCam();
  } else if (drag.line && (tx !== drag.last[0] || ty !== drag.last[1]) && onMap(tx, ty)) {
    useTool(tx, ty, false, drag.last);
    drag.last = [tx, ty];
  }
});
function pointerEnd(e) {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch = null;
  if (pointers.size === 0) { drag = null; view.classList.remove("panning"); if (e.pointerType === "touch") hand.over = false; }
}
view.addEventListener("pointerup", pointerEnd);
view.addEventListener("pointercancel", pointerEnd);
view.addEventListener("pointerleave", () => { if (!drag) hand.over = false; });
view.addEventListener("contextmenu", (e) => e.preventDefault());
view.addEventListener("wheel", (e) => {
  e.preventDefault();
  const [sx, sy] = local(e);
  if (e.ctrlKey) zoomAt(sx, sy, cam.zoom * Math.exp(-e.deltaY / 100)); // trackpad pinch
  else zoomStep(e.deltaY < 0 ? 1 : -1, sx, sy);
}, { passive: false });

const keys = new Set();
addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || document.querySelector("dialog[open]")) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "a", "d", "w", "s"].includes(k)) { keys.add(k); e.preventDefault(); }
  else if (k === "+" || k === "=") zoomStep(1);
  else if (k === "-") zoomStep(-1);
  else if (k === "Escape") setTool(PAN);
  else if (k >= "0" && k <= "4") session.submit(["speed", +k]);
});
addEventListener("keyup", (e) => { keys.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key); });
addEventListener("blur", () => keys.clear());
function keyPan(dt) {
  if (!keys.size) return;
  const v = 900 * dt / 1000 / cam.zoom;
  if (keys.has("ArrowLeft") || keys.has("a")) cam.x -= v;
  if (keys.has("ArrowRight") || keys.has("d")) cam.x += v;
  if (keys.has("ArrowUp") || keys.has("w")) cam.y -= v;
  if (keys.has("ArrowDown") || keys.has("s")) cam.y += v;
  clampCam();
}

// ---------------------------------------------------------------- what the city says

function addNews(text, x, y) {
  const at = x >= 0 && y >= 0 && x < WORLD_W && y < WORLD_H ? [x, y] : null;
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
  if (!soundOn || !/^[A-Za-z-]+$/.test(name)) return;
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

function onSimEvent(kind, a, b, c, d, text, actor) {
  const mine = actor === session.selfId;
  switch (kind) {
    case EV.MESSAGE: {
      if (actor && !mine) break; // "not enough funds" is for the one who tried
      const msg = MESSAGES[a - 1];
      if (msg && msg !== "x") addNews(msg, b, c);
      break;
    }
    case EV.SOUND: {
      const [channel, name] = text.split("/");
      if (channel === "interface" ? mine : true) playSound(name);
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
      const sx = (queryAt.tx * TILE + TILE - cam.x) * cam.zoom + vw / 2, sy = (queryAt.ty * TILE + TILE - cam.y) * cam.zoom + vh / 2;
      z.style.left = Math.min(vw - 190, Math.max(4, sx + 8)) + "px";
      z.style.top = Math.min(vh - 140, Math.max(4, sy + 8)) + "px";
      z.hidden = false;
      queryAt = null;
      break;
    }
    case EV.BUDGET:
      if (!sim.refresh()[S.AUTO_BUDGET]) addNews("A new year: the budget is in your hands (Budget).", -1, -1);
      break;
    case EV.EARTHQUAKE: shakeUntil = performance.now() + 3000; break;
    case EV.WIN: banner("The scenario is won. The city is yours to keep building."); break;
    case EV.LOSE: banner("The scenario is lost. You can keep playing, or start another city."); break;
    case EV.LOADED: drawn.fill(0xffff); break;
    default: break;
  }
}

// ---------------------------------------------------------------- top bar

let lastName = "";
function drawBar() {
  const st = sim.refresh();
  if (sim.cityName !== lastName) { lastName = sim.cityName; $("cityName").textContent = lastName; document.title = lastName + " · Micropolis Together"; }
  const t = st[S.CITY_TIME];
  $("date").textContent = MONTHS[Math.floor(t / 4) % 12] + " " + (Math.floor(t / 48) + st[S.START_YEAR]);
  $("funds").textContent = money(st[S.FUNDS]);
  $("pop").textContent = st[S.POP].toLocaleString("en-US");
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
for (const d of document.querySelectorAll("dialog")) d.addEventListener("toggle", () => { $("zone").hidden = true; });
for (const b of document.querySelectorAll("#side button")) b.addEventListener("click", () => { $("zone").hidden = true; });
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
}
$("budgetBtn").addEventListener("click", () => { $("budgetDlg").showModal(); drawBudget(); });
$("tax").addEventListener("change", () => session.submit(["tax", +$("tax").value]));
for (const id of ["road", "police", "fire"]) {
  $(id).addEventListener("change", () => { session.submit(["fund", +$("road").value, +$("police").value, +$("fire").value]); $(id).blur(); });
}
$("tax").addEventListener("change", () => $("tax").blur());
$("autoBudget").addEventListener("change", () => session.submit(["opt", 0, $("autoBudget").checked ? 1 : 0]));

function drawEval() {
  if (!$("evalDlg").open) return;
  const st = sim.st, rows = [];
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
async function loadShipped(file, scenario, name) {
  if (!sure(name)) return;
  try {
    const bytes = new Uint8Array(await (await fetch("cities/" + file + ".cty")).arrayBuffer());
    session.submit(["load", bytesToBase64(bytes), randomSeed(), scenario, name]);
    $("cityDlg").close();
    if (scenario) banner("Scenario: " + name, 6000);
  } catch (e) { alert("Could not fetch that city: " + e); }
}
for (const f of CITIES) {
  const b = document.createElement("button");
  b.textContent = pretty(f);
  b.addEventListener("click", () => loadShipped(f, 0, pretty(f)));
  $("cityList").append(b);
}
SCENARIOS.forEach(([f, title], i) => {
  const b = document.createElement("button");
  b.textContent = title; b.title = title;
  b.addEventListener("click", () => loadShipped("scenario_" + f, i + 1, title.split(":")[0]));
  $("scenarioList").append(b);
});
$("cityBtn").addEventListener("click", () => {
  $("cityShared").hidden = !shared();
  $("restoreBtn").hidden = !store.get("mt-before-room");
  $("cityDlg").showModal();
});
$("newBtn").addEventListener("click", () => {
  if (!sure("A new city")) return;
  session.submit(["gen", randomSeed(), +$("level").value, "Micropolis"]);
  $("cityDlg").close();
});
$("saveBtn").addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([sim.saveCity()], { type: "application/octet-stream" }));
  a.download = (sim.cityName.replace(/[^A-Za-z0-9 _-]/g, "").trim() || "city") + ".cty";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
$("loadBtn").addEventListener("click", () => $("fileInput").click());
$("fileInput").addEventListener("change", async () => {
  const f = $("fileInput").files[0];
  $("fileInput").value = "";
  if (!f) return;
  if (f.size !== CITY_FILE_BYTES && f.size !== CITY_FILE_BYTES_MOP) { alert("That is not a Micropolis city file (.cty of 27,120 bytes)."); return; }
  const name = cleanText(f.name.replace(/\.cty$/i, ""), 40) || "City";
  if (!sure(name)) return;
  session.submit(["load", bytesToBase64(new Uint8Array(await f.arrayBuffer())), randomSeed(), 0, name]);
  $("cityDlg").close();
});
$("restoreBtn").addEventListener("click", () => {
  let saved = null;
  try { saved = JSON.parse(store.get("mt-before-room")); } catch { saved = null; }
  if (!saved || !sure(saved.name || "Your city")) return;
  session.submit(["load", saved.city, randomSeed(), 0, saved.name]);
  $("cityDlg").close();
});

$("disasterBtn").addEventListener("click", () => $("disasterDlg").showModal());
for (const b of $("disasterDlg").querySelectorAll("[data-disaster]")) {
  b.addEventListener("click", () => {
    if (shared() && !confirm(b.textContent + ": in everyone's city. Go on?")) return;
    session.submit(["disaster", +b.dataset.disaster]);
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

function saveNow(key = "mt-city") {
  if (!session.had || session.bad) return;
  store.set(key, JSON.stringify({ name: sim.cityName, city: bytesToBase64(sim.saveCity()), at: Date.now() }));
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
    if (!document.body.classList.contains("side") && matchMedia("(max-width: 820px)").matches) banner(text, 4000);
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
  let saved = null;
  try { saved = JSON.parse(store.get("mt-city") || "null"); } catch { saved = null; }
  let ok = false;
  if (saved && typeof saved.city === "string") {
    const seed = randomSeed();
    session.submit(["load", saved.city, seed, 0, saved.name]);
    ok = sim.refresh()[S.CITY_ID] === seed;
  }
  if (!ok) session.submit(["gen", randomSeed(), 0, "Micropolis"]);
  session.submit(["speed", 2]);
}

// ---------------------------------------------------------------- the clocks

// The city's clock: a worker's timer keeps going when the tab is in the background,
// so a host who looks away does not stop everyone's city.
try {
  const w = new Worker(URL.createObjectURL(new Blob(["setInterval(()=>postMessage(0),16)"], { type: "text/javascript" })));
  w.onmessage = () => session.update();
} catch {
  setInterval(() => session.update(), 16);
}

let lastFrame = performance.now(), lastSlow = 0, lastSave = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  keyPan(Math.min(100, now - lastFrame));
  lastFrame = now;
  render(now);
  sendHand(now);
  if (now - lastSlow > 250) {
    lastSlow = now;
    drawBar(); drawMini(); drawBudget(); drawEval(); drawGraph();
    if (roomDirty) drawRoom();
  }
  if (now - lastSave > 20000) { lastSave = now; saveNow(); }
}
requestAnimationFrame(frame);
addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveNow(); });
addEventListener("pagehide", () => saveNow());
addEventListener("resize", () => { resize(); clampCam(); });
setInterval(() => { roomDirty = true; }, 1000);

// For the tests and the curious.
window.mt = { sim, session, S, TOOL, cam, goTo, setTool, join, leave, get room() { return room; }, peers, news, chatLog };

if ($("code").value) join();
