'use strict';
const AVATARS = [
  { id: 'rabbit', name: '토끼', color: '#FF6FAE' },
  { id: 'dog', name: '강아지', color: '#22C55E' },
  { id: 'wolf', name: '늑대', color: '#2563EB' },
  { id: 'tiger', name: '백호', color: '#8B5CF6' },
  { id: 'fox', name: '여우', color: '#FF7A1A' },
];
const AVATAR_MAP = Object.fromEntries(AVATARS.map((a) => [a.id, a]));

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

let session = null; // {code, playerId, token}
let state = null;
let selectedAvatar = null;
let preview = null; // {owners, allTaken, playerCount}
let statusOpen = false;
let pollTimer = null;
let pendingChat = []; // 낙관적 채팅 {tempId, text, ts}
let localVoteTarget = null; // 낙관적 선택
let typingSentAt = 0;
let typingActive = false;
let lastRenderedVersion = -1;
let lastMessageCount = 0;

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { t.hidden = true; }, 2600);
}
async function api(path, options) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '요청에 실패했어요. 잠시 후 다시 시도해 주세요.');
  return data;
}
function ringHtml(avatarId, cls) {
  const a = AVATAR_MAP[avatarId] || AVATARS[0];
  return `<span class="ring ${cls || ''}" style="--c:${a.color}"><img src="/assets/${a.id}.png" alt="${a.name}"></span>`;
}
function fmtTime(ts) {
  const d = new Date(ts);
  let h = d.getHours();
  const ampm = h < 12 ? '오전' : '오후';
  h = h % 12 || 12;
  return `${ampm} ${h}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/* ---------------- 입장 화면 ---------------- */
function renderHero() {
  $('heroIcons').innerHTML = AVATARS.map(
    (a, i) =>
      `<span class="hero-icon" style="--c:${a.color};animation-delay:${(i * 0.45).toFixed(2)}s"><img src="/assets/${a.id}.png" alt="${a.name}"></span>`
  ).join('');
}
function renderPicker() {
  const owners = preview ? preview.owners : {};
  const allTaken = preview ? preview.allTaken : false;
  $('avatarPicker').innerHTML = AVATARS.map((a) => {
    const owner = owners[a.id];
    const taken = !!owner && !allTaken;
    const dup = !!owner && allTaken;
    return `<button type="button" class="avatar-option ${selectedAvatar === a.id ? 'selected' : ''} ${taken ? 'taken' : ''}"
      style="--c:${a.color}" data-avatar="${a.id}" ${taken ? 'disabled' : ''}>
      ${ringHtml(a.id)}
      <span class="name">${a.name}</span>
      <span class="owner">${owner ? esc(owner) + '님' : '비어 있음'}</span>
      ${dup ? '<span class="dup-badge">중복 가능</span>' : ''}
    </button>`;
  }).join('');
  document.querySelectorAll('#avatarPicker .avatar-option').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedAvatar = btn.dataset.avatar;
      renderPicker();
    });
  });
  if (selectedAvatar && owners[selectedAvatar] && !allTaken) {
    $('pickerHint').textContent = '이미 고른 말이에요. 비어 있는 다른 말을 골라 주세요.';
  } else if (allTaken) {
    $('pickerHint').textContent = '다섯 말을 모두 사용 중이라 중복으로 고를 수 있어요.';
  } else {
    $('pickerHint').textContent = '원하는 말을 하나 골라 주세요.';
  }
}
let previewTimer = null;
async function refreshPreview() {
  const code = $('codeInput').value.trim().toUpperCase();
  if (code.length !== 6) {
    preview = null;
    $('joinHint').textContent = '친구가 알려 준 6자리 코드를 입력하면, 이미 고른 말을 확인할 수 있어요.';
    renderPicker();
    return;
  }
  try {
    preview = await api(`/api/rooms/${encodeURIComponent(code)}/preview`);
    $('joinHint').textContent = `현재 ${preview.playerCount}명이 있어요. 비어 있는 말을 골라 입장해 주세요.`;
  } catch (e) {
    preview = null;
    $('joinHint').textContent = e.message;
  }
  renderPicker();
}
function nickname() {
  return $('nicknameInput').value.trim();
}
function validateEntry() {
  if (!nickname()) { toast('닉네임을 입력해 주세요.'); $('nicknameInput').focus(); return false; }
  if (!selectedAvatar) { toast('플레이어 말을 골라 주세요.'); return false; }
  return true;
}
async function enterRoom(data) {
  session = { code: data.code, playerId: data.playerId, token: data.token };
  localStorage.setItem('imageGameSession', JSON.stringify(session));
  state = data.state;
  showRoom();
}
async function createRoom() {
  if (!validateEntry()) return;
  $('createBtn').disabled = true;
  try {
    const data = await api('/api/rooms', {
      method: 'POST',
      body: JSON.stringify({ nickname: nickname(), avatar: selectedAvatar }),
    });
    await enterRoom(data);
    toast('방이 만들어졌어요! 초대코드를 친구들에게 알려 주세요.');
  } catch (e) {
    toast(e.message);
  } finally {
    $('createBtn').disabled = false;
  }
}
async function joinRoom() {
  if (!validateEntry()) return;
  const code = $('codeInput').value.trim().toUpperCase();
  if (code.length !== 6) { toast('초대코드 6자리를 입력해 주세요.'); $('codeInput').focus(); return; }
  $('joinBtn').disabled = true;
  try {
    const data = await api(`/api/rooms/${encodeURIComponent(code)}/join`, {
      method: 'POST',
      body: JSON.stringify({ nickname: nickname(), avatar: selectedAvatar }),
    });
    await enterRoom(data);
  } catch (e) {
    toast(e.message);
    refreshPreview();
  } finally {
    $('joinBtn').disabled = false;
  }
}

/* ---------------- 채팅방 ---------------- */
function showRoom() {
  $('homeView').hidden = true;
  $('roomView').hidden = false;
  lastRenderedVersion = -1;
  lastMessageCount = 0;
  renderState(true);
  startPolling();
}
function leaveToHome(message) {
  stopPolling();
  session = null;
  state = null;
  pendingChat = [];
  localStorage.removeItem('imageGameSession');
  $('roomView').hidden = true;
  $('homeView').hidden = false;
  preview = null;
  renderPicker();
  if (message) toast(message);
}
async function sendAction(type, payload, optimistic) {
  if (!session) return;
  if (optimistic) optimistic();
  try {
    const data = await api(`/api/rooms/${session.code}/action`, {
      method: 'POST',
      body: JSON.stringify({ playerId: session.playerId, token: session.token, type, ...payload }),
    });
    if (data.left) {
      leaveToHome('방에서 나왔어요.');
      return;
    }
    if (data.state) {
      state = data.state;
      renderState();
    }
  } catch (e) {
    toast(e.message);
    pollOnce(true);
    throw e;
  }
}
function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => pollOnce(false), 1000);
}
function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}
let polling = false;
async function pollOnce(force) {
  if (!session || polling) return;
  polling = true;
  try {
    const v = force || !state ? 0 : state.version;
    const data = await api(
      `/api/rooms/${session.code}/state?playerId=${session.playerId}&token=${encodeURIComponent(session.token)}&v=${v}`
    );
    if (data.state) {
      state = data.state;
      renderState();
    }
  } catch (e) {
    if (/만료|없어요/.test(e.message)) {
      leaveToHome('방이 종료됐거나 입장 정보가 만료됐어요.');
    }
  } finally {
    polling = false;
  }
}

function me() {
  return state ? state.players.find((p) => p.isMe) : null;
}
function playerById(id) {
  return state ? state.players.find((p) => p.id === id) : null;
}

function renderState(forceScroll) {
  if (!state) return;
  $('playerCount').textContent = `${state.players.length}명`;
  $('roomCode').textContent = state.code;
  renderStatus();
  renderHostActions();
  renderMessages(forceScroll);
  renderPanel();
  renderInputBar();
  const typing = state.typingNames || [];
  const line = $('typingLine');
  if (typing.length) {
    line.hidden = false;
    line.textContent = `${typing.join(', ')}님이 입력 중입니다…`;
  } else {
    line.hidden = true;
  }
  lastRenderedVersion = state.version;
}

function statusSummary() {
  const asker = playerById(state.currentAskerId);
  switch (state.phase) {
    case 'lobby':
      return {
        title: '친구들을 기다리는 중…',
        sub: `초대코드 ${state.code} · 현재 ${state.players.length}명${state.players.length < 2 ? ' · 최소 2명이 모이면 시작할 수 있어요' : ''}`,
        avatar: me() ? me().avatar : 'rabbit',
      };
    case 'question':
      return {
        title: `라운드 ${state.round} · 질문 시간!`,
        sub: asker ? `🎤 ${asker.nickname}님이 질문할 차례예요` : '',
        avatar: asker ? asker.avatar : 'rabbit',
      };
    case 'select':
      return {
        title: `라운드 ${state.round} · 선택 시간!`,
        sub: `${state.question ? state.question.text : ''} · 선택 완료 ${state.completedCount}/${state.players.length}명`,
        avatar: asker ? asker.avatar : 'rabbit',
      };
    case 'chat': {
      const winners = state.result
        ? state.result.winners.map((id) => (playerById(id) || {}).nickname).filter(Boolean).join(', ')
        : '';
      const max = state.result ? Math.max(0, ...Object.values(state.result.counts)) : 0;
      return {
        title: `라운드 ${state.round} · 채팅 시간!`,
        sub: winners ? `가장 많이 지목된 ${winners}님 (${max}표)` : '이유를 이야기해 보세요',
        avatar: state.result && state.result.winners[0] && playerById(state.result.winners[0])
          ? playerById(state.result.winners[0]).avatar : 'rabbit',
      };
    }
    default:
      return { title: '이미지 게임방', sub: '', avatar: 'rabbit' };
  }
}
function renderStatus() {
  const s = statusSummary();
  $('statusTitle').textContent = s.title;
  $('statusSub').textContent = s.sub;
  $('statusAvatar').innerHTML = ringHtml(s.avatar);
  $('statusToggle').setAttribute('aria-expanded', String(statusOpen));
  const detail = $('statusDetail');
  detail.hidden = !statusOpen;
  if (!statusOpen) return;
  let html = '';
  if (state.phase === 'lobby') {
    html += `<div>초대코드 <b>${esc(state.code)}</b>를 알려 주면 입장할 수 있어요.<br>현재 ${state.players.length}명: ${state.players.map((p) => esc(p.nickname)).join(', ')}</div>`;
    html += `<div style="margin-top:10px"><b>내 말 바꾸기</b><div class="change-avatar-row" id="changeAvatarRow"></div></div>`;
  } else {
    html += `<div>🎲 <b>질문 순서 ${state.cycle}바퀴</b> · ✓ 차례 끝남 · 🎤 지금 차례</div>`;
    html += `<div class="order-chips">${state.order.map((o, i) =>
      `<span class="order-chip ${o.status}">${ringHtml(o.avatar)}${i + 1}. ${esc(o.nickname)}${o.status === 'current' ? ' 🎤' : o.status === 'done' ? ' ✓' : ''}</span>`
    ).join('')}</div>`;
    if (state.question) html += `<div style="margin-top:10px">❓ <b>${esc(state.question.text)}</b></div>`;
  }
  detail.innerHTML = html;
  const row = $('changeAvatarRow');
  if (row) {
    const owners = {};
    state.players.forEach((p) => { if (!owners[p.avatar]) owners[p.avatar] = p; });
    const allTaken = Object.keys(owners).length >= AVATARS.length;
    row.innerHTML = AVATARS.map((a) => {
      const owner = owners[a.id];
      const isMine = me() && me().avatar === a.id;
      const taken = owner && !isMine && !allTaken;
      return `<button type="button" class="avatar-option ${isMine ? 'selected' : ''} ${taken ? 'taken' : ''}"
        style="--c:${a.color}" data-change-avatar="${a.id}" ${taken || isMine ? 'disabled' : ''}>
        ${ringHtml(a.id)}<span class="name">${a.name}</span>
        <span class="owner">${isMine ? '내 말' : owner ? esc(owner.nickname) + '님' : '비어 있음'}</span>
      </button>`;
    }).join('');
    row.querySelectorAll('[data-change-avatar]').forEach((btn) => {
      btn.addEventListener('click', () => sendAction('changeAvatar', { avatar: btn.dataset.changeAvatar }).catch(() => {}));
    });
  }
}
function renderHostActions() {
  const wrap = $('hostActions');
  if (!state.isHost) { wrap.innerHTML = ''; return; }
  let html = '';
  if (state.phase === 'lobby') {
    html += `<button class="host-btn" id="startBtn" ${state.players.length < 2 ? 'disabled' : ''}>게임 시작</button>`;
  }
  if (state.phase === 'chat') {
    html += `<button class="host-btn" id="nextBtn">다음 질문자 ▶</button>`;
  }
  if (state.phase !== 'lobby') {
    const remaining = state.order.filter((o) => o.status === 'waiting').length;
    html += `<button class="host-btn secondary" id="reshuffleBtn" ${remaining < 2 ? 'disabled' : ''}>🔀 순서 바꾸기</button>`;
  }
  wrap.innerHTML = html;
  const startBtn = $('startBtn');
  if (startBtn) startBtn.addEventListener('click', () => sendAction('start', {}).catch(() => {}));
  const nextBtn = $('nextBtn');
  if (nextBtn) nextBtn.addEventListener('click', () => sendAction('next', {}).catch(() => {}));
  const reshuffleBtn = $('reshuffleBtn');
  if (reshuffleBtn) reshuffleBtn.addEventListener('click', () => sendAction('reshuffle', {}).catch(() => {}));
}

function resultCardHtml(msg) {
  const r = msg.result;
  if (!r) return `<div class="msg-system">${esc(msg.text)}</div>`;
  const total = Math.max(1, Object.values(r.counts).reduce((a, b) => a + b, 0));
  const rows = Object.entries(r.counts)
    .sort((a, b) => b[1] - a[1])
    .map(([id, count]) => {
      const p = playerById(Number(id));
      const name = p ? p.nickname : (r.detail.find((d) => d.targetId === Number(id)) || {}).target || '?';
      const avatar = p ? p.avatar : 'rabbit';
      const voters = r.detail.filter((d) => d.targetId === Number(id)).map((d) => d.voter).join(', ');
      const crown = r.winners.includes(Number(id)) ? '👑 ' : '';
      return `<div class="result-row">${ringHtml(avatar)}
        <div class="result-main">
          <span class="result-name">${crown}${esc(name)}</span>
          <span class="result-voters">${esc(voters)}</span>
          <div class="result-bar"><i style="width:${Math.round((count / total) * 100)}%"></i></div>
        </div>
        <span class="result-votes">${count}표</span>
      </div>`;
    })
    .join('');
  return `<div class="result-card">
    <div class="result-round">라운드 결과</div>
    <h3>${esc(r.question)}</h3>
    ${rows}
    <div class="result-foot">방장이 다음으로 넘기면 다음 질문자 차례가 돼요.</div>
  </div>`;
}
function renderMessages(forceScroll) {
  const box = $('messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  const myId = state.meId;
  // 서버에 반영된 낙관적 채팅 제거
  pendingChat = pendingChat.filter(
    (pc) => !state.messages.some((m) => m.type === 'chat' && m.playerId === myId && m.text === pc.text && m.ts >= pc.ts - 5000)
  );
  let html = state.messages.map((m) => {
    if (m.type === 'system') return `<div class="msg-system">${esc(m.text)}</div>`;
    if (m.type === 'result') return resultCardHtml(m);
    const mine = m.playerId === myId;
    const bubble = m.type === 'question'
      ? `<div class="bubble question-bubble"><span class="question-label">❓ 이미지게임 질문</span>${esc(m.text)}</div>`
      : `<div class="bubble">${esc(m.text)}</div>`;
    return `<div class="msg-row ${mine ? 'mine' : ''}">
      ${mine ? '' : ringHtml(m.avatar)}
      <div class="msg-body">
        ${mine ? '' : `<span class="msg-name">${esc(m.nickname)}</span>`}
        ${bubble}
      </div>
      <span class="msg-time">${fmtTime(m.ts)}</span>
    </div>`;
  }).join('');
  html += pendingChat.map((pc) =>
    `<div class="msg-row mine"><div class="msg-body"><div class="bubble">${esc(pc.text)}</div></div><span class="msg-time">${fmtTime(pc.ts)}</span></div>`
  ).join('');
  const count = state.messages.length + pendingChat.length;
  if (box.innerHTML !== html) box.innerHTML = html;
  if (forceScroll || nearBottom || count !== lastMessageCount) {
    box.scrollTop = box.scrollHeight;
  }
  lastMessageCount = count;
}

function renderPanel() {
  const panel = $('actionPanel');
  const myId = state.meId;
  if (state.phase === 'select') {
    panel.hidden = false;
    const myVote = state.myVote;
    const completed = !!(myVote && myVote.completed);
    const chosen = completed || myVote ? (myVote && myVote.targetId) : localVoteTarget;
    const effectiveChosen = localVoteTarget != null && !completed ? localVoteTarget : chosen;
    panel.innerHTML = `
      <div class="panel-title">누구인가요? 한 사람을 선택하세요</div>
      <div class="panel-question">${esc(state.question ? state.question.text : '')}</div>
      <div class="select-grid">
        ${state.players.map((p) => `
          <button type="button" class="select-option ${effectiveChosen === p.id ? 'selected' : ''}"
            style="--c:${AVATAR_MAP[p.avatar].color}" data-target="${p.id}" ${completed ? 'disabled' : ''}>
            ${p.completed ? '<span class="done-badge">완료</span>' : ''}
            ${ringHtml(p.avatar)}
            <span class="name">${esc(p.nickname)}${p.isMe ? ' (나)' : ''}</span>
            <span class="sub">${AVATAR_MAP[p.avatar].name}${p.duplicate ? ' · 중복' : ''}</span>
          </button>`).join('')}
      </div>
      ${completed
        ? `<button class="btn sky panel-btn" disabled>✓ 선택 완료 (${state.completedCount}/${state.players.length}명)</button>
           <p class="panel-note">전원이 완료하면 결과가 공개돼요.</p>`
        : `<button class="btn primary panel-btn" id="completeBtn" ${effectiveChosen ? '' : 'disabled'}>선택 완료하기</button>
           <p class="panel-note">완료하기 전까지는 선택을 바꿀 수 있어요. (${state.completedCount}/${state.players.length}명 완료)</p>`}`;
    panel.querySelectorAll('[data-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = Number(btn.dataset.target);
        localVoteTarget = targetId; // 낙관적 즉시 반영
        renderPanel();
        sendAction('vote', { targetId }).catch(() => {});
      });
    });
    const completeBtn = $('completeBtn');
    if (completeBtn) {
      completeBtn.addEventListener('click', () => {
        completeBtn.disabled = true;
        completeBtn.textContent = '✓ 선택 완료';
        sendAction('complete', {}).then(() => { localVoteTarget = null; }).catch(() => {});
      });
    }
    return;
  }
  panel.hidden = true;
  panel.innerHTML = '';
  if (state.phase !== 'select') localVoteTarget = null;
}

/* ---------------- 입력창 모드 ---------------- */
// 입력창은 하나만 쓴다. 질문 차례인 사람은 이 입력창으로 질문을 던지고,
// 나머지 사람은 질문이 나올 때까지 채팅이 막힌다.
function isAsker() {
  return state && state.phase === 'question' && state.currentAskerId === state.meId;
}
function renderInputBar() {
  const input = $('chatInput');
  const sendBtn = $('sendBtn');
  if (!input || !state) return;
  if (state.phase === 'question' && isAsker()) {
    input.disabled = false;
    input.maxLength = 120;
    input.placeholder = '🎤 질문을 입력하세요';
    sendBtn.disabled = false;
    sendBtn.textContent = '질문하기';
    input.classList.add('question-mode');
  } else if (state.phase === 'question') {
    const asker = playerById(state.currentAskerId);
    input.disabled = true;
    input.placeholder = asker ? `${asker.nickname}님이 질문 중이에요…` : '질문 차례를 기다려 주세요…';
    sendBtn.disabled = true;
    sendBtn.textContent = '전송';
    input.classList.remove('question-mode');
  } else {
    input.disabled = false;
    input.maxLength = 300;
    input.placeholder = '메시지를 입력하세요';
    sendBtn.disabled = false;
    sendBtn.textContent = '전송';
    input.classList.remove('question-mode');
  }
}

/* ---------------- 채팅 입력 ---------------- */
function sendChat() {
  const input = $('chatInput');
  const text = input.value.trim();
  if (!text) return;
  if (state && state.phase === 'question') {
    if (!isAsker()) return; // 질문 시간에는 채팅 막힘
    input.value = '';
    setTyping(false);
    sendAction('question', { text }).catch(() => { input.value = text; });
    return;
  }
  input.value = '';
  setTyping(false);
  const pc = { text, ts: Date.now() };
  pendingChat.push(pc); // 낙관적 즉시 표시
  renderMessages(true);
  sendAction('chat', { text }).catch(() => {
    pendingChat = pendingChat.filter((p) => p !== pc);
    input.value = text;
  });
}
function setTyping(active) {
  if (!session) return;
  const now = Date.now();
  if (active && typingActive && now - typingSentAt < 2000) return; // 신호 제한
  if (!active && !typingActive) return;
  typingActive = active;
  typingSentAt = now;
  api(`/api/rooms/${session.code}/action`, {
    method: 'POST',
    body: JSON.stringify({ playerId: session.playerId, token: session.token, type: 'typing', isTyping: active }),
  }).catch(() => {});
}

/* ---------------- 복사/모달 ---------------- */
async function copyText(text, doneMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(doneMsg);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast(doneMsg); }
    catch { toast('복사에 실패했어요. 길게 눌러 직접 복사해 주세요.'); }
    ta.remove();
  }
}
function recordText() {
  const lines = [`[이미지 게임방 기록] 초대코드 ${state.code}`, ''];
  for (const m of state.messages) {
    if (m.type === 'system') lines.push(m.text);
    else if (m.type === 'question') lines.push(`❓ ${m.nickname}의 질문: ${m.text}`);
    else if (m.type === 'result') {
      lines.push(m.text);
      if (m.result) {
        for (const d of m.result.detail) lines.push(`  - ${d.voter} → ${d.target}`);
      }
    } else lines.push(`${m.nickname}: ${m.text}`);
  }
  return lines.join('\n');
}
function openModal(title, bodyHtml) {
  $('modalTitle').textContent = title;
  $('modalBody').innerHTML = bodyHtml;
  $('modalBackdrop').hidden = false;
}
function closeModal() { $('modalBackdrop').hidden = true; }
function showParticipants() {
  openModal('참가자', state.players.map((p) => `
    <div class="participant-row" style="--c:${AVATAR_MAP[p.avatar].color}">
      ${ringHtml(p.avatar)}
      <div>
        <div class="p-name">${esc(p.nickname)}${p.isMe ? ' (나)' : ''}${p.isHost ? ' 👑 방장' : ''}</div>
        <div class="p-sub">${AVATAR_MAP[p.avatar].name}${p.duplicate ? ' · 중복 말' : ''}${state.phase === 'select' ? (p.completed ? ' · 선택 완료' : ' · 선택 중') : ''}</div>
      </div>
    </div>`).join(''));
}

/* ---------------- 이벤트 ---------------- */
function init() {
  renderHero();
  renderPicker();
  $('createBtn').addEventListener('click', createRoom);
  $('joinBtn').addEventListener('click', joinRoom);
  $('codeInput').addEventListener('input', () => {
    $('codeInput').value = $('codeInput').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    clearTimeout(previewTimer);
    previewTimer = setTimeout(refreshPreview, 350);
  });
  $('codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinRoom(); });
  $('nicknameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') createRoom(); });

  $('statusToggle').addEventListener('click', () => {
    statusOpen = !statusOpen;
    renderStatus();
  });
  $('copyCodeBtn').addEventListener('click', () => copyText(state.code, '초대코드가 복사됐어요.'));
  $('copyRecordBtn').addEventListener('click', () => copyText(recordText(), '기록이 복사됐어요.'));
  $('participantsBtn').addEventListener('click', showParticipants);
  $('menuBtn').addEventListener('click', () => { $('quickMenu').hidden = !$('quickMenu').hidden; });
  $('plusBtn').addEventListener('click', () => { $('quickMenu').hidden = !$('quickMenu').hidden; });
  document.querySelectorAll('#quickMenu [data-quick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('quickMenu').hidden = true;
      const kind = btn.dataset.quick;
      if (kind === 'copy-code') copyText(state.code, '초대코드가 복사됐어요.');
      else if (kind === 'copy-record') copyText(recordText(), '기록이 복사됐어요.');
      else if (kind === 'participants') showParticipants();
      else if (kind === 'leave') {
        if (confirm('방에서 나갈까요?')) sendAction('leave', {}).catch(() => leaveToHome('방에서 나왔어요.'));
      }
    });
  });
  document.addEventListener('click', (e) => {
    const menu = $('quickMenu');
    if (!menu.hidden && !menu.contains(e.target) && e.target.id !== 'plusBtn' && e.target.id !== 'menuBtn') {
      menu.hidden = true;
    }
  });
  $('modalClose').addEventListener('click', closeModal);
  $('modalBackdrop').addEventListener('click', (e) => { if (e.target === $('modalBackdrop')) closeModal(); });

  const chatInput = $('chatInput');
  $('sendBtn').addEventListener('click', sendChat);
  chatInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });
  chatInput.addEventListener('input', () => setTyping(chatInput.value.length > 0));
  chatInput.addEventListener('blur', () => setTyping(false));

  // 새로고침 복귀
  try {
    const saved = JSON.parse(localStorage.getItem('imageGameSession') || 'null');
    if (saved && saved.code && saved.playerId && saved.token) {
      session = saved;
      pollOnce(true).then(() => {
        if (session && state) showRoom();
        else if (session) { /* pollOnce가 실패 처리 */ }
      });
      // state가 오기 전 임시로 방 화면 표시
      $('homeView').hidden = true;
      $('roomView').hidden = false;
      startPolling();
    }
  } catch { /* 무시 */ }
}
document.addEventListener('DOMContentLoaded', init);
