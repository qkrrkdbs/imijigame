'use strict';
/*
 * 이미지게임 채팅방 - 외부 호스팅 버전
 * 의존성 없는 Node.js 내장 http 서버. 방 데이터는 서버 메모리에만 보관됩니다.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // 6시간 동안 활동 없으면 방 삭제
const MAX_PLAYERS = 30;
const MAX_MESSAGES = 400;

const AVATARS = ['rabbit', 'dog', 'wolf', 'tiger', 'fox'];
const AVATAR_NAMES = { rabbit: '토끼', dog: '강아지', wolf: '늑대', tiger: '백호', fox: '여우' };

const rooms = new Map(); // code -> room
let nextPlayerId = 1;
let nextMessageId = 1;

/* ---------------- 유틸 ---------------- */
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function makeCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms.has(code));
  return code;
}
function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/\s+/g, ' ').trim().slice(0, max);
}
function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

/* ---------------- 방/게임 로직 ---------------- */
function createRoom() {
  const room = {
    code: makeCode(),
    createdAt: Date.now(),
    lastActivity: Date.now(),
    version: 1,
    phase: 'lobby', // lobby | question | select | chat
    round: 0,
    cycle: 0,
    hostId: null,
    players: new Map(),
    order: [],
    askedIds: [],
    currentAskerId: null,
    question: null,
    votes: new Map(), // voterId -> { targetId, completed }
    result: null,
    messages: [],
    typing: new Map(), // playerId -> expiresAt
  };
  rooms.set(room.code, room);
  return room;
}
function touch(room) {
  room.version += 1;
  room.lastActivity = Date.now();
}
function addMessage(room, type, text, player, extra) {
  const msg = {
    id: nextMessageId++,
    type,
    text,
    playerId: player ? player.id : null,
    nickname: player ? player.nickname : null,
    avatar: player ? player.avatar : null,
    ts: Date.now(),
    ...(extra || {}),
  };
  room.messages.push(msg);
  if (room.messages.length > MAX_MESSAGES) {
    room.messages.splice(0, room.messages.length - MAX_MESSAGES);
  }
  return msg;
}
function playerList(room) {
  return [...room.players.values()].sort((a, b) => a.joinedAt - b.joinedAt);
}
function orderText(room) {
  return room.order
    .map((id, i) => {
      const p = room.players.get(id);
      if (!p) return null;
      const mark = id === room.currentAskerId ? ' 🎤' : room.askedIds.includes(id) ? ' ✓' : '';
      return `${i + 1}. ${p.nickname}${mark}`;
    })
    .filter(Boolean)
    .join(' → ');
}
function announceOrder(room, prefix) {
  addMessage(room, 'system', `${prefix}\n🎲 질문 순서 (${room.cycle}바퀴): ${orderText(room)}`);
}
function avatarOwners(room) {
  const owners = {};
  for (const p of room.players.values()) {
    if (!owners[p.avatar]) owners[p.avatar] = p.nickname;
  }
  return owners;
}
function checkAvatarAvailable(room, avatar, selfId) {
  if (!AVATARS.includes(avatar)) throw httpError(400, '플레이어 말을 골라 주세요.');
  const owners = [...room.players.values()].filter((p) => p.avatar === avatar && p.id !== selfId);
  if (owners.length === 0) return false; // 중복 아님
  const used = new Set([...room.players.values()].map((p) => p.avatar));
  if (used.size >= AVATARS.length) return true; // 다섯 말 모두 사용 중이면 중복 허용
  throw httpError(409, `${AVATAR_NAMES[avatar]} 말은 이미 ${owners[0].nickname}님이 골랐어요. 다른 말을 골라 주세요.`);
}
function addPlayer(room, nickname, avatar) {
  nickname = cleanText(nickname, 12);
  if (!nickname) throw httpError(400, '닉네임을 입력해 주세요.');
  if (room.players.size >= MAX_PLAYERS) throw httpError(409, '방이 가득 찼어요.');
  const dupName = [...room.players.values()].some(
    (p) => p.nickname.toLowerCase() === nickname.toLowerCase()
  );
  if (dupName) throw httpError(409, '이미 같은 닉네임이 있어요. 다른 닉네임을 써 주세요.');
  const duplicate = checkAvatarAvailable(room, avatar, null);
  const player = {
    id: nextPlayerId++,
    nickname,
    avatar,
    duplicate,
    token: crypto.randomBytes(24).toString('hex'),
    joinedAt: Date.now(),
    lastChatAt: 0,
  };
  room.players.set(player.id, player);
  if (!room.hostId) room.hostId = player.id;
  if (room.phase !== 'lobby') {
    // 중간 입장: 남은 순서의 랜덤 위치에 삽입
    const remainingIdx = room.order
      .map((id, i) => i)
      .filter((i) => room.order[i] !== room.currentAskerId && !room.askedIds.includes(room.order[i]));
    if (remainingIdx.length === 0) {
      room.order.push(player.id);
    } else {
      const pos = remainingIdx[Math.floor(Math.random() * remainingIdx.length)];
      room.order.splice(pos, 0, player.id);
    }
    addMessage(room, 'system', `${nickname}님이 중간에 입장했어요.`);
    announceOrder(room, '질문 순서가 업데이트됐어요.');
  } else {
    addMessage(room, 'system', `${nickname}님이 입장했어요. (${AVATAR_NAMES[avatar]})`);
  }
  touch(room);
  return player;
}
function remainingIds(room) {
  return room.order.filter(
    (id) => room.players.has(id) && id !== room.currentAskerId && !room.askedIds.includes(id)
  );
}
function startGame(room) {
  if (room.players.size < 2) throw httpError(409, '최소 2명이 모이면 시작할 수 있어요.');
  room.cycle = 1;
  room.round = 1;
  room.order = shuffle(playerList(room).map((p) => p.id));
  room.askedIds = [];
  room.currentAskerId = room.order[0];
  room.phase = 'question';
  room.question = null;
  room.votes.clear();
  room.result = null;
  const asker = room.players.get(room.currentAskerId);
  announceOrder(room, '🎮 게임 시작! 질문 순서는 랜덤으로 정해졌어요.');
  addMessage(room, 'system', `🎤 첫 질문자는 ${asker.nickname}님이에요. 질문을 던져 주세요!`);
  touch(room);
}
function nextAsker(room) {
  const prevAskerId = room.currentAskerId;
  const remaining = remainingIds(room);
  room.round += 1;
  room.question = null;
  room.votes.clear();
  room.result = null;
  room.phase = 'question';
  if (remaining.length === 0) {
    // 새 바퀴: 다시 랜덤, 직전 마지막 질문자가 바로 첫 질문자가 되지 않게
    room.cycle += 1;
    let order = shuffle(playerList(room).map((p) => p.id));
    if (order.length > 1 && order[0] === prevAskerId) {
      [order[0], order[1]] = [order[1], order[0]];
    }
    room.order = order;
    room.askedIds = [];
    room.currentAskerId = order[0];
    announceOrder(room, `🔄 ${room.cycle}바퀴 시작! 새 질문 순서를 랜덤으로 정했어요.`);
  } else {
    // 현재 순서에서 다음 남은 사람
    const curIdx = room.order.indexOf(prevAskerId);
    let next = room.order.slice(curIdx + 1).find((id) => remaining.includes(id));
    if (!next) next = remaining[0];
    room.currentAskerId = next;
  }
  const asker = room.players.get(room.currentAskerId);
  addMessage(room, 'system', `🎤 이번 질문자는 ${asker.nickname}님이에요.`);
  touch(room);
}
function reshuffleOrder(room) {
  if (room.phase === 'lobby') throw httpError(409, '게임이 시작된 뒤에 순서를 바꿀 수 있어요.');
  const remaining = remainingIds(room);
  if (remaining.length < 2) throw httpError(409, '남은 사람이 2명 이상일 때 순서를 바꿀 수 있어요.');
  const shuffled = shuffle(remaining);
  let k = 0;
  room.order = room.order.map((id) => (remaining.includes(id) ? shuffled[k++] : id));
  announceOrder(room, '🔀 방장이 남은 질문 순서를 다시 랜덤으로 섞었어요.');
  touch(room);
}
function revealResult(room) {
  const counts = {};
  const detail = [];
  for (const [voterId, vote] of room.votes.entries()) {
    const voter = room.players.get(voterId);
    const target = room.players.get(vote.targetId);
    if (!voter || !target) continue;
    counts[target.id] = (counts[target.id] || 0) + 1;
    detail.push({ voterId, voter: voter.nickname, targetId: target.id, target: target.nickname });
  }
  const max = Math.max(0, ...Object.values(counts));
  const winners = Object.keys(counts)
    .filter((id) => counts[id] === max)
    .map((id) => Number(id));
  room.result = { counts, winners, detail, question: room.question ? room.question.text : '' };
  room.phase = 'chat';
  const winnerNames = winners.map((id) => room.players.get(id).nickname).join(', ');
  addMessage(
    room,
    'result',
    `결과 공개! 가장 많이 지목된 사람은 ${winnerNames}님 (${max}표) 🎉 이제 이유를 이야기해 보세요.`,
    null,
    { result: room.result }
  );
}
function removePlayer(room, player) {
  const wasAsker = room.currentAskerId === player.id;
  const wasHost = room.hostId === player.id;
  room.players.delete(player.id);
  room.votes.delete(player.id);
  room.typing.delete(player.id);
  room.order = room.order.filter((id) => id !== player.id);
  room.askedIds = room.askedIds.filter((id) => id !== player.id);
  addMessage(room, 'system', `${player.nickname}님이 나갔어요.`);
  if (room.players.size === 0) {
    rooms.delete(room.code);
    return;
  }
  if (wasHost) {
    room.hostId = playerList(room)[0].id;
    addMessage(room, 'system', `👑 ${room.players.get(room.hostId).nickname}님이 새 방장이 됐어요.`);
  }
  if (room.phase !== 'lobby' && room.players.size < 2) {
    room.phase = 'lobby';
    room.currentAskerId = null;
    room.question = null;
    room.votes.clear();
    room.result = null;
    addMessage(room, 'system', '인원이 부족해서 대기실로 돌아왔어요. 최소 2명이 모이면 다시 시작할 수 있어요.');
  } else if (wasAsker && (room.phase === 'question' || room.phase === 'select')) {
    // 질문자가 나가면 이번 라운드를 건너뛰고 다음 질문자로
    room.question = null;
    room.votes.clear();
    room.result = null;
    const remaining = remainingIds(room);
    if (remaining.length === 0) {
      room.currentAskerId = null;
      nextAsker(room);
      return;
    }
    room.phase = 'question';
    room.currentAskerId = remaining[0];
    addMessage(room, 'system', `🎤 이번 질문자는 ${room.players.get(room.currentAskerId).nickname}님이에요.`);
  } else if (room.phase === 'select') {
    maybeReveal(room);
  }
  touch(room);
}
function maybeReveal(room) {
  if (room.phase !== 'select') return;
  const all = playerList(room);
  const done = all.every((p) => {
    const v = room.votes.get(p.id);
    return v && v.completed;
  });
  if (done && all.length > 0) revealResult(room);
}

/* ---------------- 상태 뷰 ---------------- */
function stateView(room, me) {
  // 만료된 입력 중 정리
  const now = Date.now();
  let typingChanged = false;
  for (const [pid, exp] of room.typing.entries()) {
    if (exp < now) {
      room.typing.delete(pid);
      typingChanged = true;
    }
  }
  if (typingChanged) room.version += 1;

  const players = playerList(room).map((p) => {
    const v = room.votes.get(p.id);
    return {
      id: p.id,
      nickname: p.nickname,
      avatar: p.avatar,
      duplicate: p.duplicate,
      isHost: p.id === room.hostId,
      isMe: me && p.id === me.id,
      completed: !!(v && v.completed),
      typing: room.typing.has(p.id),
    };
  });
  const myVote = me ? room.votes.get(me.id) : null;
  return {
    code: room.code,
    version: room.version,
    phase: room.phase,
    round: room.round,
    cycle: room.cycle,
    hostId: room.hostId,
    meId: me ? me.id : null,
    isHost: !!(me && room.hostId === me.id),
    players,
    order: room.order
      .filter((id) => room.players.has(id))
      .map((id) => ({
        id,
        nickname: room.players.get(id).nickname,
        avatar: room.players.get(id).avatar,
        status: id === room.currentAskerId ? 'current' : room.askedIds.includes(id) ? 'done' : 'waiting',
      })),
    currentAskerId: room.currentAskerId,
    question: room.question,
    myVote: myVote ? { targetId: myVote.targetId, completed: myVote.completed } : null,
    completedCount: players.filter((p) => p.completed).length,
    result: room.phase === 'chat' ? room.result : null,
    typingNames: players.filter((p) => p.typing && !p.isMe).map((p) => p.nickname),
    messages: room.messages,
  };
}

/* ---------------- 액션 처리 ---------------- */
function handleAction(room, me, body) {
  const type = body.type;
  const isHost = room.hostId === me.id;
  switch (type) {
    case 'start': {
      if (!isHost) throw httpError(403, '게임 시작은 방장만 할 수 있어요.');
      if (room.phase !== 'lobby') throw httpError(409, '이미 게임이 진행 중이에요.');
      startGame(room);
      break;
    }
    case 'question': {
      if (room.phase !== 'question') throw httpError(409, '지금은 질문 시간이 아니에요.');
      if (room.currentAskerId !== me.id) throw httpError(403, '질문 차례인 사람만 질문할 수 있어요.');
      const text = cleanText(body.text, 120);
      if (!text) throw httpError(400, '질문을 입력해 주세요.');
      room.question = { text, askerId: me.id, round: room.round };
      room.votes.clear();
      room.result = null;
      if (!room.askedIds.includes(me.id)) room.askedIds.push(me.id);
      room.phase = 'select';
      addMessage(room, 'question', text, me);
      touch(room);
      break;
    }
    case 'vote': {
      if (room.phase !== 'select') throw httpError(409, '지금은 선택 시간이 아니에요.');
      const target = room.players.get(Number(body.targetId));
      if (!target) throw httpError(400, '선택할 사람을 골라 주세요.');
      const prev = room.votes.get(me.id);
      if (prev && prev.completed) throw httpError(409, '이미 선택을 완료했어요.');
      room.votes.set(me.id, { targetId: target.id, completed: false });
      touch(room);
      break;
    }
    case 'complete': {
      if (room.phase !== 'select') throw httpError(409, '지금은 선택 시간이 아니에요.');
      const vote = room.votes.get(me.id);
      if (!vote || !vote.targetId) throw httpError(400, '먼저 한 사람을 선택해 주세요.');
      vote.completed = true;
      maybeReveal(room);
      touch(room);
      break;
    }
    case 'chat': {
      if (room.phase === 'question') throw httpError(409, '질문 시간에는 채팅할 수 없어요.');
      const text = cleanText(body.text, 300);
      if (!text) throw httpError(400, '메시지를 입력해 주세요.');
      const now = Date.now();
      if (now - me.lastChatAt < 250) throw httpError(429, '너무 빠르게 보내고 있어요. 잠시만 기다려 주세요.');
      me.lastChatAt = now;
      room.typing.delete(me.id);
      addMessage(room, 'chat', text, me);
      touch(room);
      break;
    }
    case 'typing': {
      const isTyping = !!body.isTyping;
      const had = room.typing.has(me.id);
      if (isTyping) room.typing.set(me.id, Date.now() + 3500);
      else room.typing.delete(me.id);
      if (had !== isTyping) touch(room);
      else room.lastActivity = Date.now();
      break;
    }
    case 'next': {
      if (!isHost) throw httpError(403, '다음으로 넘기기는 방장만 할 수 있어요.');
      if (room.phase !== 'chat') throw httpError(409, '결과가 공개된 뒤에 다음으로 넘길 수 있어요.');
      nextAsker(room);
      break;
    }
    case 'reshuffle': {
      if (!isHost) throw httpError(403, '순서 바꾸기는 방장만 할 수 있어요.');
      reshuffleOrder(room);
      break;
    }
    case 'changeAvatar': {
      if (room.phase !== 'lobby') throw httpError(409, '게임 시작 전 대기실에서만 말을 바꿀 수 있어요.');
      const avatar = body.avatar;
      if (avatar === me.avatar) break;
      const duplicate = checkAvatarAvailable(room, avatar, me.id);
      me.avatar = avatar;
      me.duplicate = duplicate;
      addMessage(room, 'system', `${me.nickname}님이 ${AVATAR_NAMES[avatar]} 말로 바꿨어요.`);
      touch(room);
      break;
    }
    case 'leave': {
      removePlayer(room, me);
      break;
    }
    default:
      throw httpError(400, '알 수 없는 요청이에요.');
  }
}

/* ---------------- HTTP ---------------- */
const rateBuckets = new Map(); // ip -> {count, resetAt}
function rateLimit(ip, limit, windowMs) {
  const now = Date.now();
  let b = rateBuckets.get(ip);
  if (!b || b.resetAt < now) {
    b = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(ip, b);
  }
  b.count += 1;
  return b.count <= limit;
}
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 16384) {
        reject(httpError(413, '요청이 너무 커요.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(httpError(400, '잘못된 요청 형식이에요.'));
      }
    });
    req.on('error', reject);
  });
}
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};
function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      // SPA fallback
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
        if (e2) {
          res.writeHead(404);
          return res.end('Not found');
        }
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
        res.end(html);
      });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.png' ? 'public, max-age=86400' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
  });
}
function authPlayer(room, playerId, token) {
  const p = room.players.get(Number(playerId));
  if (!p || !token || p.token !== token) {
    throw httpError(401, '입장 정보가 만료됐어요. 다시 입장해 주세요.');
  }
  return p;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  try {
    if (pathname === '/health' || pathname === '/healthz') {
      return sendJson(res, 200, { ok: true, rooms: rooms.size });
    }
    if (pathname === '/api/rooms' && req.method === 'POST') {
      if (!rateLimit('create:' + ip, 30, 60000)) throw httpError(429, '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
      const body = await readBody(req);
      const room = createRoom();
      try {
        const me = addPlayer(room, body.nickname, body.avatar);
        return sendJson(res, 200, {
          code: room.code,
          playerId: me.id,
          token: me.token,
          state: stateView(room, me),
        });
      } catch (e) {
        rooms.delete(room.code);
        throw e;
      }
    }
    const m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{6})\/(preview|join|state|action)$/);
    if (m) {
      const code = m[1].toUpperCase();
      const kind = m[2];
      const room = rooms.get(code);
      if (!room) throw httpError(404, '초대코드에 맞는 방이 없어요. 코드를 다시 확인해 주세요.');
      if (kind === 'preview' && req.method === 'GET') {
        const owners = avatarOwners(room);
        return sendJson(res, 200, {
          code,
          phase: room.phase,
          playerCount: room.players.size,
          owners,
          allTaken: Object.keys(owners).length >= AVATARS.length,
        });
      }
      if (kind === 'join' && req.method === 'POST') {
        if (!rateLimit('join:' + ip, 60, 60000)) throw httpError(429, '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
        const body = await readBody(req);
        const me = addPlayer(room, body.nickname, body.avatar);
        return sendJson(res, 200, {
          code: room.code,
          playerId: me.id,
          token: me.token,
          state: stateView(room, me),
        });
      }
      if (kind === 'state' && req.method === 'GET') {
        const me = authPlayer(room, url.searchParams.get('playerId'), url.searchParams.get('token'));
        room.lastActivity = Date.now();
        const known = Number(url.searchParams.get('v') || 0);
        // 입력 중 만료 정리 후 버전 비교
        const view = stateView(room, me);
        if (known === view.version) {
          return sendJson(res, 200, { unchanged: true, version: view.version });
        }
        return sendJson(res, 200, { state: view });
      }
      if (kind === 'action' && req.method === 'POST') {
        if (!rateLimit('action:' + ip, 600, 60000)) throw httpError(429, '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
        const body = await readBody(req);
        const me = authPlayer(room, body.playerId, body.token);
        handleAction(room, me, body);
        const stillThere = room.players.get(me.id);
        return sendJson(res, 200, {
          ok: true,
          left: !stillThere,
          state: stillThere ? stateView(room, me) : null,
        });
      }
      throw httpError(405, '지원하지 않는 요청이에요.');
    }
    if (pathname.startsWith('/api/')) throw httpError(404, '없는 주소예요.');
    if (req.method !== 'GET') throw httpError(405, '지원하지 않는 요청이에요.');
    serveStatic(req, res, pathname);
  } catch (e) {
    sendJson(res, e.status || 500, { error: e.message || '서버 오류가 났어요.' });
  }
});

// 방 만료 정리
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (now - room.lastActivity > ROOM_TTL_MS || room.players.size === 0) {
      rooms.delete(code);
    }
  }
  for (const [key, b] of rateBuckets.entries()) {
    if (b.resetAt < now) rateBuckets.delete(key);
  }
}, 10 * 60 * 1000).unref();

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`이미지게임 채팅방 서버 실행 중: http://0.0.0.0:${PORT}`);
  });
}
module.exports = { server, rooms };
