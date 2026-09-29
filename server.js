const path = require("path");
const http = require("http");
const fs = require("fs");
const crypto = require("crypto");
const express = require("express");
const WebSocket = require("ws");

const app = express();
app.use(express.static(path.join(__dirname, "public")));
app.get("/healthz", (_req, res) => res.json({ ok: true }));

const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: "/ws", maxPayload: 2048 });
const rooms = new Map();

const PORT = process.env.PORT || 10000;
const ROOM_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ROOM_TTL = 30 * 60 * 1000;
const MAX_ROOMS = 5000;
const MSG_LIMIT = 40;
const MSG_WINDOW = 5000;
const CHAT_COOLDOWN = 600;
const CHAT_MAX = 100;    // how many messages the room keeps
const CHAT_LEN = 80;     // max message length
const STATE_FILE = path.join(__dirname, "rooms.json");
const SAVE_EVERY = 30_000;

/* ------------------------------ helpers ------------------------------ */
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
    code = Array.from({ length: 6 }, () =>
      ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)]
    ).join("");
  } while (rooms.has(code));
  return code;
};

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const newBoard = () => shuffle(Array.from({ length: 25 }, (_, i) => i + 1));
const newToken = () => crypto.randomBytes(18).toString("hex");

/* --------------------------- disk persistence ------------------------ */
function saveState() {
  try {
    const out = {};
    for (const [code, room] of rooms) out[code] = { ...room, connected: [null, null] };
    fs.writeFileSync(STATE_FILE, JSON.stringify(out));
  } catch {}
}
function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return;
    const data = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    for (const [code, room] of Object.entries(data)) {
      room.connected = [null, null];
      room.wins = Array.isArray(room.wins) ? room.wins : [0, 0];
      room.lastChat = Array.isArray(room.lastChat) ? room.lastChat : [0, 0];
      room.chat = Array.isArray(room.chat) ? room.chat : [];
      rooms.set(code, room);
    }
    if (rooms.size) console.log(`Restored ${rooms.size} room(s).`);
  } catch (e) { console.warn("loadState:", e.message); }
}
loadState();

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
    chat: [],                 // [{ from, text, ts }]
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

wss.on("connection", ws => {
  ws.on("error", () => {});
  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });

  let room = null;
  let player = null;

  ws.on("message", raw => {
    if (!rateOk(ws)) return error(ws, "Too many messages. Slow down.");

    let msg;
    try { msg = JSON.parse(raw.toString()); }
    catch { return error(ws, "Invalid message."); }
    if (!msg || !VALID_TYPES.has(msg.type)) return error(ws, "Unknown message type.");

    /* -------- create -------- */
    if (msg.type === "create") {
      if (room) return error(ws, "You are already in a room.");
      if (rooms.size >= MAX_ROOMS) return error(ws, "Server is full. Try again later.");
      const name = String(msg.name || "").trim();
      if (!name) return error(ws, "Your name is required.");
      room = makeRoom();
      player = 0;
      room.connected[0] = ws;
      room.tokens[0] = newToken();
      room.names[0] = name.slice(0, 20);
      send(ws, { type: "joined", player, code: room.code, token: room.tokens[0] });
      broadcast(room);
      saveState();
      return;
    }

    /* -------- join -------- */
    if (msg.type === "join") {
      if (room) return error(ws, "You are already in a room.");
      const code = String(msg.code || "").trim().toUpperCase();
      const found = rooms.get(code);
      if (!found) return error(ws, "Room not found. Check the code.");
      const slot = found.tokens[0] === null ? 0
                 : found.tokens[1] === null ? 1
                 : -1;
      if (slot === -1) return error(ws, "That room is full.");
      if (found.connected[slot]) return error(ws, "That seat is in use.");
      const name = String(msg.name || "").trim();
      if (!name) return error(ws, "Your name is required.");
      room = found;
      player = slot;
      room.connected[slot] = ws;
      room.tokens[slot] = newToken();
      room.names[slot] = name.slice(0, 20);
      room.emptiedAt = null;
      send(ws, { type: "joined", player, code: room.code, token: room.tokens[slot] });
      broadcast(room);
      saveState();
      return;
    }

    /* -------- rejoin -------- */
    if (msg.type === "rejoin") {
      if (room) return error(ws, "You are already in a room.");
      const code = String(msg.code || "").trim().toUpperCase();
      const token = String(msg.token || "");
      const found = rooms.get(code);
      if (!found || !token) return error(ws, "Session expired.");
      const slot = found.tokens.indexOf(token);
      if (slot === -1) return error(ws, "Session expired.");

      const old = found.connected[slot];
      if (old && old !== ws) { try { old.close(); } catch {} }

      room = found;
      player = slot;
      room.connected[slot] = ws;
      room.emptiedAt = null;
      const name = String(msg.name || "").trim();
      if (name) room.names[slot] = name.slice(0, 20);

      send(ws, { type: "joined", player, code: room.code, token, resumed: true });
      broadcast(room);
      return;
    }

    if (!room || player === null) return error(ws, "Create or join a room first.");

    /* -------- chat -------- */
    if (msg.type === "chat") {
      if (!(room.connected[0] && room.connected[1])) return;
      const now = Date.now();
      if (now - room.lastChat[player] < CHAT_COOLDOWN) return;
      room.lastChat[player] = now;

      const text = String(msg.text || "").slice(0, CHAT_LEN).trim();
      if (!text) return;

      const entry = { from: player, text, ts: now };
      room.chat.push(entry);
      if (room.chat.length > CHAT_MAX) room.chat.shift();

      room.connected.forEach(w =>
        send(w, { type: "chat", from: player, text, ts: now })
      );
      saveState();
      return;
    }

    /* -------- call -------- */
    if (msg.type === "call") {
      if (room.finished) return error(ws, "The game is over.");
      if (!(room.connected[0] && room.connected[1])) return error(ws, "Wait for your friend to join.");
      if (room.turn !== player) return error(ws, "It is not your turn.");

      const n = Number(msg.number);
      if (!Number.isInteger(n) || n < 1 || n > 25) return error(ws, "Choose a number from your own board.");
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
      // Note: chat persists across rounds.
      broadcast(room);
      saveState();
      return;
    }
  });

  ws.on("close", () => {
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
}, 60_000);

setInterval(saveState, SAVE_EVERY);

setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30_000);

const shutdown = () => { saveState(); process.exit(0); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

// Disable Nagle's algorithm — small WebSocket frames otherwise get held up
// to 40ms by the kernel waiting to coalesce. Measurable win on every tap.
server.on("connection", socket => socket.setNoDelay(true));

server.listen(PORT, "0.0.0.0", () => {
  console.log(`BINGO server listening on port ${PORT}`);
});