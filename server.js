const path = require("path");
const http = require("http");
const crypto = require("crypto");
const express = require("express");
const WebSocket = require("ws");

const app = express();
app.use(express.static(path.join(__dirname, "public")));
app.get("/healthz", (_req, res) => res.json({ ok: true }));

const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: "/ws", maxPayload: 1024 });
const rooms = new Map();

const PORT = process.env.PORT || 10000;
const ROOM_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function roomCode() {
  let code;
  do {
    code = Array.from({length:6}, () =>
      ROOM_CHARS[Math.floor(Math.random()*ROOM_CHARS.length)]
    ).join("");
  } while (rooms.has(code));
  return code;
}

function shuffle(a) {
  for (let i=a.length-1;i>0;i--) {
    const j=Math.floor(Math.random()*(i+1));
    [a[i],a[j]]=[a[j],a[i]];
  }
  return a;
}

function newBoard() {
  return shuffle(Array.from({length:25},(_,i)=>i+1));
}

function makeRoom() {
  const code = roomCode();
  const room = {
    code,
    boards: [newBoard(), newBoard()],
    connected: [null, null],
    names: ["Player 1", "Player 2"],
    cut: [],
    turn: 0,
    lines: [0,0],
    words: [[],[]],
    finished: false,
    winner: null,
    event: {seq:0,n:null,by:null,gained:[0,0]}
  };
  rooms.set(code, room);
  return room;
}

function calculateLines(board, cutSet) {
  let count = 0;
  for (let r=0;r<5;r++) {
    if (Array.from({length:5},(_,c)=>board[r*5+c]).every(n=>cutSet.has(n))) count++;
  }
  for (let c=0;c<5;c++) {
    if (Array.from({length:5},(_,r)=>board[r*5+c]).every(n=>cutSet.has(n))) count++;
  }
  if ([0,1,2,3,4].every(i=>cutSet.has(board[i*5+i]))) count++;
  if ([0,1,2,3,4].every(i=>cutSet.has(board[i*5+(4-i)]))) count++;
  return count;
}

function getBingoProgress(lineCount) {
  const letters = ["B","I","N","G","O"];
  return letters.slice(0, Math.min(5, lineCount));
}

function publicState(room, viewer) {
  return {
    type:"state",
    room:room.code,
    // Opponent's board is never sent until the game ends (prevents cheating via devtools)
    boards:room.boards.map((b,i)=>(room.finished||i===viewer)?b:null),
    event:room.event,
    names:room.names,
    cut:room.cut,
    turn:room.turn,
    lines:room.lines,
    words:room.words,
    finished:room.finished,
    winner:room.winner,
    playersConnected:room.connected.map(Boolean)
  };
}

function send(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}
function broadcast(room) {
  room.connected.forEach((ws,i) => send(ws, publicState(room, i)));
}

function error(ws, message) {
  send(ws, {type:"error", message});
}

wss.on("connection", ws => {
  ws.on("error", () => {}); // a bad socket must never crash the process
  let room = null;
  let player = null;

  ws.on("message", raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); }
    catch { return error(ws,"Invalid message."); }

    if (msg.type === "create") {
      if (room) return error(ws,"You are already in a room.");
      const name = String(msg.name || "").trim();
      if (!name) return error(ws,"Your name is required.");
      room = makeRoom();
      player = 0;
      room.connected[0] = ws;
      room.names[0] = name.slice(0,20);
      send(ws, {type:"joined", player, code:room.code});
      broadcast(room);
      return;
    }

    if (msg.type === "join") {
      if (room) return error(ws,"You are already in a room.");
      const code = String(msg.code || "").trim().toUpperCase();
      const found = rooms.get(code);
      if (!found) return error(ws,"Room not found. Check the code.");
      const slot = found.connected[0] ? 1 : 0;
      if (found.connected[0] && found.connected[1]) return error(ws,"That room is full.");
      const name = String(msg.name || "").trim();
      if (!name) return error(ws,"Your name is required.");
      room = found;
      player = slot;
      room.connected[player] = ws;
      room.names[player] = name.slice(0,20);
      send(ws, {type:"joined", player, code:room.code});
      broadcast(room);
      return;
    }

    if (!room || player === null) return error(ws,"Create or join a room first.");

    if (msg.type === "call") {
      if (room.finished) return error(ws,"The game is over.");
      if (!(room.connected[0] && room.connected[1]))
        return error(ws,"Wait for your friend to join.");
      if (room.turn !== player) return error(ws,"It is not your turn.");

      const n = Number(msg.number);
      const board = room.boards[player];
      if (!Number.isInteger(n) || n < 1 || n > 25 || !board.includes(n))
        return error(ws,"Choose a number from your own board.");
      if (room.cut.includes(n)) return error(ws,"That number has already been cut.");

      room.cut.push(n);
      const cutSet = new Set(room.cut);
      const before = room.lines.slice();
      room.lines = room.boards.map(b => calculateLines(b, cutSet));
      room.words = room.lines.map(getBingoProgress);
      room.event = {seq:room.event.seq+1, n, by:player, gained:room.lines.map((l,i)=>l-before[i])};

      if (room.lines[0] >= 5 || room.lines[1] >= 5) {
        room.finished = true;
        room.winner = room.lines[player] >= 5 ? player : 1 - player;
      } else {
        room.turn = 1 - room.turn;
      }
      broadcast(room);
      return;
    }

    if (msg.type === "restart") {
      if (!(room.connected[0] && room.connected[1]))
        return error(ws,"Wait for your friend to join.");
      room.boards = [newBoard(), newBoard()];
      room.cut = [];
      room.turn = 0;
      room.lines = [0,0];
      room.words = [[],[]];
      room.finished = false;
      room.winner = null;
      room.event = {seq:room.event.seq+1, n:null, by:null, gained:[0,0]};
      broadcast(room);
      return;
    }
  });

  ws.on("close", () => {
    if (!room || player === null) return;
    if (room.connected[player] === ws) room.connected[player] = null;
    broadcast(room);
    if (!room.connected[0] && !room.connected[1]) {
      setTimeout(() => {
        const r = rooms.get(room.code);
        if (r && !r.connected[0] && !r.connected[1]) rooms.delete(room.code);
      }, 10 * 60 * 1000);
    }
  });
});

// Keep the process aware of stale sockets.
const heartbeat = setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);
wss.on("connection", ws => {
  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });
});
wss.on("close", () => clearInterval(heartbeat));

server.listen(PORT, "0.0.0.0", () => {
  console.log(`BINGO server listening on port ${PORT}`);
});
