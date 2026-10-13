"use strict";

const path = require("path");
const http = require("http");
const fs = require("fs");
const crypto = require("crypto");
const express = require("express");
const WebSocket = require("ws");

/* ------------------------------ config ------------------------------- */
const PORT = Number(process.env.PORT) || 10000;
const PUBLIC_DIR = path.join(__dirname, "public");
const STATE_FILE = process.env.STATE_FILE || path.join(__dirname, "rooms.json");

// Extra origins allowed to open a WebSocket (comma separated, e.g. a custom domain).
// The request's own Host is always allowed.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "")
  .split(",").map(s => s.trim().toLowerCase()).filter(Boolean);

// How many proxies append to X-Forwarded-For in front of this app.
// Render alone = 1. Cloudflare in front of Render = 2.
const PROXY_HOPS = Math.max(0, Number(process.env.PROXY_HOPS ?? 1));

const ROOM_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ROOM_TTL = 30 * 60 * 1000;
const MAX_ROOMS = 5000;

const MSG_LIMIT = 40;            // messages per window, per socket
const MSG_WINDOW = 5000;
const CHAT_COOLDOWN = 600;
const CHAT_MAX = 100;
const CHAT_LEN = 80;
const NAME_LEN = 20;

const MAX_CONN_PER_IP = 8;
const CREATE_LIMIT = { max: 10, window: 10 * 60 * 1000 };   // rooms created per IP
const GUESS_LIMIT = { max: 20, window: 10 * 60 * 1000 };    // failed join/rejoin per IP

const SAVE_EVERY = 30_000;
const SAVE_DEBOUNCE = 1_000;

/* ------------------------------ helpers ------------------------------ */
const rand = n => crypto.randomInt(n);

const rateOk = ws => {
  const now = Date.now();
  if (!ws.msgWindow || now - ws.msgWindow > MSG_WINDOW) {
    ws.msgWindow = now;
    ws.msgCount = 0;
  }
  return ++ws.msgCount <= MSG_LIMIT;
};

const roomCode = () => {
  let code;
  do {
    code = Array.from({ length: 6 }, () => ROOM_CHARS[rand(ROOM_CHARS.length)]).join("");
  } while (rooms.has(code));
  return code;
};

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const newBoard = () => shuffle(Array.from({ length: 25 }, (_, i) => i + 1));

// Tokens are only ever stored hashed, so a leaked rooms.json can't be replayed.
const newToken = () => crypto.randomBytes(24).toString("hex");
const hashToken = t => crypto.createHash("sha256").update(String(t)).digest("hex");
const tokenMatches = (stored, presented) => {
  if (!stored || !presented) return false;
  const a = Buffer.from(stored, "hex");
  const b = Buffer.from(hashToken(presented), "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const findSlot = (room, token) => {
  let hit = -1;
  for (let i = 0; i < 2; i++) if (tokenMatches(room.tokens[i], token)) hit = i;
  return hit;
};

// Strip control, zero-width and bidi-override characters; collapse whitespace.
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
function clean(value, max) {
  const s = String(value ?? "").normalize("NFC").replace(INVISIBLE, " ").replace(/\s+/g, " ").trim();
  return Array.from(s).slice(0, max).join("").trim();
}

/* ---- tiny sliding-window counters keyed by IP ---- */
const buckets = new Map();
function hit(kind, ip, { max, window }) {
  const key = kind + "|" + ip;
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now - b.start > window) { b = { start: now, count: 0 }; buckets.set(key, b); }
  b.count++;
  return b.count <= max;
}
const blocked = (kind, ip, { max, window }) => {
  const b = buckets.get(kind + "|" + ip);
  return !!b && Date.now() - b.start <= window && b.count >= max;
};

function clientIp(req) {
  const xff = String(req.headers["x-forwarded-for"] || "")
    .split(",").map(s => s.trim()).filter(Boolean);
  if (PROXY_HOPS > 0 && xff.length) return xff[Math.max(0, xff.length - PROXY_HOPS)];
  return req.socket.remoteAddress || "unknown";
}

const connsPerIp = new Map();

/* ------------------------------ express ------------------------------ */
const rooms = new Map();
const app = express();
app.disable("x-powered-by");

app.use((req, res, next) => {
  const host = String(req.headers.host || "");
  const hostOk = /^[a-z0-9.\-]+(:\d+)?$/i.test(host);
  const connect = ["'self'", ...(hostOk ? [`wss://${host}`, `ws://${host}`] : [])].join(" ");

  res.setHeader("Content-Security-Policy", [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self' data:",
    `connect-src ${connect}`,
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'"
  ].join("; "));
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  if (req.headers["x-forwarded-proto"] === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

app.use((req, res, next) =>
  req.method === "GET" || req.method === "HEAD" ? next() : res.status(405).set("Allow", "GET, HEAD").end()
);

app.get("/healthz", (_req, res) => res.set("Cache-Control", "no-store").json({ ok: true }));

// Only the public/ folder is served — never the project root (server.js, rooms.json).
app.use(express.static(PUBLIC_DIR, { dotfiles: "ignore", index: "index.html", fallthrough: true }));
app.use((_req, res) => res.status(404).type("text/plain").send("Not found"));

const server = http.createServer(app);

/* --------------------------- origin / abuse guard -------------------- */
function originAllowed(req) {
  const origin = String(req.headers.origin || "").toLowerCase();
  if (!origin) return false;                       // browsers always send one
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  try { return new URL(origin).host === String(req.headers.host || "").toLowerCase(); }
  catch { return false; }
}

const wss = new WebSocket.Server({
  server,
  path: "/ws",
  maxPayload: 2048,
  perMessageDeflate: false,
  verifyClient: ({ req }, done) => {
    if (!originAllowed(req)) return done(false, 403, "Forbidden origin");
    const ip = clientIp(req);
    if ((connsPerIp.get(ip) || 0) >= MAX_CONN_PER_IP) return done(false, 429, "Too many connections");
    done(true);
  }
});

/* --------------------------- disk persistence ------------------------ */
let saveTimer = null;
let writing = false;
let dirty = false;

function snapshot() {
  const out = {};
  for (const [code, r] of rooms) {
    out[code] = {
      code: r.code, boards: r.boards, tokens: r.tokens, names: r.names, cut: r.cut,
      turn: r.turn, starter: r.starter, started: r.started, lines: r.lines, words: r.words,
      wins: r.wins, chat: r.chat, finished: r.finished, winner: r.winner,
      emptiedAt: r.emptiedAt, event: r.event
    };
  }
  return JSON.stringify(out);
}

function flush(sync) {
  const data = snapshot();
  const tmp = STATE_FILE + ".tmp";
  try {
    if (sync) {
      fs.writeFileSync(tmp, data, { mode: 0o600 });
      fs.renameSync(tmp, STATE_FILE);
      return;
    }
  } catch { return; }
  writing = true;
  fs.writeFile(tmp, data, { mode: 0o600 }, err => {
    if (err) { writing = false; return; }
    fs.rename(tmp, STATE_FILE, () => {
      writing = false;
      if (dirty) { dirty = false; flush(false); }
    });
  });
}

function saveState() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (writing) { dirty = true; return; }
    flush(false);
  }, SAVE_DEBOUNCE);
}

function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return;
    const data = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    for (const [code, r] of Object.entries(data)) {
      if (!r || typeof r !== "object") continue;
      const isPerm = b => Array.isArray(b) && b.length === 25 &&
        b.slice().sort((x, y) => x - y).every((v, i) => v === i + 1);
      const valid =
        /^[A-Z0-9]{6}$/.test(code) &&
        Array.isArray(r.boards) && r.boards.length === 2 && r.boards.every(isPerm) &&
        Array.isArray(r.tokens) && r.tokens.length === 2;
      if (!valid) continue;
      // Never trust the snapshot's shape: a damaged file must not crash clients.
      r.code = code;
      r.connected = [null, null];
      r.names = Array.isArray(r.names) && r.names.length === 2
        ? r.names.map((n, i) => clean(n, NAME_LEN) || `Player ${i + 1}`)
        : ["Player 1", "Player 2"];
      r.cut = Array.isArray(r.cut)
        ? [...new Set(r.cut.filter(n => Number.isInteger(n) && n >= 1 && n <= 25))] : [];
      r.turn = r.turn === 1 ? 1 : 0;
      r.starter = r.starter === 1 ? 1 : 0;
      r.started = !!r.started;
      r.finished = !!r.finished;
      r.winner = r.finished && (r.winner === 0 || r.winner === 1) ? r.winner : null;
      r.wins = Array.isArray(r.wins) && r.wins.length === 2
        ? r.wins.map(w => (Number.isInteger(w) && w > 0 ? w : 0)) : [0, 0];
      r.chat = Array.isArray(r.chat)
        ? r.chat.filter(m => m && (m.from === 0 || m.from === 1))
          .map(m => ({ from: m.from, text: clean(m.text, CHAT_LEN), ts: Number(m.ts) || 0 }))
          .filter(m => m.text).slice(-CHAT_MAX)
        : [];
      r.lastChat = [0, 0];
      r.event = r.event && Number.isInteger(r.event.seq)
        ? r.event : { seq: 0, n: null, by: null, gained: [0, 0] };
      recompute(r);
      // Older snapshots stored raw tokens; hashing them keeps existing sessions valid.
      r.tokens = r.tokens.map(t => (t && t.length !== 64 ? hashToken(t) : t));
      // Otherwise a restored room with nobody in it would never expire.
      r.emptiedAt = r.emptiedAt || Date.now();
      rooms.set(code, r);
    }
    if (rooms.size) console.log(`Restored ${rooms.size} room(s).`);
  } catch (e) { console.warn("loadState:", e.message); }
}

/* ------------------------------- room -------------------------------- */
function makeRoom() {
  const code = roomCode();
  const room = {
    code,
    boards: [newBoard(), newBoard()],
    connected: [null, null],
    tokens: [null, null],
    names: ["Player 1", "Player 2"],
    cut: [],
    turn: 0,
    starter: 0,
    started: false,
    lines: [0, 0],
    words: [[], []],
    wins: [0, 0],
    chat: [],
    lastChat: [0, 0],
    finished: false,
    winner: null,
    emptiedAt: null,
    event: { seq: 0, n: null, by: null, gained: [0, 0] }
  };
  rooms.set(code, room);
  return room;
}

function calculateLines(board, cutSet) {
  let count = 0;
  for (let r = 0; r < 5; r++)
    if ([0, 1, 2, 3, 4].every(c => cutSet.has(board[r * 5 + c]))) count++;
  for (let c = 0; c < 5; c++)
    if ([0, 1, 2, 3, 4].every(r => cutSet.has(board[r * 5 + c]))) count++;
  if ([0, 1, 2, 3, 4].every(i => cutSet.has(board[i * 5 + i]))) count++;
  if ([0, 1, 2, 3, 4].every(i => cutSet.has(board[i * 5 + (4 - i)]))) count++;
  return count;
}
const getBingoProgress = lc => ["B", "I", "N", "G", "O"].slice(0, Math.min(5, lc));

function recompute(room) {
  const cutSet = new Set(room.cut);
  const before = room.lines.slice();
  room.lines = room.boards.map(b => calculateLines(b, cutSet));
  room.words = room.lines.map(getBingoProgress);
  return before;
}

// Opponent's board is withheld until the round ends. Tokens are never sent.
function publicState(room, viewer) {
  return {
    type: "state",
    room: room.code,
    boards: room.boards.map((b, i) => (room.finished || i === viewer) ? b : null),
    event: room.event,
    names: room.names,
    cut: room.cut,
    turn: room.turn,
    started: room.started,
    lines: room.lines,
    words: room.words,
    wins: room.wins,
    chat: room.chat,
    finished: room.finished,
    winner: room.winner,
    playersConnected: room.connected.map(Boolean)
  };
}

const send = (ws, p) => { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(p)); };
const broadcast = room => room.connected.forEach((ws, i) => send(ws, publicState(room, i)));
const error = (ws, message) => send(ws, { type: "error", message });

/* --------------------------- ws connection --------------------------- */
const VALID_TYPES = new Set(["create", "join", "rejoin", "call", "restart", "chat"]);

wss.on("connection", (ws, req) => {
  const ip = clientIp(req);
  connsPerIp.set(ip, (connsPerIp.get(ip) || 0) + 1);

  ws.on("error", () => { });
  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });

  let room = null;
  let player = null;

  ws.on("message", (raw, isBinary) => {
    if (isBinary) return;
    if (!rateOk(ws)) {
      if (ws.msgCount > MSG_LIMIT * 3) return ws.terminate();   // persistent flooder
      return error(ws, "Too many messages. Slow down.");
    }

    let msg;
    try { msg = JSON.parse(raw.toString()); }
    catch { return error(ws, "Invalid message."); }
    if (!msg || typeof msg !== "object" || !VALID_TYPES.has(msg.type)) return error(ws, "Unknown message type.");

    /* -------- create -------- */
    if (msg.type === "create") {
      if (room) return error(ws, "You are already in a room.");
      if (rooms.size >= MAX_ROOMS) return error(ws, "Server is full. Try again later.");
      if (!hit("create", ip, CREATE_LIMIT)) return error(ws, "Too many games created. Try again later.");
      const name = clean(msg.name, NAME_LEN);
      if (!name) return error(ws, "Your name is required.");

      room = makeRoom();
      player = 0;
      const token = newToken();
      room.connected[0] = ws;
      room.tokens[0] = hashToken(token);
      room.names[0] = name;
      send(ws, { type: "joined", player, code: room.code, token });
      broadcast(room);
      saveState();
      return;
    }

    /* -------- join -------- */
    if (msg.type === "join") {
      if (room) return error(ws, "You are already in a room.");
      if (blocked("guess", ip, GUESS_LIMIT)) return error(ws, "Too many attempts. Try again later.");
      const code = String(msg.code || "").trim().toUpperCase().slice(0, 6);
      const found = rooms.get(code);
      // One generic message for "no such room" and "room full" so codes can't be probed.
      if (!found) { hit("guess", ip, GUESS_LIMIT); return error(ws, "Room not found. Check the code."); }
      const slot = found.tokens[0] === null ? 0 : found.tokens[1] === null ? 1 : -1;
      if (slot === -1 || found.connected[slot]) { hit("guess", ip, GUESS_LIMIT); return error(ws, "Room not found. Check the code."); }
      const name = clean(msg.name, NAME_LEN);
      if (!name) return error(ws, "Your name is required.");

      room = found;
      player = slot;
      const token = newToken();
      room.connected[slot] = ws;
      room.tokens[slot] = hashToken(token);
      room.names[slot] = name;
      room.emptiedAt = null;
      send(ws, { type: "joined", player, code: room.code, token });
      broadcast(room);
      saveState();
      return;
    }

    /* -------- rejoin -------- */
    if (msg.type === "rejoin") {
      if (room) return error(ws, "You are already in a room.");
      if (blocked("guess", ip, GUESS_LIMIT)) return error(ws, "Too many attempts. Try again later.");
      const code = String(msg.code || "").trim().toUpperCase().slice(0, 6);
      const token = String(msg.token || "").slice(0, 128);
      const found = rooms.get(code);
      const slot = found ? findSlot(found, token) : -1;
      if (slot === -1) { hit("guess", ip, GUESS_LIMIT); return error(ws, "Session expired."); }

      const old = found.connected[slot];
      if (old && old !== ws) { try { old.close(); } catch { } }

      room = found;
      player = slot;
      room.connected[slot] = ws;
      room.emptiedAt = null;
      const name = clean(msg.name, NAME_LEN);
      if (name) room.names[slot] = name;

      send(ws, { type: "joined", player, code: room.code, token, resumed: true });
      broadcast(room);
      saveState();
      return;
    }

    if (!room || player === null) return error(ws, "Create or join a room first.");

    /* -------- chat -------- */
    if (msg.type === "chat") {
      if (!(room.connected[0] && room.connected[1])) return;
      const now = Date.now();
      if (now - room.lastChat[player] < CHAT_COOLDOWN) return;

      const text = clean(msg.text, CHAT_LEN);
      if (!text) return;
      room.lastChat[player] = now;

      room.chat.push({ from: player, text, ts: now });
      if (room.chat.length > CHAT_MAX) room.chat.shift();

      room.connected.forEach(w => send(w, { type: "chat", from: player, text, ts: now }));
      return;
    }

    /* -------- call -------- */
    if (msg.type === "call") {
      if (room.finished) return error(ws, "The game is over.");
      if (!(room.connected[0] && room.connected[1])) return error(ws, "Wait for your friend to join.");
      if (room.turn !== player) return error(ws, "It is not your turn.");

      const n = msg.number;
      if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 25) return error(ws, "Choose a number from 1 to 25.");
      if (room.cut.includes(n)) return error(ws, "That number has already been cut.");

      room.cut.push(n);
      const before = recompute(room);
      room.event = { seq: room.event.seq + 1, n, by: player, gained: room.lines.map((l, i) => l - before[i]) };
      room.started = true;

      if (room.lines[0] >= 5 || room.lines[1] >= 5) {
        room.finished = true;
        room.winner = room.lines[player] >= 5 ? player : 1 - player;
        room.wins[room.winner] += 1;
      } else {
        room.turn = 1 - player;
      }
      broadcast(room);
      saveState();
      return;
    }

    /* -------- restart -------- */
    if (msg.type === "restart") {
      // Without this check either player could wipe a game in progress.
      if (!room.finished) return;   // both players pressing at once: the second press is a no-op
      if (!(room.connected[0] && room.connected[1])) return error(ws, "Wait for your friend to join.");
      room.boards = [newBoard(), newBoard()];
      room.cut = [];
      room.lines = [0, 0];
      room.words = [[], []];
      room.finished = false;
      room.winner = null;
      room.started = false;
      room.starter = 1 - room.starter;
      room.turn = room.starter;
      room.event = { seq: room.event.seq + 1, n: null, by: null, gained: [0, 0] };
      broadcast(room);
      saveState();
      return;
    }
  });

  ws.on("close", () => {
    const left = (connsPerIp.get(ip) || 1) - 1;
    if (left <= 0) connsPerIp.delete(ip); else connsPerIp.set(ip, left);

    if (!room || player === null) return;
    if (room.connected[player] === ws) room.connected[player] = null;
    if (!room.connected[0] && !room.connected[1]) room.emptiedAt = Date.now();
    broadcast(room);
  });
});

/* --------------------------- housekeeping ---------------------------- */
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (!room.connected[0] && !room.connected[1] && room.emptiedAt && now - room.emptiedAt > ROOM_TTL) {
      rooms.delete(code);
    }
  }
  for (const [key, b] of buckets) {
    if (now - b.start > 15 * 60 * 1000) buckets.delete(key);
  }
}, 60_000).unref();

setInterval(() => saveState(), SAVE_EVERY).unref();

setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30_000).unref();

const shutdown = () => { try { flush(true); } catch { } process.exit(0); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("unhandledRejection", e => console.warn("unhandledRejection:", e && e.message));
process.on("uncaughtException", e => { console.error("uncaughtException:", e); shutdown(); });

// Disable Nagle's algorithm so small WebSocket frames aren't delayed.
server.on("connection", socket => socket.setNoDelay(true));

// Render's load balancer idles at 60s; keep ours longer to avoid sporadic 502s.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

// Must run after every helper above is initialised (recompute uses getBingoProgress).
loadState();

server.listen(PORT, "0.0.0.0", () => {
  console.log(`BINGO server listening on port ${PORT}`);
});