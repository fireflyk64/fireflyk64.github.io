// sim.js: the Micropolis engine (engine.wasm) as one object.
//
// Micropolis Together, a modified version of Micropolis. GPL-3.0-or-later
// with the additional terms of MicropolisGPLLicenseNotice.md.
//
// The rule that makes a shared city possible: the city is the wasm memory.
// exec() and frame() are the only calls that change it; everything else here
// only reads. Pages that start from the same snapshot() and make the same
// exec()/frame() calls in the same order stay byte for byte the same.

import createEngine from "./engine.js";

// One district: a whole Micropolis city. A world is gw x gh of them side by
// side (a classic city is 1 x 1); positions in commands are world tiles.
export const WORLD_W = 120, WORLD_H = 100;
export const MAX_GW = 8, MAX_GH = 8;
export const WORLD_FILE_MAGIC = 0x3157544d; // "MTW1"
export const CITY_FILE_BYTES = 27120, CITY_FILE_BYTES_MOP = 51120;
export const MACBINARY_BYTES = 128; // the header a city file from a Macintosh may carry

// Indexes into the state words (glue.cpp, mp_state).
export const S = {
  FUNDS: 0, CITY_TIME: 1, POP: 2, RES_VALVE: 3, COM_VALVE: 4, IND_VALVE: 5, SCORE: 6, SCORE_DELTA: 7,
  CLASS: 8, YES: 9, TAX: 10, ROAD_PCT: 11, POLICE_PCT: 12, FIRE_PCT: 13, ROAD_FUND: 14, POLICE_FUND: 15,
  FIRE_FUND: 16, TAX_FUND: 17, AUTO_BUDGET: 18, AUTO_BULLDOZE: 19, DISASTERS: 20, SPEED: 21, LEVEL: 22,
  FRAME: 23, CITY_ID: 24, SCENARIO: 25, POP_DELTA: 26, ASSESSED: 27, START_YEAR: 28,
  POLICE_FIX: 29, FIRE_FIX: 30, ROAD_FIX: 31, PROBLEM: 32, PROBLEM_VOTES: 36,
  P_MAP: 40, P_RES_HIST: 41, P_COM_HIST: 42, P_IND_HIST: 43, P_CRIME_HIST: 44, P_POLLUTION_HIST: 45,
  P_MONEY_HIST: 46, P_MISC_HIST: 47, P_POP_DENSITY: 48, P_TRAFFIC: 49, P_POLLUTION: 50, P_LAND_VALUE: 51,
  P_CRIME: 52, P_GROWTH: 53, P_FIRE_EFFECT: 54, P_POLICE_EFFECT: 55, P_POWER: 56, P_NAME: 57, HEAP_END: 58,
  AUTO_GOTO: 59, GW: 60, GH: 61, WORLD_POP: 62, DISTRICT: 63,
};

export const EV = { MESSAGE: 1, SOUND: 2, ZONE: 3, EARTHQUAKE: 4, WIN: 5, LOSE: 6, GOTO: 7, BUDGET: 8, LOADED: 9, EVALUATION: 10 };

export const TOOL = {
  RESIDENTIAL: 0, COMMERCIAL: 1, INDUSTRIAL: 2, FIRESTATION: 3, POLICESTATION: 4, QUERY: 5, WIRE: 6,
  BULLDOZER: 7, RAILROAD: 8, ROAD: 9, STADIUM: 10, PARK: 11, SEAPORT: 12, COALPOWER: 13, NUCLEARPOWER: 14,
  AIRPORT: 15,
};
export const TOOL_SIZE = [3, 3, 3, 3, 3, 1, 1, 1, 1, 1, 4, 1, 4, 4, 4, 6];
export const TOOL_COST = [100, 100, 100, 500, 500, 0, 5, 1, 20, 10, 5000, 10, 3000, 3000, 5000, 10000];

const MAX_NAME = 40;
const int = (v, lo, hi) => {
  v = Number(v);
  if (!Number.isFinite(v)) v = lo;
  v = Math.trunc(v);
  return v < lo ? lo : v > hi ? hi : v;
};
const cleanName = (s) => (typeof s === "string" ? s : "").replace(/[^\x20-\x7e]/g, "").trim().slice(0, MAX_NAME) || "Micropolis";

export function bytesToBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function base64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export class Sim {
  /** @param {{wasmBinary?: ArrayBuffer|Uint8Array}} [opts] */
  static async create(opts = {}) {
    const sim = new Sim();
    const mod = await createEngine({
      print: () => {}, printErr: () => {},
      wasmBinary: opts.wasmBinary,
      onSimEvent: (kind, a, b, c, d, s, dist) => sim._event(kind, a, b, c, d, s, dist),
    });
    sim.mod = mod;
    sim.memBytes = mod.HEAPU8.length;
    mod._mp_init();
    sim._pState = mod._mp_state(0);
    sim._fileBuf = mod._mp_file_buffer();
    sim._fileBufSize = mod._mp_file_buffer_size();
    sim._nameBuf = mod._malloc(MAX_NAME * 4 + 4);
    sim.refresh();
    return sim;
  }

  constructor() {
    /** Called for every engine callback: (kind, a, b, c, d, text, actor). */
    this.onEvent = null;
    /** The player whose command is being applied, 0 while the city runs itself. */
    this.actor = 0;
    this.quiet = false;
    /** The district the state words describe. A page's own choice: not part of the city. */
    this.focus = 0;
    this.gw = 1; this.gh = 1;
    /** @type {Uint16Array[]} each district's tiles, column by column */
    this.maps = [];
    this._mapPtrs = [];
  }

  _event(kind, a, b, c, d, s, dist = 0) {
    if (!this.quiet && this.onEvent) this.onEvent(kind, a, b, c, d, s, this.actor, dist);
  }

  _name(s) {
    this.mod.stringToUTF8(cleanName(s), this._nameBuf, MAX_NAME * 4 + 4);
    return this._nameBuf;
  }

  /** Re-read the state words; the typed arrays are views into wasm memory. */
  refresh() {
    const m = this.mod;
    m._mp_state(this.focus);
    const st = this.st = new Int32Array(m.HEAP32.buffer, this._pState, 64);
    this.gw = st[S.GW]; this.gh = st[S.GH];
    if (this.focus >= this.gw * this.gh) { this.focus = 0; m._mp_state(0); }
    const n = this.gw * this.gh, ptrs = new Int32Array(m.HEAP32.buffer, m._mp_maps(), n);
    let same = this.maps.length === n;
    for (let d = 0; same && d < n; d++) same = this._mapPtrs[d] === ptrs[d];
    if (!same) {
      this._mapPtrs = Array.from(ptrs);
      this.maps = this._mapPtrs.map((p) => new Uint16Array(m.HEAPU16.buffer, p, WORLD_W * WORLD_H));
    }
    this.map = this.maps[this.focus];
    return st;
  }

  /** Size of the world in tiles. */
  get tilesW() { return this.gw * WORLD_W; }
  get tilesH() { return this.gh * WORLD_H; }
  /** The tile at a world position (with its status bits), 0 off the world. */
  tile(x, y) {
    if (x < 0 || y < 0 || x >= this.tilesW || y >= this.tilesH) return 0;
    return this.maps[Math.floor(y / WORLD_H) * this.gw + Math.floor(x / WORLD_W)][(x % WORLD_W) * WORLD_H + (y % WORLD_H)];
  }
  /** District d's state words, without changing which one the page looks at. */
  stateOf(d) {
    this.mod._mp_state(d);
    const out = Int32Array.from(new Int32Array(this.mod.HEAP32.buffer, this._pState, 64));
    this.mod._mp_state(this.focus);
    return out;
  }

  get cityName() { return this.mod.UTF8ToString(this.st[S.P_NAME]); }
  get frameNumber() { return this.refresh()[S.FRAME]; }

  /** One thirtieth of a second. */
  frame() { this.actor = 0; this.mod._mp_frame(); }

  hash() { return this.mod._mp_hash() >>> 0; }

  /**
   * Apply one command. Commands are plain arrays (JSON on the wire); anything
   * malformed is ignored, since they also arrive from other people's pages.
   * @returns {boolean} whether the command was understood.
   */
  exec(cmd, actor = 0) {
    if (!Array.isArray(cmd) || typeof cmd[0] !== "string") return false;
    const m = this.mod;
    this.actor = actor;
    try {
      switch (cmd[0]) {
        case "t": // tool, x0, y0, x1, y1, first
          m._mp_tool(int(cmd[1], 0, 15), int(cmd[2], -1, WORLD_W * MAX_GW), int(cmd[3], -1, WORLD_H * MAX_GH),
            int(cmd[4], -1, WORLD_W * MAX_GW), int(cmd[5], -1, WORLD_H * MAX_GH), cmd[6] ? 1 : 0);
          return true;
        case "speed": m._mp_set_speed(int(cmd[1], 0, 4)); return true;
        // tax and fund end with a district, or -1 (also when left out) for all of them
        case "tax": m._mp_set_tax(int(cmd[2] ?? -1, -1, 63), int(cmd[1], 0, 20)); return true;
        case "fund": m._mp_set_funding(int(cmd[4] ?? -1, -1, 63), int(cmd[1], 0, 100), int(cmd[2], 0, 100), int(cmd[3], 0, 100)); return true;
        case "opt": m._mp_set_option(int(cmd[1], 0, 2), cmd[2] ? 1 : 0); return true;
        case "name": m._mp_set_name(this._name(cmd[1])); return true;
        case "disaster": m._mp_disaster(int(cmd[2] ?? 0, 0, 63), int(cmd[1], 0, 5)); return true; // kind, district
        case "gen": // seed, level, name, districts across, districts down
          m._mp_generate(int(cmd[1], 1, 0x7fffffff), int(cmd[2], 0, 2), this._name(cmd[3]),
            int(cmd[4] ?? 1, 1, MAX_GW), int(cmd[5] ?? 1, 1, MAX_GH));
          this._event(EV.LOADED, 0, 0, 0, 0, "");
          return true;
        case "put": { // district, base64 of a .cty file, seed: that city into that district
          if (typeof cmd[2] !== "string" || cmd[2].length > 70000) return false;
          let bytes;
          try { bytes = base64ToBytes(cmd[2]); } catch { return false; }
          if (bytes.length === CITY_FILE_BYTES + MACBINARY_BYTES) bytes = bytes.subarray(MACBINARY_BYTES); // off an old Mac disk
          if (bytes.length !== CITY_FILE_BYTES && bytes.length !== CITY_FILE_BYTES_MOP) return false;
          m.HEAPU8.set(bytes, this._fileBuf);
          const ok = m._mp_put(int(cmd[1], 0, 63), bytes.length, int(cmd[3], 1, 0x7fffffff));
          if (ok) this._event(EV.LOADED, 0, 0, 0, 0, "");
          return !!ok;
        }
        case "world": m._mp_set_world(int(cmd[1], 0, 0x7fffffff), int(cmd[2], 0, 0x7fffffff)); return true; // funds, date
        case "gift": m._mp_gift(10000); return true; // dollars; the amount is not for the page that sends it to say
        case "load": { // base64 of a .cty file, seed, scenario, name
          if (typeof cmd[1] !== "string" || cmd[1].length > 70000) return false;
          let bytes;
          try { bytes = base64ToBytes(cmd[1]); } catch { return false; }
          if (bytes.length === CITY_FILE_BYTES + MACBINARY_BYTES) bytes = bytes.subarray(MACBINARY_BYTES); // off an old Mac disk
          if (bytes.length !== CITY_FILE_BYTES && bytes.length !== CITY_FILE_BYTES_MOP) return false;
          if (bytes.length > this._fileBufSize) return false;
          m.HEAPU8.set(bytes, this._fileBuf);
          const ok = m._mp_load(bytes.length, int(cmd[2], 1, 0x7fffffff), int(cmd[3], 0, 8), this._name(cmd[4]));
          if (ok) this._event(EV.LOADED, 0, 0, 0, 0, "");
          return !!ok;
        }
        default: return false;
      }
    } finally {
      this.actor = 0;
    }
  }

  /** Reads only: the answer arrives as an EV.ZONE event. */
  query(x, y) { this.mod._mp_query(x | 0, y | 0); }

  /** @returns {{n: number, w: Int32Array}} sprites, 8 words each: type, frame, x, y, xOffset, yOffset, width, height. */
  sprites() {
    const p = this.mod._mp_sprites();
    const h = this.mod.HEAP32;
    const n = h[p >> 2];
    return { n, w: new Int32Array(h.buffer, p + 4, n * 8) };
  }

  /** The used part of memory: the whole city and everything it depends on. */
  snapshot() {
    const end = this.refresh()[S.HEAP_END];
    return this.mod.HEAPU8.slice(0, end);
  }

  /** Become the city of a snapshot() taken on another page. */
  restore(bytes) {
    const heap = this.mod.HEAPU8;
    if (!(bytes instanceof Uint8Array) || bytes.length < 65536 || bytes.length > heap.length) {
      throw new Error("snapshot of a wrong size");
    }
    heap.set(bytes, 0);
    heap.fill(0, bytes.length);
    this.refresh();
  }

  /**
   * The whole world as one file: a header, then each district either as
   * "land as generated" (one byte) or as its .cty file. Without touching
   * the city.
   */
  saveWorld() {
    const st = this.refresh(), n = this.gw * this.gh, parts = [];
    const head = new Uint8Array(64), dv = new DataView(head.buffer);
    dv.setUint32(0, WORLD_FILE_MAGIC, true);
    head[4] = this.gw; head[5] = this.gh; head[6] = st[S.LEVEL];
    head[7] = (st[S.AUTO_BUDGET] ? 1 : 0) | (st[S.AUTO_BULLDOZE] ? 2 : 0) | (st[S.DISASTERS] ? 4 : 0);
    dv.setUint32(8, st[S.CITY_ID], true);
    dv.setInt32(12, st[S.FUNDS], true);
    dv.setInt32(16, st[S.CITY_TIME], true);
    head.set(new TextEncoder().encode(this.cityName).subarray(0, MAX_NAME), 20);
    parts.push(head);
    for (let d = 0; d < n; d++) {
      const s = this.stateOf(d);
      const plain = this.mod._mp_district_seed(d) !== 0 && s[S.TAX] === 7 && s[S.ROAD_PCT] === 100 && s[S.POLICE_PCT] === 100 && s[S.FIRE_PCT] === 100;
      if (plain) parts.push(Uint8Array.of(0));
      else parts.push(Uint8Array.of(1), this.saveCity(d));
    }
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  /**
   * The commands that rebuild a saveWorld() file, or null if it is not one.
   * @param {Uint8Array} bytes
   * @param {() => number} seed a fresh seed for each district's engine
   */
  static worldCommands(bytes, seed) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 65) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint32(0, true) !== WORLD_FILE_MAGIC) return null;
    const gw = bytes[4], gh = bytes[5];
    if (gw < 1 || gh < 1 || gw > MAX_GW || gh > MAX_GH) return null;
    let end = 20;
    while (end < 20 + MAX_NAME && bytes[end]) end++;
    const name = cleanName(new TextDecoder().decode(bytes.subarray(20, end)));
    const out = [["gen", int(dv.getUint32(8, true), 1, 0x7fffffff), int(bytes[6], 0, 2), name, gw, gh]];
    let o = 64;
    for (let d = 0; d < gw * gh; d++) {
      const kind = bytes[o++];
      if (kind === 0) continue;
      if (kind !== 1 || o + CITY_FILE_BYTES > bytes.length) return null;
      out.push(["put", d, bytesToBase64(bytes.subarray(o, o + CITY_FILE_BYTES)), seed()]);
      o += CITY_FILE_BYTES;
    }
    for (let k = 0; k < 3; k++) out.push(["opt", k, (bytes[7] >> k) & 1]);
    out.push(["world", int(dv.getInt32(12, true), 0, 0x7fffffff), int(dv.getInt32(16, true), 0, 0x7fffffff)]);
    return out;
  }

  /** District d as a classic .cty file (27120 bytes, big-endian), without touching the city. */
  saveCity(d = this.focus) {
    this.refresh();
    const st = this.stateOf(d);
    const heap = this.mod.HEAPU8;
    const out = new Uint8Array(CITY_FILE_BYTES);
    const dv = new DataView(out.buffer);
    const src = new DataView(heap.buffer);
    let o = 0;
    const shorts = (ptr, n) => {
      for (let i = 0; i < n; i++, o += 2) dv.setInt16(o, src.getInt16(ptr + i * 2, true), false);
    };
    for (const p of [S.P_RES_HIST, S.P_COM_HIST, S.P_IND_HIST, S.P_CRIME_HIST, S.P_POLLUTION_HIST, S.P_MONEY_HIST]) {
      shorts(st[p], 240);
    }
    const misc = o;
    shorts(st[S.P_MISC_HIST], 120);
    dv.setInt32(misc + 8 * 2, st[S.CITY_TIME], false);
    dv.setInt32(misc + 50 * 2, st[S.FUNDS], false);
    dv.setInt16(misc + 52 * 2, st[S.AUTO_BULLDOZE], false);
    dv.setInt16(misc + 53 * 2, st[S.AUTO_BUDGET], false);
    dv.setInt16(misc + 54 * 2, st[S.AUTO_GOTO], false);
    dv.setInt16(misc + 55 * 2, 1, false);
    dv.setInt16(misc + 56 * 2, st[S.TAX], false);
    dv.setInt16(misc + 57 * 2, Math.min(3, st[S.SPEED]), false);
    dv.setInt32(misc + 58 * 2, st[S.POLICE_FIX], false);
    dv.setInt32(misc + 60 * 2, st[S.FIRE_FIX], false);
    dv.setInt32(misc + 62 * 2, st[S.ROAD_FIX], false);
    shorts(st[S.P_MAP], WORLD_W * WORLD_H);
    return out;
  }
}
