'use strict';
/*
 * 이미지게임 채팅방 - Cloudflare Workers + Durable Objects 버전
 * 방 하나당 Durable Object 하나(idFromName(code))가 상태를 보관합니다.
 * 게임 로직과 API 계약은 기존 server.js(Node 버전)와 동일합니다.
 */

const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // 6시간 동안 활동 없으면 방 삭제
const MAX_PLAYERS = 30;
const MAX_MESSAGES = 400;
const MAX_BODY_BYTES = 16384;
const REGISTRY_NAME = '__registry__';

const AVATARS = ['rabbit', 'dog', 'wolf', 'tiger', 'fox'];
const AVATAR_NAMES = { rabbit: '토끼', dog: '강아지', wolf: '늑대', tiger: '백호', fox: '여우' };

/* ---------------- 유틸 ---------------- */
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function randomInt(max) {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % max;
}
function makeCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 6 }, () => chars[randomInt(chars.length)]).join('');
}
function makeToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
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
function jsonResponse(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
async function readJsonBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw httpError(413, '요청이 너무 커요.');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw httpError(400, '잘못된 요청 형식이에요.');
  }
}

/* ---------------- 방/게임 로직 (server.js와 동일, Map 대신 plain object) ---------------- */
function newRoom(code) {
  return {
    code,
    createdAt: Date.now(),
    lastActivity: Date.now(),
    version: 1,
    phase: 'lobby', // lobby | question | select | chat
    round: 0,
    cycle: 0,
    hostId: null,
    players: {}, // id -> player
    order: [],
    askedIds: [],
    currentAskerId: null,
    question: null,
    votes: {}, // voterId -> { targetId, completed }
    result: null,
    messages: [],
    typing: {}, // playerId -> expiresAt
    nextPlayerId: 1,
    nextMessageId: 1,
    deleted: false,
  };
}
function touch(room) {
  room.version += 1;
  room.lastActivity = Date.now();
}
function addMessage(room, type, text, player, extra) {
  const msg = {
    id: room.nextMessageId++,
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
  return Object.values(room.players).sort((a, b) => a.joinedAt - b.joinedAt);
}
function orderText(room) {
  return room.order
    .map((id, i) => {
      const p = room.players[id];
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
  for (const p of Object.values(room.players)) {
    if (!owners[p.avatar]) owners[p.avatar] = p.nickname;
  }
  return owners;
}
function checkAvatarAvailable(room, avatar, selfId) {
  if (!AVATARS.includes(avatar)) throw httpError(400, '플레이어 말을 골라 주세요.');
  const owners = Object.values(room.players).filter((p) => p.avatar === avatar && p.id !== selfId);
  if (owners.length === 0) return false; // 중복 아님
  const used = new Set(Object.values(room.players).map((p) => p.avatar));
  if (used.size >= AVATARS.length) return true; // 다섯 말 모두 사용 중이면 중복 허용
  throw httpError(409, `${AVATAR_NAMES[avatar]} 말은 이미 ${owners[0].nickname}님이 골랐어요. 다른 말을 골라 주세요.`);
}
function addPlayer(room, nickname, avatar) {
  nickname = cleanText(nickname, 12);
  if (!nickname) throw httpError(400, '닉네임을 입력해 주세요.');
  if (Object.keys(room.players).length >= MAX_PLAYERS) throw httpError(409, '방이 가득 찼어요.');
  const dupName = Object.values(room.players).some(
    (p) => p.nickname.toLowerCase() === nickname.toLowerCase()
  );
  if (dupName) throw httpError(409, '이미 같은 닉네임이 있어요. 다른 닉네임을 써 주세요.');
  const duplicate = checkAvatarAvailable(room, avatar, null);
  const player = {
    id: room.nextPlayerId++,
    nickname,
    avatar,
    duplicate,
    token: makeToken(),
    joinedAt: Date.now(),
    lastChatAt: 0,
  };
  room.players[player.id] = player;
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
    (id) => room.players[id] && id !== room.currentAskerId && !room.askedIds.includes(id)
  );
}
function startGame(room) {
  if (Object.keys(room.players).length < 2) throw httpError(409, '최소 2명이 모이면 시작할 수 있어요.');
  room.cycle = 1;
  room.round = 1;
  room.order = shuffle(playerList(room).map((p) => p.id));
  room.askedIds = [];
  room.currentAskerId = room.order[0];
  room.phase = 'question';
  room.question = null;
  room.votes = {};
  room.result = null;
  const asker = room.players[room.currentAskerId];
  announceOrder(room, '🎮 게임 시작! 질문 순서는 랜덤으로 정해졌어요.');
  addMessage(room, 'system', `🎤 첫 질문자는 ${asker.nickname}님이에요. 질문을 던져 주세요!`);
  touch(room);
}
function nextAsker(room) {
  const prevAskerId = room.currentAskerId;
  const remaining = remainingIds(room);
  room.round += 1;
  room.question = null;
  room.votes = {};
  room.result = null;
  room.phase = 'question';
  if (remaining.length === 0) {
    // 새 바퀴: 다시 랜덤, 직전 마지막 질문자가 바로 첫 질문자가 되지 않게
    room.cycle += 1;
    const order = shuffle(playerList(room).map((p) => p.id));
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
  const asker = room.players[room.currentAskerId];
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
  for (const [voterId, vote] of Object.entries(room.votes)) {
    const voter = room.players[voterId];
    const target = room.players[vote.targetId];
    if (!voter || !target) continue;
    counts[target.id] = (counts[target.id] || 0) + 1;
    detail.push({ voterId: Number(voterId), voter: voter.nickname, targetId: target.id, target: target.nickname });
  }
  const max = Math.max(0, ...Object.values(counts));
  const winners = Object.keys(counts)
    .filter((id) => counts[id] === max)
    .map((id) => Number(id));
  room.result = { counts, winners, detail, question: room.question ? room.question.text : '' };
  room.phase = 'chat';
  const winnerNames = winners.map((id) => room.players[id].nickname).join(', ');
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
  delete room.players[player.id];
  delete room.votes[player.id];
  delete room.typing[player.id];
  room.order = room.order.filter((id) => id !== player.id);
  room.askedIds = room.askedIds.filter((id) => id !== player.id);
  addMessage(room, 'system', `${player.nickname}님이 나갔어요.`);
  if (Object.keys(room.players).length === 0) {
    room.deleted = true;
    return;
  }
  if (wasHost) {
    room.hostId = playerList(room)[0].id;
    addMessage(room, 'system', `👑 ${room.players[room.hostId].nickname}님이 새 방장이 됐어요.`);
  }
  if (room.phase !== 'lobby' && Object.keys(room.players).length < 2) {
    room.phase = 'lobby';
    room.currentAskerId = null;
    room.question = null;
    room.votes = {};
    room.result = null;
    addMessage(room, 'system', '인원이 부족해서 대기실로 돌아왔어요. 최소 2명이 모이면 다시 시작할 수 있어요.');
  } else if (wasAsker && (room.phase === 'question' || room.phase === 'select')) {
    // 질문자가 나가면 이번 라운드를 건너뛰고 다음 질문자로
    room.question = null;
    room.votes = {};
    room.result = null;
    const remaining = remainingIds(room);
    if (remaining.length === 0) {
      room.currentAskerId = null;
      nextAsker(room);
      return;
    }
    room.phase = 'question';
    room.currentAskerId = remaining[0];
    addMessage(room, 'system', `🎤 이번 질문자는 ${room.players[room.currentAskerId].nickname}님이에요.`);
  } else if (room.phase === 'select') {
    maybeReveal(room);
  }
  touch(room);
}
function maybeReveal(room) {
  if (room.phase !== 'select') return;
  const all = playerList(room);
  const done = all.every((p) => {
    const v = room.votes[p.id];
    return v && v.completed;
  });
  if (done && all.length > 0) revealResult(room);
}

/* ---------------- 상태 뷰 ---------------- */
function stateView(room, me) {
  // 만료된 입력 중 정리
  const now = Date.now();
  let typingChanged = false;
  for (const [pid, exp] of Object.entries(room.typing)) {
    if (exp < now) {
      delete room.typing[pid];
      typingChanged = true;
    }
  }
  if (typingChanged) room.version += 1;

  const players = playerList(room).map((p) => {
    const v = room.votes[p.id];
    return {
      id: p.id,
      nickname: p.nickname,
      avatar: p.avatar,
      duplicate: p.duplicate,
      isHost: p.id === room.hostId,
      isMe: !!(me && p.id === me.id),
      completed: !!(v && v.completed),
      typing: Object.prototype.hasOwnProperty.call(room.typing, p.id),
    };
  });
  const myVote = me ? room.votes[me.id] : null;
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
      .filter((id) => room.players[id])
      .map((id) => ({
        id,
        nickname: room.players[id].nickname,
        avatar: room.players[id].avatar,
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
      room.votes = {};
      room.result = null;
      if (!room.askedIds.includes(me.id)) room.askedIds.push(me.id);
      room.phase = 'select';
      addMessage(room, 'question', text, me);
      touch(room);
      break;
    }
    case 'vote': {
      if (room.phase !== 'select') throw httpError(409, '지금은 선택 시간이 아니에요.');
      const target = room.players[Number(body.targetId)];
      if (!target) throw httpError(400, '선택할 사람을 골라 주세요.');
      const prev = room.votes[me.id];
      if (prev && prev.completed) throw httpError(409, '이미 선택을 완료했어요.');
      room.votes[me.id] = { targetId: target.id, completed: false };
      touch(room);
      break;
    }
    case 'complete': {
      if (room.phase !== 'select') throw httpError(409, '지금은 선택 시간이 아니에요.');
      const vote = room.votes[me.id];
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
      delete room.typing[me.id];
      addMessage(room, 'chat', text, me);
      touch(room);
      break;
    }
    case 'typing': {
      const isTyping = !!body.isTyping;
      const had = Object.prototype.hasOwnProperty.call(room.typing, me.id);
      if (isTyping) room.typing[me.id] = Date.now() + 3500;
      else delete room.typing[me.id];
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
function authPlayer(room, playerId, token) {
  const p = room.players[Number(playerId)];
  if (!p || !token || p.token !== token) {
    throw httpError(401, '입장 정보가 만료됐어요. 다시 입장해 주세요.');
  }
  return p;
}

/* ---------------- Durable Object ---------------- */
export class GameRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.room = null; // 방 인스턴스일 때
    this.registry = null; // 레지스트리 인스턴스일 때 { code: expiresAt }
    this.loaded = false;
    this.persistedActivity = 0;
  }

  async ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    this.room = (await this.state.storage.get('room')) || null;
    this.registry = (await this.state.storage.get('registry')) || null;
    if (this.room) this.persistedActivity = this.room.lastActivity;
  }

  async persistRoom() {
    if (!this.room) return;
    await this.state.storage.put('room', this.room);
    this.persistedActivity = this.room.lastActivity;
    await this.state.storage.setAlarm(this.room.lastActivity + ROOM_TTL_MS);
  }

  async persistRegistry() {
    if (!this.registry) return;
    await this.state.storage.put('registry', this.registry);
    const expiries = Object.values(this.registry);
    if (expiries.length > 0) {
      await this.state.storage.setAlarm(Math.min(...expiries));
    } else {
      await this.state.storage.deleteAlarm();
    }
  }

  async clearRoom() {
    const code = this.room ? this.room.code : null;
    this.room = null;
    await this.state.storage.deleteAll();
    await this.state.storage.deleteAlarm();
    if (code) this.unregister(code);
  }

  unregister(code) {
    // /health의 방 개수 표시용 레지스트리에서 제거 (실패해도 게임에는 영향 없음)
    try {
      const stub = this.env.ROOMS.get(this.env.ROOMS.idFromName(REGISTRY_NAME));
      this.state.waitUntil(
        stub
          .fetch('https://do/__unregister', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code }),
          })
          .catch(() => {})
      );
    } catch {
      /* 무시 */
    }
  }

  isExpired() {
    return this.room && Date.now() - this.room.lastActivity > ROOM_TTL_MS;
  }

  async alarm() {
    await this.ensureLoaded();
    if (this.registry) {
      const now = Date.now();
      let changed = false;
      for (const [code, expiresAt] of Object.entries(this.registry)) {
        if (expiresAt <= now) {
          delete this.registry[code];
          changed = true;
        }
      }
      if (changed) await this.persistRegistry();
      else if (Object.keys(this.registry).length > 0) await this.persistRegistry();
      return;
    }
    if (this.room) {
      if (this.isExpired() || Object.keys(this.room.players).length === 0) {
        await this.clearRoom();
      } else {
        // 폴링 등으로 메모리상 활동 시각이 갱신됐으면 만료를 뒤로 미룸
        await this.persistRoom();
      }
    }
  }

  async fetch(request) {
    await this.ensureLoaded();
    const url = new URL(request.url);
    const kind = url.pathname.replace(/^\/+/, '');
    try {
      /* ----- 레지스트리 전용 (health 방 개수) ----- */
      if (kind === '__register' || kind === '__unregister' || kind === '__count') {
        if (!this.registry) this.registry = {};
        if (kind === '__count') {
          const now = Date.now();
          let changed = false;
          for (const [code, expiresAt] of Object.entries(this.registry)) {
            if (expiresAt <= now) {
              delete this.registry[code];
              changed = true;
            }
          }
          if (changed) await this.persistRegistry();
          return jsonResponse(200, { ok: true, rooms: Object.keys(this.registry).length });
        }
        const body = await readJsonBody(request);
        if (kind === '__register') {
          this.registry[body.code] = Date.now() + ROOM_TTL_MS;
        } else {
          delete this.registry[body.code];
        }
        await this.persistRegistry();
        return jsonResponse(200, { ok: true });
      }

      /* ----- 방 생성 (워커가 코드 충돌 시 재생성) ----- */
      if (kind === '__init') {
        if (this.room && !this.isExpired()) {
          return jsonResponse(409, { error: '이미 사용 중인 코드예요.', codeTaken: true });
        }
        if (this.room) await this.clearRoom();
        const body = await readJsonBody(request);
        const room = newRoom(body.code);
        this.room = room;
        try {
          const me = addPlayer(room, body.nickname, body.avatar);
          await this.persistRoom();
          return jsonResponse(200, {
            code: room.code,
            playerId: me.id,
            token: me.token,
            state: stateView(room, me),
          });
        } catch (e) {
          this.room = null;
          await this.state.storage.deleteAll();
          throw e;
        }
      }

      /* ----- 기존 방 요청 ----- */
      if (this.room && this.isExpired()) await this.clearRoom();
      const room = this.room;
      if (!room) throw httpError(404, '초대코드에 맞는 방이 없어요. 코드를 다시 확인해 주세요.');

      if (kind === 'preview') {
        const owners = avatarOwners(room);
        return jsonResponse(200, {
          code: room.code,
          phase: room.phase,
          playerCount: Object.keys(room.players).length,
          owners,
          allTaken: Object.keys(owners).length >= AVATARS.length,
        });
      }
      if (kind === 'join') {
        const body = await readJsonBody(request);
        const me = addPlayer(room, body.nickname, body.avatar);
        await this.persistRoom();
        return jsonResponse(200, {
          code: room.code,
          playerId: me.id,
          token: me.token,
          state: stateView(room, me),
        });
      }
      if (kind === 'state') {
        const me = authPlayer(room, url.searchParams.get('playerId'), url.searchParams.get('token'));
        room.lastActivity = Date.now();
        const known = Number(url.searchParams.get('v') || 0);
        const versionBefore = room.version;
        // 입력 중 만료 정리 후 버전 비교
        const view = stateView(room, me);
        // 폴링마다 저장하지 않도록, 버전이 바뀌었거나 활동 시각이 1분 이상 오래됐을 때만 저장
        if (view.version !== versionBefore || room.lastActivity - this.persistedActivity > 60000) {
          await this.persistRoom();
        }
        if (known === view.version) {
          return jsonResponse(200, { unchanged: true, version: view.version });
        }
        return jsonResponse(200, { state: view });
      }
      if (kind === 'action') {
        const body = await readJsonBody(request);
        const me = authPlayer(room, body.playerId, body.token);
        const versionBefore = room.version;
        handleAction(room, me, body);
        if (room.deleted) {
          const response = jsonResponse(200, { ok: true, left: true, state: null });
          await this.clearRoom();
          return response;
        }
        const stillThere = room.players[me.id];
        const view = stillThere ? stateView(room, me) : null;
        // 입력 중 신호처럼 버전이 안 바뀐 요청은 저장 생략 (활동 시각은 메모리에만)
        if (room.version !== versionBefore || (view && view.version !== versionBefore)) {
          await this.persistRoom();
        }
        return jsonResponse(200, {
          ok: true,
          left: !stillThere,
          state: view,
        });
      }
      throw httpError(404, '없는 주소예요.');
    } catch (e) {
      return jsonResponse(e.status || 500, { error: e.message || '서버 오류가 났어요.' });
    }
  }
}

/* ---------------- 워커 (라우팅 + rate limit) ---------------- */
const rateBuckets = new Map(); // ip -> {count, resetAt} (isolate 단위 best-effort)
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  let b = rateBuckets.get(key);
  if (!b || b.resetAt < now) {
    b = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, b);
    if (rateBuckets.size > 10000) {
      for (const [k, v] of rateBuckets.entries()) {
        if (v.resetAt < now) rateBuckets.delete(k);
      }
    }
  }
  b.count += 1;
  return b.count <= limit;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    try {
      if (pathname === '/health' || pathname === '/healthz') {
        const stub = env.ROOMS.get(env.ROOMS.idFromName(REGISTRY_NAME));
        return stub.fetch('https://do/__count');
      }

      if (pathname === '/api/rooms' && request.method === 'POST') {
        if (!rateLimit('create:' + ip, 30, 60000)) {
          throw httpError(429, '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
        }
        const body = await readJsonBody(request);
        for (let attempt = 0; attempt < 10; attempt++) {
          const code = makeCode();
          const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
          const res = await stub.fetch('https://do/__init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code, nickname: body.nickname, avatar: body.avatar }),
          });
          const data = await res.json().catch(() => ({}));
          if (data.codeTaken) continue; // 코드 충돌: 재생성
          if (res.ok) {
            const registry = env.ROOMS.get(env.ROOMS.idFromName(REGISTRY_NAME));
            ctx.waitUntil(
              registry
                .fetch('https://do/__register', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ code }),
                })
                .catch(() => {})
            );
          }
          return jsonResponse(res.status, data);
        }
        throw httpError(500, '방 코드를 만들지 못했어요. 다시 시도해 주세요.');
      }

      const m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{6})\/(preview|join|state|action)$/);
      if (m) {
        const code = m[1].toUpperCase();
        const kind = m[2];
        const methodOk =
          (kind === 'preview' && request.method === 'GET') ||
          (kind === 'state' && request.method === 'GET') ||
          (kind === 'join' && request.method === 'POST') ||
          (kind === 'action' && request.method === 'POST');
        if (!methodOk) throw httpError(405, '지원하지 않는 요청이에요.');
        if (kind === 'join' && !rateLimit('join:' + ip, 60, 60000)) {
          throw httpError(429, '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
        }
        if (kind === 'action' && !rateLimit('action:' + ip, 600, 60000)) {
          throw httpError(429, '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
        }
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const init = { method: request.method };
        if (request.method === 'POST') {
          const text = await request.text();
          if (text.length > MAX_BODY_BYTES) throw httpError(413, '요청이 너무 커요.');
          init.headers = { 'Content-Type': 'application/json' };
          init.body = text;
        }
        return stub.fetch(`https://do/${kind}${url.search}`, init);
      }

      if (pathname.startsWith('/api/')) throw httpError(404, '없는 주소예요.');

      // 정적 파일 (public/)
      return env.ASSETS.fetch(request);
    } catch (e) {
      return jsonResponse(e.status || 500, { error: e.message || '서버 오류가 났어요.' });
    }
  },
};
