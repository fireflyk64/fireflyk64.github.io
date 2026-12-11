// net.js: a lobbylink room as the transport session.js asks for.
//
// Micropolis Together, a modified version of Micropolis. GPL-3.0-or-later
// with the additional terms of MicropolisGPLLicenseNotice.md.

import { P2PGame } from "./p2p-client.js";

export const DEFAULT_SERVER = "https://pqrstuvw.xyz/lobbylink";
export const MAX_PLAYERS = 16;
export const CODE_RE = /^[A-Za-z0-9_-]{4,64}$/;

async function resolveServer(configured) {
  if (configured) return configured;
  try {
    const cfg = await (await fetch("./config.json", { cache: "no-store" })).json();
    if (cfg && typeof cfg.wsUrl === "string") return cfg.wsUrl;
  } catch { /* not served beside a lobby server: the public one */ }
  return DEFAULT_SERVER;
}

/**
 * Join (or open) the room `code` and attach `session` to it.
 * @returns {Promise<{code: string, selfId: number, leave: () => void, players: () => number[]}>}
 */
export async function joinRoom(session, code, { server = "", onClosed } = {}) {
  const game = await P2PGame.connect({
    server: await resolveServer(server),
    code,
    create: { maxPlayers: MAX_PLAYERS, waitUntilFull: false },
    storageKey: "micropolis-together-" + code,
    storage: "session",
  });
  const open = new Set();
  let closed = false;
  const others = () => game.players.filter((p) => p.occupied && p.id !== game.selfId).map((p) => p.id);
  const transport = {
    selfId: game.selfId,
    send(to, bytes) { game.sendReliable(to, bytes).catch(() => {}); },
    others,
  };
  const close = (id) => { if (open.delete(id)) session.peerClosed(id); };
  const leave = () => {
    if (closed) return;
    closed = true;
    try { game.close(); } catch { /* already gone */ }
    session.detach();
  };
  session.attach(transport);
  game.onEvent((ev) => {
    if (closed) return;
    switch (ev.type) {
      case "message":
        if (ev.kind === "reliable") {
          // Words from someone the session has not met: the channel is open.
          if (!open.has(ev.from)) { open.add(ev.from); session.peerOpen(ev.from); }
          session.message(ev.from, ev.data);
        }
        break;
      case "peer-state":
        if (ev.state === "connected") {
          if (!open.has(ev.playerId)) { open.add(ev.playerId); session.peerOpen(ev.playerId); }
        } else if (ev.state === "failed" || ev.state === "closed") {
          close(ev.playerId);
        }
        break;
      case "player-left":
      case "player-replaced":
        close(ev.playerId);
        break;
      case "player-rejoined": // the same seat, a new page: it holds no city
        close(ev.playerId);
        break;
      case "signaling-closed":
        if (ev.code === "replaced" || ev.code === "session-superseded" || ev.code === "room-expired") {
          leave();
          if (onClosed) onClosed(ev.code);
        }
        break;
      default:
        break;
    }
  });
  return { code: game.code, selfId: game.selfId, leave, players: others };
}
