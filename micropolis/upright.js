// upright.js: buildings that stand up in the angled view.
//
// Micropolis Together, a modified version of Micropolis. GPL-3.0-or-later
// with the additional terms of MicropolisGPLLicenseNotice.md.
//
// The game's pictures of buildings are small oblique drawings: a roof, and
// below and left of it the walls that hold it up, drawn at 45 degrees. So
// the shape of every building can be read back out of its picture: a roof is
// a patch of one of the roof colours, and its height is the length of wall
// drawn from its lower left edges down to the ground. This file does that
// reading (heights) and draws the result seen from the page's angle (sprite):
// each roof pixel becomes a column standing where its wall meets the ground,
// as tall as the wall, with the wall's own pixels up its side and the roof's
// pixel on top. A round tower comes out round.
//
// Pictures only: nothing here touches the city.

const rgb = (r, g, b) => (r << 16) | (g << 8) | b;
const DIRT = rgb(0xcc, 0x7f, 0x66), GRASS = rgb(0x00, 0xe6, 0x00), SHADOW = rgb(0x99, 0x7f, 0x4c);
const isGround = (c) => c === DIRT || c === GRASS || c === SHADOW;
const ROOF = new Set([rgb(0x7f, 0x7f, 0x7f), rgb(0x3f, 0x3f, 0x3f), rgb(0xbf, 0xbf, 0xbf), rgb(0xff, 0xff, 0xff)]);
const MAX_Z = 30;        // no building's wall is drawn longer than this, in picture pixels
const SAME_ROOF = 4;     // patches of roof that touch and differ by no more than this in height are one roof
const FLOOR = 4;         // enhanced walls: sprite rows to a floor (a window as tall as one picture pixel, and as much wall)
const BAND = 3;          // a run of this many wall pixels of another colour is a band, not windows
const strip = new Int32Array(MAX_Z + 2);
const tally = new Map();
const lighter = (c) => (Math.min(255, ((c >> 16) & 255) + 44) << 16) | (Math.min(255, ((c >> 8) & 255) + 44) << 8) | Math.min(255, (c & 255) + 44);
export const RISE = 3;   // screen pixels of height (at zoom 1) for each pixel of wall in the picture

/**
 * The heights of the roofs in a square picture.
 * @param {Int32Array} C the picture's colours, side * side, row by row, as 0xRRGGBB
 * @returns {Uint8Array} for each pixel 0, or the height of the roof it is part of
 */
export function heights(C, side, maxZ = MAX_Z, opt = {}) {
  const H = new Uint8Array(side * side), seen = new Uint8Array(side * side);
  const minArea = side <= 16 ? 8 : 20;
  const found = [];
  const stack = new Int32Array(side * side);
  for (let start = 0; start < side * side; start++) {
    if (seen[start] || !ROOF.has(C[start])) continue;
    // one patch of one roof colour
    const colour = C[start], mask = new Uint8Array(side * side);
    let n = 0, top = 0, x0 = side, x1 = 0, y0 = side, y1 = 0;
    stack[top++] = start; seen[start] = 1;
    while (top) {
      const i = stack[--top], x = i % side, y = (i / side) | 0;
      mask[i] = 1; n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && !seen[i - 1] && C[i - 1] === colour) { seen[i - 1] = 1; stack[top++] = i - 1; }
      if (x < side - 1 && !seen[i + 1] && C[i + 1] === colour) { seen[i + 1] = 1; stack[top++] = i + 1; }
      if (y > 0 && !seen[i - side] && C[i - side] === colour) { seen[i - side] = 1; stack[top++] = i - side; }
      if (y < side - 1 && !seen[i + side] && C[i + side] === colour) { seen[i + side] = 1; stack[top++] = i + side; }
    }
    if (n < minArea) continue;
    // what the patch encloses (a letter, a vent, a helipad's ring) is roof too
    const out = new Uint8Array(side * side);
    top = 0;
    const open = (i) => { if (!mask[i] && !out[i]) { out[i] = 1; stack[top++] = i; } };
    for (let x = x0; x <= x1; x++) { open(y0 * side + x); open(y1 * side + x); }
    for (let y = y0; y <= y1; y++) { open(y * side + x0); open(y * side + x1); }
    while (top) {
      const i = stack[--top], x = i % side, y = (i / side) | 0;
      if (x > x0) open(i - 1); if (x < x1) open(i + 1); if (y > y0) open(i - side); if (y < y1) open(i + side);
    }
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const i = y * side + x; if (!mask[i] && !out[i]) mask[i] = 1; }
    // A roof's edge is often drawn as a dotted line, every other pixel in another colour. Left as
    // gaps those make teeth along the edge: a pixel with roof on both sides of it is roof.
    for (let pass = 0; pass < 2; pass++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * side + x;
      if (mask[i]) continue;
      if ((x > x0 && x < x1 && mask[i - 1] && mask[i + 1]) || (y > y0 && y < y1 && mask[i - side] && mask[i + side])) mask[i] = 1;
    }
    // its height: how far the wall runs down and left from its lower left edges before the ground
    const runs = []; let edges = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * side + x;
      if (!mask[i]) continue;
      const leftEdge = x === 0 || !mask[i - 1], bottomEdge = y === side - 1 || !mask[i + side];
      if (!leftEdge && !bottomEdge) continue;
      let t = 1, landed = false;
      for (; t <= MAX_Z; t++) {
        const qx = x - t, qy = y + t;
        if (qx < 0 || qy >= side) { landed = true; break; } // the edge of the lot is the ground
        const q = qy * side + qx;
        if (isGround(C[q]) || qx === 0 || qy === side - 1) { landed = true; break; } // the lot's outline is ground too
        if (mask[q]) break;
      }
      edges++;
      if (landed) runs.push(t - 1); // a run that never reaches the ground says nothing
    }
    if (runs.length < edges * 0.3) continue; // paving among other things, not a roof over walls
    // A wall's runs all have its height; the ones that pass over something else drawn beside it
    // are longer, and the ones hidden behind something nearer are shorter. So: the commonest
    // length (give or take a pixel), or, where no length is common, a cautious low one.
    runs.sort((a, b) => a - b);
    const count = new Int32Array(MAX_Z + 2);
    for (const r of runs) count[r]++;
    let z = 0, best = 0;
    for (let k = 2; k <= MAX_Z; k++) { const c = count[k - 1] + count[k] + count[k + 1]; if (c > best) { best = c; z = k; } }
    if (best < runs.length * 0.3) z = runs[runs.length >> 2];
    z = Math.min(z, maxZ, Math.round(4 * Math.sqrt(n)) + 2); // no needles: a small roof is not on a tall tower
    if (z >= 2) found.push({ mask, z, x0, x1, y0, y1, n, colour });
  }
  // One roof is often drawn in several patches (a lighter half, a darker stair head), each measured
  // a little differently. Patches that touch and are within a few pixels of each other in height
  // are one roof: they all take the height of the largest of them, or the roof comes out in steps.
  const lab = new Int16Array(side * side), group = found.map((_, k) => k);
  const top = (k) => { while (group[k] !== k) k = group[k] = group[group[k]]; return k; };
  found.forEach((f, k) => { for (let y = f.y0; y <= f.y1; y++) for (let x = f.x0; x <= f.x1; x++) { const i = y * side + x; if (f.mask[i] && !lab[i]) lab[i] = k + 1; } });
  const join = (a, b) => { if (a && b && a !== b && Math.abs(found[a - 1].z - found[b - 1].z) <= SAME_ROOF) group[top(a - 1)] = top(b - 1); };
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const i = y * side + x;
    if (x < side - 1) join(lab[i], lab[i + 1]);
    if (y < side - 1) join(lab[i], lab[i + side]);
  }
  const biggest = new Map();
  found.forEach((f, k) => { const g = top(k), b = biggest.get(g); if (!b || f.n > b.n) biggest.set(g, f); });
  const zs = found.map((f, k) => biggest.get(top(k)).z);
  found.forEach((f, k) => { f.z = zs[k]; });
  found.sort((a, b) => a.z - b.z); // where patches overlap, the taller one has it
  // What the buildings are (the user went through them one by one, 2026-12-11): plain rectangular
  // blocks, or round towers. So a roof that mostly fills its rectangle is that rectangle, the missing
  // bits in the roof's colour; a roof that is a disc stays a disc; thin L, U and ring shapes stay as
  // drawn. Then what was said of particular buildings (opt).
  const paint = new Int32Array(side * side).fill(-1), rise = new Int8Array(side * side);
  for (const f of found) {
    const w = f.x1 - f.x0 + 1, d = f.y1 - f.y0 + 1;
    let n = 0;
    for (let y = f.y0; y <= f.y1; y++) for (let x = f.x0; x <= f.x1; x++) if (f.mask[y * side + x]) n++;
    const fill = n / (w * d), corners = f.mask[f.y0 * side + f.x0] + f.mask[f.y0 * side + f.x1] + f.mask[f.y1 * side + f.x0] + f.mask[f.y1 * side + f.x1];
    f.round = Math.abs(w - d) <= 3 && w >= 8 && fill > 0.66 && fill < 0.88 && corners === 0;
    f.area = w * d;
    if (!f.round && fill >= 0.55) for (let y = f.y0; y <= f.y1; y++) for (let x = f.x0; x <= f.x1; x++) { const i = y * side + x; if (!f.mask[i]) f.mask[i] = 2; }
  }
  let list = found.filter((f) => f.z >= (opt.minZ || 0));
  const tallest = list.reduce((m, f) => Math.max(m, f.z), 0);
  for (const f of list) {
    f.tall = f.z >= tallest * 0.6;
    if (opt.equalTall && f.tall) f.z = f.z === tallest && opt.equalTall > 1 ? tallest : Math.round(tallest * (opt.equalTall > 1 ? 0.9 : 1));
    if (opt.others && !f.tall) f.z = Math.min(f.z, opt.others);
    if (opt.maxZ) f.z = Math.min(f.z, opt.maxZ);
  }
  list.sort((a, b) => a.z - b.z);
  for (const f of list) for (let y = f.y0; y <= f.y1; y++) for (let x = f.x0; x <= f.x1; x++) {
    const i = y * side + x;
    if (!f.mask[i]) continue;
    H[i] = f.z; paint[i] = f.mask[i] === 2 ? f.colour : -1;
    // roofs that are not flat: how far this pixel's column stands above (or stops below) the walls
    const edge = Math.min(x - f.x0, f.x1 - x, y - f.y0, f.y1 - y);
    let r = 0;
    if (opt.pyramids && !f.tall) r = Math.min(edge, 4);                       // a pyramid on each low block
    if (opt.cone && f.round) r = Math.max(0, Math.round((f.x1 - f.x0) / 2 - Math.hypot(x - (f.x0 + f.x1) / 2, y - (f.y0 + f.y1) / 2)));
    if (opt.gable && f.area === Math.max(...list.map((g) => g.area))) r = Math.min(x - f.x0, f.x1 - x, 4); // a ridge down the middle
    if (opt.taper && f.z === tallest) { // each few floors set in from the south and the west
      const inset = Math.min(x - f.x0, f.y1 - y), steps = 5, per = Math.max(1, Math.floor(Math.min(f.x1 - f.x0, f.y1 - f.y0) / (2 * steps)));
      r = -Math.round(f.z * 0.6 * Math.max(0, steps - Math.floor(inset / per)) / steps);
    }
    rise[i] = r;
  }
  H.paint = paint; H.rise = rise;
  return H;
}

/**
 * The heights of a building somebody modelled by hand (the "Building modeller" page): boxes and
 * cylinders standing on the ground of the picture, each from a base up a height, under a flat,
 * pyramid (cone), ridged or domed roof. All in picture pixels.
 * @param {Array|{shapes: Array}} model one building's shapes (or the building as the modeller copies it out)
 * @returns {Uint8Array} as heights() gives, and with it by ground position G (wall heights),
 *   lift (the roof above the wall) and from (the roof's pixel in the picture)
 * @param {{frame?: number, blink?: boolean, C?: Int32Array}} opt frame 0 to 7: where the shapes that move (bob: a height
 *   that shortens by up to that much; bobShift: frames out of step) are in their stroke, none: fully out. blink: whether
 *   the lights (blink) are on. C: the picture's colours, for the colour of pitched roofs. A shape's color paints all of it.
 *   A shape's roofColor is the colour of its pitched roof alone (else the picture's colour there).
 *   roundWindows: this building's cylinders are towers people live or work in, with windows to light at night.
 */
const STROKE = [1, 0.67, 0.33, 0, 0, 0.33, 0.67, 1]; // how far out a moving shape is, through the eight frames of its tile's animation
/**
 * The colour of a pitched roof: the commonest colour of the picture where the model says the roof is.
 * (A pitched roof is one colour all over: read pixel by pixel, the walls drawn beside it creep up it.)
 */
function roofColour(s, C, side) {
  const z = Math.round((+s.base || 0) + (+s.height || 0)), m = new Map();
  const x0 = Math.floor(s.type === "cyl" ? s.cx - s.r : s.x0) + z, x1 = Math.ceil(s.type === "cyl" ? s.cx + s.r : s.x1) + z;
  const y0 = Math.floor(s.type === "cyl" ? s.cy - s.r : s.y0) - z, y1 = Math.ceil(s.type === "cyl" ? s.cy + s.r : s.y1) - z;
  let best = -1, n = 0;
  for (let y = Math.max(0, y0); y < Math.min(side, y1); y++) for (let x = Math.max(0, x0); x < Math.min(side, x1); x++) {
    const c = C[y * side + x];
    if (isGround(c)) continue;
    const k = (m.get(c) || 0) + 1;
    m.set(c, k);
    if (k > n) { n = k; best = c; }
  }
  return best;
}
export function modelHeights(model, side, maxZ = 60, opt = {}) {
  const frame = opt.frame === undefined ? -1 : opt.frame, C = opt.C;
  const tint = new Int32Array(side * side).fill(-1), paintAll = new Uint8Array(side * side), dark = new Uint8Array(side * side);
  const H = new Uint8Array(side * side), G = new Uint8Array(side * side), lift = new Int8Array(side * side), from = new Int32Array(side * side).fill(-1);
  const base = new Uint8Array(side * side), low = new Uint8Array(side * side);
  const shapes = (Array.isArray(model) ? model : model.shapes || []).slice(0, 64);
  const hex = (c) => parseInt(String(c).replace("#", ""), 16) & 0xffffff;
  const colours = shapes.map((s) => s.color ? hex(s.color) : s.roof && s.roof !== "flat" ? (s.roofColor ? hex(s.roofColor) : C ? roofColour(s, C, side) : -1) : -1);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const u = x + 0.5, v = y + 0.5;
    let wall = 0, up = 0, start = 0, under = 0, won = -1;
    for (let k = 0; k < shapes.length; k++) {
      const s = shapes[k];
      if (s.blink && !opt.blink) continue; // a light that is off just now
      let e; // 0 at the shape's edge .. 1 at its middle (ridge), or -1 outside it
      if (s.type === "cyl") {
        const q = Math.hypot(u - s.cx, v - s.cy) / Math.max(0.5, s.r);
        if (q > 1) continue;
        e = s.roof === "dome" ? Math.sqrt(1 - q * q) : 1 - q;
      } else {
        if (u < s.x0 || u > s.x1 || v < s.y0 || v > s.y1) continue;
        const w = Math.max(1, s.x1 - s.x0), d = Math.max(1, s.y1 - s.y0), ex = Math.min(u - s.x0, s.x1 - u), ey = Math.min(v - s.y0, s.y1 - v);
        if (s.roof === "gable-ew") e = ey / (d / 2);
        else if (s.roof === "gable-ns") e = ex / (w / 2);
        else { e = Math.min(1, Math.min(ex, ey) / (Math.min(w, d) / 2)); if (s.roof === "dome") e = Math.sqrt(1 - (1 - e) * (1 - e)); }
      }
      const top = Math.max(0, (+s.base || 0) + (+s.height || 0) + (s.bob ? Math.round(s.bob * (frame < 0 ? 1 : STROKE[(frame + (s.bobShift || 0)) & 7])) - s.bob : 0)), r = s.roof && s.roof !== "flat" ? Math.max(0, +s.roofRise || 0) * Math.min(1, e) : 0;
      if (top + r > wall + up) { under = Math.max(under, wall + up); wall = top; up = r; start = Math.max(0, +s.base || 0); won = k; }
      else under = Math.max(under, top + r);
    }
    // a shape that starts above whatever is under it stands in the air there (a deck on posts)
    if (start > under + 0.5) { base[y * side + x] = Math.min(maxZ, Math.round(start)); low[y * side + x] = Math.min(maxZ, Math.round(under)); }
    wall = Math.min(maxZ, Math.round(wall)); up = Math.min(maxZ, Math.round(up));
    if (!wall && !up) continue;
    if (!wall) { wall = 1; up = Math.max(0, up - 1); }
    const g = y * side + x, px = Math.min(side - 1, x + wall), py = Math.max(0, y - wall);
    G[g] = wall; lift[g] = up; from[g] = py * side + px;
    const ws = shapes[won];
    if (ws.type === "cyl" && !opt.roundWindows) dark[g] = 1; // tanks, chimneys, cooling towers: nobody's windows
    if (ws.color) { tint[g] = colours[won]; paintAll[g] = 1; } else if (ws.roof && ws.roof !== "flat") tint[g] = colours[won];
    if (wall > H[from[g]]) H[from[g]] = wall;
  }
  H.G = G; H.lift = lift; H.from = from; H.base = base; H.low = low; H.tint = tint; H.paintAll = paintAll; H.dark = dark;
  return H;
}

/**
 * Draw a building standing up.
 * @param {Uint8ClampedArray} art RGBA of the footprint as it is drawn flat, side * side
 * @param {Uint8Array} H from heights() for this kind of building
 * @param {number} K sprite pixels per picture pixel of ground width / 2
 * @param {boolean} enhanced The picture draws a wall a third as tall as it stands here. Exact: each of
 *   the wall's pixels is stretched to three. Enhanced: across the wall everything stays as drawn (which
 *   columns are plain, which have windows, the light and dark sides of a round tower); up the wall the
 *   storeys are drawn afresh at their real size, in the wall's own two colours.
 * @returns {{data: Uint8ClampedArray, normal: Uint8Array, glow: Uint8Array, width: number, height: number, top: number}} RGBA
 *   (and for lighting, each pixel's normal, 3 bytes, and its window number); the
 *   footprint's west corner (its pixel 0, 0) is at (0, top + side * K / 2)
 */
export function sprite(art, H, side, K, enhanced = true) {
  let zmax = 0;
  for (let i = 0; i < H.length; i++) if (H[i] > zmax) zmax = H[i];
  const top = (zmax * RISE + 8) * K, W = 2 * side * K, Hpx = top + side * K + K;
  const data = new Uint8ClampedArray(W * Hpx * 4);
  // with the colours, for lighting: which way each pixel's surface faces (x east, y south, z up; a byte each, 128 = 0)
  // and which pixels are windows (0 none, else 1 to 255: a number of its own for each window, to light some of them at night)
  const normal = new Uint8Array(W * Hpx * 3), glow = new Uint8Array(W * Hpx);
  let NX = 128, NY = 128, NZ = 255, GL = 0;
  const C = new Int32Array(side * side), paint = H.paint, rise = H.rise;
  for (let i = 0; i < side * side; i++) C[i] = paint && paint[i] >= 0 ? paint[i] : rgb(art[i * 4], art[i * 4 + 1], art[i * 4 + 2]);
  // the ground: the flat picture with the building taken off it
  const covered = new Uint8Array(side * side);
  let dirt = 0, grass = 0;
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const i = y * side + x, z = H[i];
    if (C[i] === DIRT) dirt++; else if (C[i] === GRASS) grass++;
    if (H.G) { // a modelled building: by where it stands
      for (let t = 0; t <= H.G[i]; t++) { const qx = x + t, qy = y - t; if (H.G[i] === 0 || qx >= side || qy < 0) break; covered[qy * side + qx] = 1; }
      continue;
    }
    if (!z) continue;
    covered[i] = 1;
    for (let t = 1; t <= z; t++) { const qx = x - t, qy = y + t; if (qx < 0 || qy >= side) break; covered[qy * side + qx] = 1; }
  }
  const bare = grass > dirt ? GRASS : DIRT;
  // a pixel of the picture that can be wall: not ground, not roof, not the line drawn round the lot
  const wallAt = (qx, qy) => qx > 0 && qx < side - 1 && qy > 0 && qy < side - 1 && H[qy * side + qx] === 0 && !isGround(C[qy * side + qx]);
  const put = (X, Y, w, h, c, shadeLeft, shadeRight) => {
    for (let yy = Math.max(0, Y); yy < Math.min(Hpx, Y + h); yy++) for (let xx = Math.max(0, X); xx < Math.min(W, X + w); xx++) {
      const o = (yy * W + xx) * 4, s = xx - X < w / 2 ? shadeLeft : shadeRight;
      data[o] = ((c >> 16) & 255) * s; data[o + 1] = ((c >> 8) & 255) * s; data[o + 2] = (c & 255) * s; data[o + 3] = 255;
      const q = yy * W + xx; normal[q * 3] = NX; normal[q * 3 + 1] = NY; normal[q * 3 + 2] = NZ; glow[q] = GL;
    }
  };
  // seen from the south-west, as the pictures are drawn: x runs up and right, y down and right
  const sx = (x, y) => (x + y) * K, sy = (x, y) => Math.floor((y - x + side - 1) * K / 2) + top;
  for (let d = 0; d <= 2 * (side - 1); d++) for (let x = Math.max(0, d - side + 1); x <= Math.min(side - 1, d); x++) {
    const y = d - x, i = y * side + x;
    put(sx(x, y), sy(x, y), 2 * K, K + 1, covered[i] ? bare : C[i], 1, 1);
  }
  // the columns, far to near: each roof pixel stands where its wall reaches the ground
  const G = new Uint8Array(side * side), from = new Int32Array(side * side).fill(-1); // by ground position: height, roof pixel
  if (H.G) { G.set(H.G); from.set(H.from); }
  else for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const i = y * side + x, z = H[i];
    if (!z) continue;
    const t = Math.min(z, x, side - 1 - y), g = (y + t) * side + (x - t);
    if (z > G[g]) { G[g] = z; from[g] = i; }
  }
  // A wall the picture does not show (it is behind another wing of the building there) is given
  // the colours of the walls it does show for roofs of the same height.
  const usual = new Map(); // height -> Map(colour -> count)
  for (let g = 0; g < side * side; g++) {
    const z = G[g];
    if (!z) continue;
    const x = g % side, y = (g / side) | 0;
    if (!(y === side - 1 || G[g + side] < z || x === 0 || G[g - 1] < z)) continue;
    let m = usual.get(z);
    if (!m) usual.set(z, m = new Map());
    for (let w = 1; w <= z; w++) {
      const qx = x + w - 1, qy = y - w + 1;
      if (wallAt(qx, qy)) { const c = C[qy * side + qx]; m.set(c, (m.get(c) || 0) + 1); }
    }
  }
  const usualWall = new Map(); // height -> [wall colour, window colour or -1]
  for (const [z, m] of usual) {
    let b = 0, a = 0, base = -1, glass = -1;
    for (const [c, k] of m) { if (k > b) { a = b; glass = base; b = k; base = c; } else if (k > a) { a = k; glass = c; } }
    if (base >= 0) usualWall.set(z, [base, a >= b * 0.15 ? glass : -1]);
  }
  for (let d = 1 - side; d <= side - 1; d++) for (let x = Math.max(0, -d); x <= Math.min(side - 1, side - 1 - d); x++) {
    const y = x + d, g = y * side + x, z = G[g];
    if (!z) continue;
    const southOpen = y === side - 1 || G[g + side] < z, westOpen = x === 0 || G[g - 1] < z;
    const X = sx(x, y), Y0 = sy(x, y), lift = H.lift ? H.lift[g] : rise ? rise[from[g]] : 0, rows = Math.max(K, (z + Math.min(0, lift)) * RISE * K), slope = Math.max(0, lift) * K;
    if (southOpen && westOpen) { NX = 38; NY = 218; NZ = 128; } else if (westOpen) { NX = 1; NY = 128; NZ = 128; } else { NX = 128; NY = 255; NZ = 128; } // the wall's face
    const airTo = H.base ? H.base[g] * RISE * K : 0, airFrom = H.base ? H.low[g] * RISE * K : 0; // rows of open air under a deck
    if ((southOpen || westOpen) && H.paintAll && H.paintAll[g]) { // a shape given a colour of its own
      for (let r = 0; r < rows; r++) if (!(r >= airFrom && r < airTo)) put(X, Y0 + K - r, 2 * K, 1, H.tint[g], 0.8, 0.8);
    } else if ((southOpen || westOpen) && enhanced) {
      // Read this column of wall as the artist meant it, then draw it at its real height.
      //  - its main colour is the wall;
      //  - a long run of another colour is a band (a painted base, a dark storey): kept where it is;
      //  - odd pixels of another colour are windows. The picture had room for one or two; the
      //    building has one on every floor, so the column gets a window per floor, each the size
      //    of one pixel, all the way up.
      let n = 0, base = C[from[g]], shade = 0.7;
      tally.clear();
      for (let w = 1; w <= z; w++) {
        const qx = x + w - 1, qy = y - w + 1;
        let c = -1;
        if (wallAt(qx, qy)) { c = C[qy * side + qx]; n++; tally.set(c, (tally.get(c) || 0) + 1); }
        strip[w] = c;
      }
      let glass = -1;
      if (n) {
        let b = 0;
        for (const [c, k] of tally) if (k > b) { b = k; base = c; }
        shade = 1;
        tally.clear();
        for (let w = 1; w <= z;) { // runs of one colour that is not the wall
          const c = strip[w];
          let e = w + 1;
          while (e <= z && strip[e] === c) e++;
          if (c < 0 || c === base) { for (let k = w; k < e; k++) strip[k] = -1; }
          else if (e - w < BAND) { tally.set(c, (tally.get(c) || 0) + e - w); for (let k = w; k < e; k++) strip[k] = -1; } // windows
          w = e; // a band stays in strip
        }
        b = 0;
        for (const [c, k] of tally) if (k > b) { b = k; glass = c; }
      } else {
        for (let w = 1; w <= z; w++) strip[w] = -1;
        const u = usualWall.get(z);
        if (u) { base = u[0]; glass = u[1]; shade = 1; }
      }
      for (let r = 0; r < rows; r++) {
        if (r >= airFrom && r < airTo) continue;
        const w = Math.min(z - 1, Math.floor(r / (RISE * K))) + 1, f = r % FLOOR;
        let c = base;
        if (strip[w] >= 0) c = strip[w];
        else if (glass >= 0 && (f === 1 || f === 2) && r < rows - 1) c = glass;
        GL = c === glass && strip[w] < 0 && !(H.dark && H.dark[g]) ? 1 + ((((X * 73856093) ^ (Math.floor(r / FLOOR) * 19349663)) >>> 0) % 255) : 0;
        put(X, Y0 + K - r, 2 * K, 1, c, shade, shade);
      }
    } else if (southOpen || westOpen) {
      for (let r = 0; r < rows; r++) {
        if (r >= airFrom && r < airTo) continue;
        const w = Math.min(z - 1, Math.floor(r / (RISE * K))) + 1; // 1 just above the ground .. z under the roof
        const qx = x + w - 1, qy = y - w + 1;
        // the west and south walls are the two the picture shows: their own pixels, as drawn
        let c = qx < side && qy >= 0 ? C[qy * side + qx] : C[from[g]], shade = 1;
        if (isGround(c) || (qx < side && qy >= 0 && H[qy * side + qx] > 0)) { c = C[from[g]]; shade = 0.7; } // not wall there: plain
        put(X, Y0 + K - r, 2 * K, 1, c, shade, shade);
      }
    }
    GL = 0;
    const tot = (j) => (G[j] ? G[j] + (H.lift ? H.lift[j] : rise ? rise[from[j]] : 0) : 0), cur = z + Math.max(0, lift);
    const tw = x > 0 ? tot(g - 1) : 0, ts = y < side - 1 ? tot(g + side) : 0;
    if (tw <= ts) { NX = 38; NY = 128; NZ = 218; } else { NX = 128; NY = 218; NZ = 218; } // a slope faces west or south
    const solid = H.tint && H.tint[g] >= 0, roofC = solid ? H.tint[g] : C[from[g]];
    if (slope && solid) put(X, Y0 - rows - slope + K, 2 * K, slope, lighter(roofC), 0.85, 1); // one colour all over, the side seen a little lighter
    else if (slope) put(X, Y0 - rows - slope + K, 2 * K, slope, roofC, 0.72, 0.86); // the slope of a pitched roof
    NX = 128; NY = 128; NZ = 255;
    if (lift > 0) { // the top of a pitched roof leans the way the roof falls
      const near = (j, ok) => (ok ? Math.max(cur - 1.5, Math.min(cur + 1.5, tot(j))) : cur - 1.5);
      const ax = -(near(g + 1, x < side - 1) - near(g - 1, x > 0)) / 2, ay = -(near(g + side, y < side - 1) - near(g - side, y > 0)) / 2, len = Math.hypot(ax, ay, 1);
      NX = 128 + Math.round(127 * ax / len); NY = 128 + Math.round(127 * ay / len); NZ = 128 + Math.round(127 / len);
    }
    put(X, Y0 - rows - slope, 2 * K, K + 1, roofC, 1, 1);
    NX = 128; NY = 128; NZ = 255;
  }
  return { data, normal, glow, width: W, height: Hpx, top };
}
