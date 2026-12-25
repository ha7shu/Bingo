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

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "")
  .split(",").map(s => s.trim().toLowerCase()).filter(Boolean);

const PROXY_HOPS = Math.max(0, Number(process.env.PROXY_HOPS) || 0);

const ROOM_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ROOM_TTL = 30 * 60 * 1000;
const ROOM_MAX_IDLE = 24 * 60 * 60 * 1000;
const MAX_ROOMS = 5000;

const MSG_LIMIT = 40;
const MSG_WINDOW = 5000;
const CHAT_COOLDOWN = 600;
const CHAT_MAX = 100;
const CHAT_LEN = 80;
const TYPING_COOLDOWN = 400;
const NAME_LEN = 20;

const MAX_CONN_PER_IP = 8;
const CREATE_LIMIT = { max: 10, window: 10 * 60 * 1000 };
const GUESS_LIMIT = { max: 20, window: 10 * 60 * 1000 };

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

const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
function clean(value, max) {
  const s = String(value ?? "").normalize("NFC").replace(INVISIBLE, " ").replace(/\s+/g, " ").trim();
  return Array.from(s).slice(0, max).join("").trim();
}

const buckets = new Map();
const MAX_BUCKETS = 10_000;
function pruneBuckets(now) {
  for (const [key, b] of buckets) {
    if (now - b.start > 15 * 60 * 1000) buckets.delete(key);
  }
  if (buckets.size >= MAX_BUCKETS) {
    let drop = buckets.size - MAX_BUCKETS + 1;
    for (const key of buckets.keys()) {
      buckets.delete(key);
      if (--drop <= 0) break;
    }
  }
}
function hit(kind, ip, { max, window }) {
  const key = kind + "|" + ip;
  const now = Date.now();
  let b = buckets.get(key);
  if (!b && buckets.size >= MAX_BUCKETS) pruneBuckets(now);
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
  const hostOk = /^(?:[a-z0-9.\-]+|\[[0-9a-f:]+\])(:\d+)?$/i.test(host);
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

app.use(express.static(PUBLIC_DIR, {
  dotfiles: "ignore",
  index: "index.html",
  fallthrough: true,
  setHeaders: (res, file) =>
    res.setHeader("Cache-Control", file.endsWith(".html") ? "no-cache" : "public, max-age=300")
}));
app.use((_req, res) => res.status(404).type("text/plain").send("Not found"));

const server = http.createServer(app);

/* --------------------------- origin / abuse guard -------------------- */
function originAllowed(req) {
  const origin = String(req.headers.origin || "").toLowerCase();
  if (!origin) return false;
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
      left: r.left, emptiedAt: r.emptiedAt, lastActiveAt: r.lastActiveAt, event: r.event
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
    if (err) {
      writing = false;
      dirty = true;
      console.warn("saveState write:", err.message);
      return;
    }
    fs.rename(tmp, STATE_FILE, renameErr => {
      writing = false;
      if (renameErr) {
        dirty = true;
        console.warn("saveState rename:", renameErr.message);
        fs.unlink(tmp, () => { });
        return;
      }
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
        Array.isArray(r.tokens) && r.tokens.length === 2 &&
        r.tokens.every(t => t === null || typeof t === "string");
      if (!valid) continue;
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
      // A finished room may legitimately have no winner (a draw) — keep null.
      r.winner = r.finished && (r.winner === 0 || r.winner === 1) ? r.winner : null;
      r.rematch = [false, false];
      r.left = Array.isArray(r.left) && r.left.length === 2
        ? r.left.map(Boolean) : [false, false];
      r.wins = Array.isArray(r.wins) && r.wins.length === 2
        ? r.wins.map(w => (Number.isInteger(w) && w > 0 ? w : 0)) : [0, 0];
      r.chat = Array.isArray(r.chat)
        ? r.chat.filter(m => m && (m.from === 0 || m.from === 1))
          .map(m => ({ from: m.from, text: clean(m.text, CHAT_LEN), ts: Number(m.ts) || 0 }))
          .filter(m => m.text).slice(-CHAT_MAX)
        : [];
      r.lastChat = [0, 0];
      r.lastTyping = [0, 0];
      r.event = r.event && Number.isInteger(r.event.seq)
        ? { seq: r.event.seq, n: r.event.n ?? null, by: r.event.by ?? null }
        : { seq: 0, n: null, by: null };
      recompute(r);
      r.tokens = r.tokens.map(t => (t && t.length !== 64 ? hashToken(t) : t));
      const now = Date.now();
      r.emptiedAt = r.emptiedAt || now;
      r.lastActiveAt = Number(r.lastActiveAt) || now;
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
    lastTyping: [0, 0],
    finished: false,
    winner: null,
    rematch: [false, false],
    left: [false, false],
    emptiedAt: null,
    lastActiveAt: Date.now(),
    event: { seq: 0, n: null, by: null }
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
  room.lines = room.boards.map(b => calculateLines(b, cutSet));
  room.words = room.lines.map(getBingoProgress);
}

function publicState(room, viewer, full) {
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
    ...(full ? { chat: room.chat } : {}),
    finished: room.finished,
    winner: room.winner,
    rematch: room.rematch,
    left: room.left,
    open: room.tokens[0] === null || room.tokens[1] === null,
    playersConnected: room.connected.map(Boolean)
  };
}

const send = (ws, p) => {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try { ws.send(JSON.stringify(p)); } catch { }
};
// `full` also ships the chat history; only needed on join / rejoin. Every
// normal call broadcast stays small (chat used to add up to ~10 KB per move).
const broadcast = (room, full = false) =>
  room.connected.forEach((ws, i) => {
    if (ws && ws.readyState === WebSocket.OPEN) send(ws, publicState(room, i, full));
  });
const error = (ws, message) => send(ws, { type: "error", message });

/* --------------------------- ws connection --------------------------- */
const VALID_TYPES = new Set(["create", "join", "rejoin", "call", "restart", "chat", "typing", "leave", "ping"]);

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
      if (ws.msgCount > MSG_LIMIT * 3) return ws.terminate();
      return error(ws, "Too many messages. Slow down.");
    }

    let msg;
    try { msg = JSON.parse(raw.toString()); }
    catch { return error(ws, "Invalid message."); }
    if (!msg || typeof msg !== "object" || !VALID_TYPES.has(msg.type)) return error(ws, "Unknown message type.");

    /* -------- ping (client liveness check) -------- */
    if (msg.type === "ping") return send(ws, { type: "pong" });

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
      broadcast(room, true);
      saveState();
      return;
    }

    /* -------- join -------- */
    if (msg.type === "join") {
      if (room) return error(ws, "You are already in a room.");
      if (blocked("guess", ip, GUESS_LIMIT)) return error(ws, "Too many attempts. Try again later.");
      const code = String(msg.code || "").trim().toUpperCase().slice(0, 6);
      if (!/^[A-Z0-9]{6}$/.test(code)) return error(ws, "Enter a valid 6-character game code.");
      const found = rooms.get(code);
      if (!found) { hit("guess", ip, GUESS_LIMIT); return error(ws, "Room not found. Check the code."); }
      if (found.left[0] || found.left[1]) { hit("guess", ip, GUESS_LIMIT); return error(ws, "That game has already ended."); }
      const slot = found.tokens[0] === null ? 0 : found.tokens[1] === null ? 1 : -1;
      if (slot === -1 || found.connected[slot]) { hit("guess", ip, GUESS_LIMIT); return error(ws, "This room is already full."); }
      const name = clean(msg.name, NAME_LEN);
      if (!name) return error(ws, "Your name is required.");

      room = found;
      player = slot;
      const token = newToken();
      room.connected[slot] = ws;
      room.tokens[slot] = hashToken(token);
      room.names[slot] = name;
      room.emptiedAt = null;
      room.lastActiveAt = Date.now();
      send(ws, { type: "joined", player, code: room.code, token });
      broadcast(room, true);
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
      if (slot === -1 || found.left[slot]) { hit("guess", ip, GUESS_LIMIT); return error(ws, "Session expired."); }

      const old = found.connected[slot];
      if (old && old !== ws) {
        send(old, { type: "replaced" });
        try { old.close(4000, "Replaced"); } catch { }
      }

      room = found;
      player = slot;
      room.connected[slot] = ws;
      room.emptiedAt = null;
      room.lastActiveAt = Date.now();
      const name = clean(msg.name, NAME_LEN);
      if (name) room.names[slot] = name;

      send(ws, { type: "joined", player, code: room.code, token, resumed: true });
      broadcast(room, true);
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
      room.lastActiveAt = now;

      room.chat.push({ from: player, text, ts: now });
      if (room.chat.length > CHAT_MAX) room.chat.shift();

      room.connected.forEach(w => send(w, { type: "chat", from: player, text, ts: now }));
      saveState();
      return;
    }

    /* -------- typing -------- */
    if (msg.type === "typing") {
      if (!(room.connected[0] && room.connected[1])) return;
      const active = !!msg.active;
      const now = Date.now();
      if (active && now - room.lastTyping[player] < TYPING_COOLDOWN) return;
      room.lastTyping[player] = now;
      send(room.connected[1 - player], { type: "typing", from: player, active });
      return;
    }

    /* -------- leave -------- */
    if (msg.type === "leave") {
      if (room.connected[player] === ws) room.connected[player] = null;
      room.rematch[player] = false;
      room.left[player] = true;
      const code = room.code;
      const leavingRoom = room;
      room = null;
      player = null;
      const isOpen = leavingRoom.tokens[0] === null || leavingRoom.tokens[1] === null;
      if ((leavingRoom.left[0] && leavingRoom.left[1]) || isOpen) {
        rooms.delete(code);
      } else {
        if (!leavingRoom.connected[0] && !leavingRoom.connected[1]) leavingRoom.emptiedAt = Date.now();
        broadcast(leavingRoom);
      }
      saveState();
      return;
    }

    /* -------- call -------- */
    if (msg.type === "call") {
      if (room.left[0] || room.left[1]) return error(ws, "Your friend left the game.");
      if (room.finished) return error(ws, "The game is over.");
      if (!(room.connected[0] && room.connected[1])) return error(ws, "Wait for your friend to join.");
      if (room.turn !== player) return error(ws, "It is not your turn.");

      const n = msg.number;
      if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 25) return error(ws, "Choose a number from 1 to 25.");
      if (room.cut.includes(n)) return error(ws, "That number has already been cut.");

      room.cut.push(n);
      recompute(room);
      room.event = { seq: room.event.seq + 1, n, by: player };
      room.started = true;
      room.lastActiveAt = Date.now();

      const p0Won = room.lines[0] >= 5;
      const p1Won = room.lines[1] >= 5;

      if (p0Won || p1Won) {
        room.finished = true;
        if (p0Won && p1Won) {
          // Both sheets crossed the fifth line on the same call — draw.
          room.winner = null;
          // No wins increment for a draw.
        } else {
          room.winner = p0Won ? 0 : 1;
          room.wins[room.winner] += 1;
        }
      } else {
        room.turn = 1 - player;
      }

      broadcast(room);
      saveState();
      return;
    }

    /* -------- restart -------- */
    if (msg.type === "restart") {
      if (!room.finished) return;
      if (room.left[0] || room.left[1]) return error(ws, "Your friend left the game.");
      if (!(room.connected[0] && room.connected[1])) return error(ws, "Wait for your friend to join.");
      room.rematch[player] = true;
      room.lastActiveAt = Date.now();
      if (!(room.rematch[0] && room.rematch[1])) {
        broadcast(room);
        return;
      }
      room.boards = [newBoard(), newBoard()];
      room.cut = [];
      room.lines = [0, 0];
      room.words = [[], []];
      room.finished = false;
      room.winner = null;
      room.rematch = [false, false];
      room.started = false;
      room.starter = 1 - room.starter;
      room.turn = room.starter;
      room.event = { seq: room.event.seq + 1, n: null, by: null };
      broadcast(room);
      saveState();
      return;
    }
  });

  ws.on("close", () => {
    const left = (connsPerIp.get(ip) || 1) - 1;
    if (left <= 0) connsPerIp.delete(ip); else connsPerIp.set(ip, left);

    if (!room || player === null) return;
    if (room.connected[player] !== ws) return;
    room.connected[player] = null;
    room.rematch[player] = false;
    if (!room.connected[0] && !room.connected[1]) {
      room.emptiedAt = Date.now();
      saveState();
    }
    broadcast(room);
  });
});

/* --------------------------- housekeeping ---------------------------- */
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const bothAway = !room.connected[0] && !room.connected[1] && room.emptiedAt && now - room.emptiedAt > ROOM_TTL;
    const stale = room.lastActiveAt && now - room.lastActiveAt > ROOM_MAX_IDLE;
    if (bothAway || stale) {
      room.connected.forEach(w => { if (w) try { w.close(1000, "Room expired"); } catch { } });
      rooms.delete(code);
    }
  }
  pruneBuckets(now);
}, 60_000).unref();

setInterval(() => saveState(), SAVE_EVERY).unref();

setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 15_000).unref();

const shutdown = () => {
  clearTimeout(saveTimer);
  try { flush(true); } catch { }
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("unhandledRejection", e => console.warn("unhandledRejection:", e && e.message));
process.on("uncaughtException", e => { console.error("uncaughtException:", e); shutdown(); });

server.on("connection", socket => socket.setNoDelay(true));

server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

loadState();

server.listen(PORT, "0.0.0.0", () => {
  console.log(`BINGO server listening on port ${PORT}`);
});