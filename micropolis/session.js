// session.js: one city, several players, drop in and drop out.
//
// Micropolis Together, a modified version of Micropolis. GPL-3.0-or-later
// with the additional terms of MicropolisGPLLicenseNotice.md.
//
// How it works. Every player's page runs the whole city (sim.js). One page is
// the host: it alone decides the order of things. It applies commands (its
// own and those the others send it) and frames, and sends the same ordered
// stream to everyone, who apply it too. A newcomer is first sent the host's
// memory (a snapshot), so its city is the host's city, money and all.
//
// Nobody is special for long. When the host leaves or goes quiet, those left
// hold the same city and agree on a new host among themselves (the one with
// the newest city, then the lowest player number), who carries on. Alone, a
// page is simply the host of a session of one: single player is the same
// code with nobody to send to.
//
// The transport is anything with reliable ordered messages between pairs:
//   { selfId, send(to, bytes), others() -> ids the lobby says are in the room }
// and it reports peerOpen(id), peerClosed(id) and message(from, bytes) here.

export const FRAME_MS = 1000 / 30;
const FLUSH_MS = 50;            // the host's stream goes out 20 times a second
const HASH_FRAMES = 60;         // the host states the city's digest every 2 s
const HOST_TIMEOUT_MS = 6000;   // a host silent this long is taken as gone
const HELLO_MS = 1500;
const STATUS_FRESH_MS = 5000;
const SNAPSHOT_GAP_MS = 4000;   // one snapshot per peer in this time at most
const MAX_QUEUE = 20000;        // items a guest holds unplayed before it asks for the city again
const MAX_BUFFER = 20000;       // items held for a newcomer while its snapshot is packed
const MAX_PENDING = 256;        // local commands kept while there is no host
const MAX_ITEMS = 4096;         // items in one stream message
const MAX_CMD_BYTES = 80000;
const MAX_FRAMES_PER_UPDATE = 120;

const enc = new TextEncoder(), dec = new TextDecoder();

export function encodeJson(obj) {
  const body = enc.encode(JSON.stringify(obj));
  const out = new Uint8Array(body.length + 1);
  out[0] = 0x4a; // 'J'
  out.set(body, 1);
  return out;
}

function encodeSnapshot(head, packed) {
  const h = enc.encode(JSON.stringify(head));
  const out = new Uint8Array(5 + h.length + packed.length);
  out[0] = 0x53; // 'S'
  new DataView(out.buffer).setUint32(1, h.length, true);
  out.set(h, 5);
  out.set(packed, 5 + h.length);
  return out;
}

async function pump(stream, limit) {
  const reader = stream.getReader();
  const parts = [];
  let n = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > limit) { reader.cancel().catch(() => {}); throw new Error("too large"); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export async function gzip(bytes) {
  const cs = new CompressionStream("gzip");
  const w = cs.writable.getWriter();
  w.write(bytes).catch(() => {}); w.close().catch(() => {});
  return pump(cs.readable, 64 << 20);
}

/** Unpack, refusing anything that would unpack to more than limit bytes. */
export async function gunzip(bytes, limit) {
  const ds = new DecompressionStream("gzip");
  const w = ds.writable.getWriter();
  w.write(bytes).catch(() => {}); w.close().catch(() => {});
  return pump(ds.readable, limit);
}

/** Is host (epochA, idA) to be preferred over (epochB, idB)? */
const outranks = (ea, ia, eb, ib) => ea > eb || (ea === eb && ia < ib);

export class Session {
  /**
   * @param sim a Sim
   * @param {{now?: () => number, onState?: (s: Session) => void, onOther?: (from: number, msg: any) => void,
   *          onDesync?: (frame: number) => void, log?: (text: string) => void, gzip?: Function, gunzip?: Function}} [hooks]
   */
  constructor(sim, hooks = {}) {
    this.sim = sim;
    this.hooks = hooks;
    this.now = hooks.now || (() => performance.now());
    this.gzip = hooks.gzip || gzip;       // (replaceable so that a test can wait for them)
    this.gunzip = hooks.gunzip || gunzip;
    this.net = null;
    this.role = "host";       // "host" (alone or not), "guest", "seek" (no host: joining, or the host was lost)
    this.epoch = 1;           // counts hosts: each new host of a city takes a higher one
    this.hostId = -1;
    this.had = true;          // whether this page holds the session's city (false while joining)
    this.open = new Set();    // peers with a channel
    this.members = new Map(); // host: id -> { live, buffer, token, snapAt }
    this.status = new Map();  // id -> { st, had, e, f, host, at }
    this.out = [];            // host: stream items not sent yet
    this.queue = [];          // guest: stream items not played yet
    this.queuedFrames = 0;
    this.pending = [];        // local commands waiting for a host
    this.hold = null;         // messages held while a snapshot is unpacked
    this.acc = 0;
    this.last = this.now();
    this.lastFlush = this.last;
    this.lastHost = this.last;
    this.lastHello = 0;
    this.seekStart = 0;
    this.seekAsked = 0;
    this.snapToken = 0;
    this.desyncs = 0;
    this.resyncAt = 0;
    this.bad = false;
  }

  /** "solo", "host", "guest", "joining" (no city yet) or "rehost" (host lost, agreeing on a new one). */
  get state() {
    if (!this.net) return "solo";
    if (this.role === "seek") return this.had ? "rehost" : "joining";
    return this.role;
  }
  get selfId() { return this.net ? this.net.selfId : 0; }
  /** Players in step with this page's city, this page included. */
  get playerIds() {
    if (!this.net) return [];
    const ids = [this.net.selfId];
    if (this.role === "host") { for (const [id, m] of this.members) if (m.live) ids.push(id); }
    else if (this.role === "guest") { for (const id of this.roster || []) if (id !== this.net.selfId) ids.push(id); }
    return ids.sort((a, b) => a - b);
  }

  _log(t) { if (this.hooks.log) this.hooks.log(t); }
  _changed() { if (this.hooks.onState) this.hooks.onState(this); }
  _send(to, bytes) { try { this.net.send(to, bytes); } catch (e) { this._log("send to " + to + " failed: " + e); } }

  // ---- joining and leaving a room ----

  /** Enter a room. The city here is kept only if nobody in the room has one. */
  attach(net) {
    this.detach();
    this.net = net;
    this.open.clear(); this.members.clear(); this.status.clear();
    this.out = []; this.queue = []; this.queuedFrames = 0; this.hold = null;
    this._seek(false);
  }

  /** Leave the room and carry on alone with the city as it is. */
  detach() {
    if (!this.net) return;
    this.net = null;
    this.open.clear(); this.members.clear(); this.status.clear();
    this.out = []; this.queue = []; this.queuedFrames = 0; this.hold = null;
    this.role = "host"; this.had = true; this.hostId = -1; this.roster = null;
    this.last = this.lastFlush = this.now(); this.acc = 0;
    this._changed();
  }

  peerOpen(id) {
    if (!this.net || id === this.net.selfId) return;
    this.open.add(id);
    if (this.role === "host") this._sendSnapshot(id);
    else this._hello(id, false);
  }

  peerClosed(id) {
    if (!this.net) return;
    this.open.delete(id);
    this.status.delete(id);
    if (this.role === "host") {
      if (this.members.delete(id)) { this._roster(); this._changed(); }
    } else if (this.role === "guest" && id === this.hostId) {
      this._log("the host left");
      this._seek(true);
    }
  }

  // ---- the local player ----

  /** A command of the local player. It takes effect when the host has ordered it. */
  submit(cmd) {
    if (!this.net || (this.role === "host")) {
      this._apply(cmd, this.selfId);
    } else if (this.role === "guest") {
      this._send(this.hostId, encodeJson({ t: "c", c: cmd }));
    } else if (this.had && this.pending.length < MAX_PENDING) {
      this.pending.push(cmd);
    }
  }

  /** Something for every other page that is not part of the city (names, pointers). */
  sendOther(msg, to) {
    if (!this.net) return;
    const bytes = encodeJson(msg);
    if (to !== undefined) this._send(to, bytes);
    else for (const id of this.open) this._send(id, bytes);
  }

  // ---- the clock: call often ----

  update() {
    const t = this.now();
    let dt = t - this.last;
    this.last = t;
    if (dt < 0) dt = 0;
    if (dt > 1000) dt = 1000; // a sleeping page does not owe the city its nap
    if (this.bad) return;
    try {
      if (this.role === "host") this._hostUpdate(t, dt);
      else if (this.role === "guest") this._guestUpdate(t, dt);
      else this._seekUpdate(t);
    } catch (e) {
      // A trap inside the engine: this copy of the city cannot go on.
      this.bad = true;
      this._log("the city stopped: " + e);
      this._changed();
    }
  }

  // ---- host ----

  _apply(cmd, actor) {
    let size = 0;
    try { size = JSON.stringify(cmd).length; } catch { return; }
    if (size > MAX_CMD_BYTES) return;
    if (!this.sim.exec(cmd, actor)) return;
    if (this.net) this.out.push([actor, cmd]);
  }

  _hostUpdate(t, dt) {
    this.acc += dt;
    let n = 0;
    while (this.acc >= FRAME_MS && n < MAX_FRAMES_PER_UPDATE) {
      this.acc -= FRAME_MS;
      this.sim.frame();
      n++;
      if (this.net) {
        const lastItem = this.out[this.out.length - 1];
        if (typeof lastItem === "number") this.out[this.out.length - 1] = lastItem + 1;
        else this.out.push(1);
        const f = this.sim.frameNumber;
        if (f % HASH_FRAMES === 0) this.out.push({ f, h: this.sim.hash() });
      }
    }
    if (this.acc > FRAME_MS * 4) this.acc = 0;
    if (this.net && t - this.lastFlush >= FLUSH_MS) this._flush(t);
  }

  _flush(t) {
    this.lastFlush = t;
    const items = this.out;
    this.out = [];
    for (const [id, m] of this.members) {
      if (m.live) {
        for (let i = 0; i < items.length || i === 0; i += MAX_ITEMS) {
          this._send(id, encodeJson({ t: "f", e: this.epoch, i: items.slice(i, i + MAX_ITEMS) }));
        }
      } else {
        for (const it of items) m.buffer.push(it);
        if (m.buffer.length > MAX_BUFFER) { this.members.delete(id); this._log("snapshot for " + id + " abandoned"); }
      }
    }
  }

  _roster() {
    const ids = [this.net.selfId];
    for (const [id, m] of this.members) if (m.live) ids.push(id);
    this.out.push({ m: ids });
  }

  _sendSnapshot(id) {
    if (!this.net || this.role !== "host" || !this.open.has(id)) return;
    const t = this.now();
    const old = this.members.get(id);
    if (old && t - old.snapAt < SNAPSHOT_GAP_MS) return;
    this._flush(t); // what is already applied must not reach the newcomer twice
    const token = ++this.snapToken;
    const m = { live: false, buffer: [], token, snapAt: t };
    this.members.set(id, m);
    const head = { e: this.epoch, f: this.sim.frameNumber };
    const bytes = this.sim.snapshot();
    this.gzip(bytes).then((packed) => {
      if (!this.net || this.role !== "host" || this.members.get(id) !== m) return;
      this._send(id, encodeSnapshot(head, packed));
      const buf = m.buffer;
      m.buffer = [];
      for (let i = 0; i < buf.length; i += MAX_ITEMS) {
        this._send(id, encodeJson({ t: "f", e: this.epoch, i: buf.slice(i, i + MAX_ITEMS) }));
      }
      m.live = true;
      this._roster();
      this._log("sent the city to player " + id + " (" + packed.length + " bytes)");
      this._changed();
    }).catch((e) => { this._log("snapshot failed: " + e); if (this.members.get(id) === m) this.members.delete(id); });
  }

  _becomeHost() {
    let e = this.epoch;
    for (const s of this.status.values()) if (s.e > e) e = s.e;
    this.epoch = e + 1;
    this.role = "host"; this.had = true; this.hostId = this.net.selfId;
    this.members.clear(); this.out = []; this.queue = []; this.queuedFrames = 0;
    this.acc = 0; this.lastFlush = this.now();
    this._log("this page is the host now (epoch " + this.epoch + ")");
    for (const id of this.open) this._sendSnapshot(id);
    const p = this.pending; this.pending = [];
    for (const cmd of p) this._apply(cmd, this.net.selfId);
    this._changed();
  }

  // ---- guest ----

  _guestUpdate(t, dt) {
    if (t - this.lastHost > HOST_TIMEOUT_MS) {
      this._log("the host went quiet");
      this._seek(true);
      return;
    }
    const backlog = this.queuedFrames;
    const rate = backlog > 90 ? 6 : backlog > 20 ? 2 : backlog > 6 ? 1.2 : 1;
    this.acc += dt * rate;
    let n = 0;
    const q = this.queue;
    let head = 0;
    while (head < q.length && n < MAX_FRAMES_PER_UPDATE) {
      const it = q[head];
      if (typeof it === "number") {
        if (this.acc < FRAME_MS) break;
        this.acc -= FRAME_MS;
        this.sim.frame();
        n++;
        this.queuedFrames--;
        if (it > 1) q[head] = it - 1; else head++;
      } else if (Array.isArray(it)) {
        this.sim.exec(it[1], it[0] | 0);
        head++;
      } else {
        head++;
        if (it && Array.isArray(it.m)) { this.roster = it.m.filter((v) => Number.isInteger(v)).slice(0, 64); this._changed(); }
        else if (it && typeof it.h === "number") this._check(it, t);
      }
    }
    if (head) q.splice(0, head);
    if (!q.length && this.acc > FRAME_MS) this.acc = FRAME_MS;
  }

  _check(it, t) {
    const f = this.sim.frameNumber;
    if (it.f === f && it.h === this.sim.hash()) return;
    this.desyncs++;
    this._log("out of step at frame " + f + " (host " + it.f + "): asking for the city again");
    if (this.hooks.onDesync) this.hooks.onDesync(f);
    if (t - this.resyncAt > SNAPSHOT_GAP_MS + 500) {
      this.resyncAt = t;
      this._send(this.hostId, encodeJson({ t: "again" }));
    }
  }

  // ---- no host: joining, or the host was lost ----

  _seek(had) {
    this.role = "seek";
    this.had = had;
    this.hostId = -1;
    this.queue = []; this.queuedFrames = 0; this.out = []; this.members.clear();
    this.seekStart = this.now();
    this.lastHello = 0;
    for (const s of this.status.values()) s.at = -1e9; // what they said before is stale now
    this._changed();
    this._seekUpdate(this.seekStart);
  }

  _myStatus(reply) {
    return {
      t: "hello", r: reply ? 1 : 0, st: this.role, had: this.had ? 1 : 0, e: this.epoch,
      f: this.had ? this.sim.frameNumber : 0, host: this.role === "host" ? this.net.selfId : this.hostId,
    };
  }
  _hello(id, reply) { this._send(id, encodeJson(this._myStatus(reply))); }

  _seekUpdate(t) {
    if (t - this.lastHello >= HELLO_MS) {
      this.lastHello = t;
      for (const id of this.open) this._hello(id, false);
    }
    const waited = t - this.seekStart;
    const others = this.net.others().filter((id) => id !== this.net.selfId);
    // Someone here is in a session whose host can be reached: wait for that host's city.
    let best = { had: this.had ? 1 : 0, e: this.epoch, f: this.had ? this.sim.frameNumber : 0, id: this.net.selfId };
    let unheard = 0;
    for (const id of this.open) {
      const s = this.status.get(id);
      if (!s || t - s.at > STATUS_FRESH_MS) { unheard++; continue; }
      if (s.st === "host") return;
      if (s.st === "guest" && (this.open.has(s.host) || (others.includes(s.host) && waited < 15000))) return;
      if (s.st !== "seek") continue;
      const c = { had: s.had, e: s.e, f: s.f, id };
      if (c.had !== best.had ? c.had > best.had : c.e !== best.e ? c.e > best.e : c.f !== best.f ? c.f > best.f : c.id < best.id) best = c;
    }
    // Give channels to the people the lobby lists time to open, and everyone time to say where they stand.
    const unopened = others.filter((id) => !this.open.has(id)).length;
    if (unopened && waited < (this.had ? 3000 : 12000)) return;
    if (unheard && waited < 4000) return;
    if (this.open.size && waited < (this.had ? 700 : 2500)) return;
    if (best.id === this.net.selfId) this._becomeHost();
  }

  // ---- messages ----

  message(from, bytes) {
    if (!this.net || !(bytes instanceof Uint8Array) || bytes.length < 2) return;
    if (this.hold) {
      if (this.hold.length < MAX_QUEUE) this.hold.push([from, bytes]);
      return;
    }
    if (bytes[0] === 0x53) return this._snapshotMessage(from, bytes);
    if (bytes[0] !== 0x4a) return;
    let msg;
    try { msg = JSON.parse(dec.decode(bytes.subarray(1))); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    const t = this.now();
    switch (msg.t) {
      case "f": { // the host's stream
        if (!Array.isArray(msg.i) || msg.i.length > MAX_ITEMS) return;
        if (this.role === "guest" && from === this.hostId && msg.e === this.epoch) {
          this.lastHost = t;
          for (const it of msg.i) {
            if (typeof it === "number") {
              if (!(it >= 1 && it <= 3600) || !Number.isInteger(it)) continue;
              this.queuedFrames += it;
            }
            this.queue.push(it);
          }
          if (this.queue.length > MAX_QUEUE) { this._log("too far behind"); this._seek(false); }
        } else if (this.role === "host" && Number.isInteger(msg.e)) {
          // Two hosts met. The better one sends its city; the other asks for it.
          if (outranks(this.epoch, this.net.selfId, msg.e, from)) this._sendSnapshot(from);
          else this._seek(true);
        }
        return;
      }
      case "c": { // a player's command, for the host to order
        if (this.role !== "host") return;
        const m = this.members.get(from);
        if (m && m.live) this._apply(msg.c, from);
        return;
      }
      case "again": // a guest out of step asks for the city
        if (this.role === "host") this._sendSnapshot(from);
        return;
      case "hello": {
        const st = msg.st === "host" || msg.st === "guest" ? msg.st : "seek";
        this.status.set(from, { st, had: msg.had ? 1 : 0, e: msg.e | 0, f: msg.f | 0, host: msg.host | 0, at: t });
        if (this.role === "host" && st === "seek") this._sendSnapshot(from);
        if (!msg.r) this._hello(from, true);
        return;
      }
      default:
        if (this.hooks.onOther) this.hooks.onOther(from, msg);
    }
  }

  _snapshotMessage(from, bytes) {
    if (bytes.length < 6) return;
    const hl = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1, true);
    if (hl > 4096 || 5 + hl > bytes.length) return;
    let head;
    try { head = JSON.parse(dec.decode(bytes.subarray(5, 5 + hl))); } catch { return; }
    if (!head || !Number.isInteger(head.e) || head.e < 1) return;
    // Whose city wins: a page without one takes any; otherwise the better host's.
    if (this.role === "host" && !outranks(head.e, from, this.epoch, this.net.selfId)) return;
    if (this.role === "guest" && from !== this.hostId && !outranks(head.e, from, this.epoch, this.hostId)) return;
    if (this.role === "seek" && this.had && head.e < this.epoch) return;
    const net = this.net;
    this.hold = [];
    this.gunzip(bytes.subarray(5 + hl), this.sim.memBytes).then((mem) => {
      if (this.net !== net) return;
      this.sim.restore(mem);
      this.role = "guest"; this.had = true; this.hostId = from; this.epoch = head.e;
      this.queue = []; this.queuedFrames = 0; this.out = []; this.members.clear();
      this.roster = [from, net.selfId];
      this.acc = 0; this.lastHost = this.now();
      this._log("received the city from player " + from + " (" + bytes.length + " bytes, frame " + this.sim.frameNumber + ")");
      const p = this.pending; this.pending = [];
      for (const cmd of p) this.submit(cmd);
      this._changed();
    }).catch((e) => {
      this._log("a snapshot could not be used: " + e);
    }).finally(() => {
      if (this.net !== net) return;
      const held = this.hold || [];
      this.hold = null;
      for (const [f, b] of held) this.message(f, b);
    });
  }
}
