'use strict';
/*
 * Cloudflare Workers 버전 API 검증 스크립트
 * 사용법: npx wrangler dev --local --port 8799 를 띄운 뒤 node worker-test.js
 * (BASE 환경변수로 주소 변경 가능)
 */
const BASE = process.env.BASE || 'http://127.0.0.1:8799';

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`);
  }
}
async function api(path, options) {
  const res = await fetch(BASE + path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });

async function main() {
  console.log(`대상: ${BASE}`);

  // 정적 파일 / 이미지 / health
  const home = await fetch(BASE + '/');
  const homeText = await home.text();
  check('GET / 정적 index 서빙', home.status === 200 && homeText.includes('이미지 게임방'));
  const img = await fetch(BASE + '/assets/rabbit.png');
  check('GET /assets/rabbit.png 서빙', img.status === 200 && (img.headers.get('content-type') || '').includes('image/png'));
  const health = await api('/health');
  check('GET /health', health.status === 200 && health.data.ok === true && typeof health.data.rooms === 'number');

  // 방 생성
  const created = await post('/api/rooms', { nickname: '방장', avatar: 'rabbit' });
  check('방 생성', created.status === 200 && /^[A-Z0-9]{6}$/.test(created.data.code || ''));
  const code = created.data.code;
  const host = { playerId: created.data.playerId, token: created.data.token };
  check('방 생성 state(lobby, 방장)', created.data.state.phase === 'lobby' && created.data.state.isHost === true);

  // preview
  const preview = await api(`/api/rooms/${code}/preview`);
  check('preview owners/playerCount', preview.status === 200 && preview.data.playerCount === 1 && preview.data.owners.rabbit === '방장' && preview.data.allTaken === false);
  const noRoom = await api('/api/rooms/ZZZZZZ/preview');
  check('없는 방 preview 404', noRoom.status === 404 && /방이 없어요/.test(noRoom.data.error || ''));

  // 말 중복 거부 + 입장
  const dupAvatar = await post(`/api/rooms/${code}/join`, { nickname: '둘째', avatar: 'rabbit' });
  check('말 중복 입장 거부(409)', dupAvatar.status === 409 && /이미/.test(dupAvatar.data.error || ''));
  const join2 = await post(`/api/rooms/${code}/join`, { nickname: '둘째', avatar: 'dog' });
  check('둘째 입장', join2.status === 200);
  const p2 = { playerId: join2.data.playerId, token: join2.data.token };
  const join3 = await post(`/api/rooms/${code}/join`, { nickname: '셋째', avatar: 'wolf' });
  check('셋째 입장', join3.status === 200);
  const p3 = { playerId: join3.data.playerId, token: join3.data.token };
  const players = [host, p2, p3];
  const byId = Object.fromEntries(players.map((p) => [p.playerId, p]));

  const action = (who, type, extra) =>
    post(`/api/rooms/${code}/action`, { playerId: who.playerId, token: who.token, type, ...(extra || {}) });
  const getState = async (who, v) => {
    const r = await api(`/api/rooms/${code}/state?playerId=${who.playerId}&token=${encodeURIComponent(who.token)}&v=${v || 0}`);
    return r.data;
  };

  // 방장 아닌 사람 시작/순서 바꾸기 거부
  const startByGuest = await action(p2, 'start');
  check('방장 아닌 사람 시작 거부(403)', startByGuest.status === 403);
  const started = await action(host, 'start');
  check('게임 시작(question, 순서 3명)', started.status === 200 && started.data.state.phase === 'question' && started.data.state.order.length === 3);
  const reshuffleByGuest = await action(p2, 'reshuffle');
  check('방장 아닌 사람 순서 바꾸기 거부(403)', reshuffleByGuest.status === 403);
  const reshuffled = await action(host, 'reshuffle');
  check('방장 순서 바꾸기', reshuffled.status === 200 && reshuffled.data.state.order.length === 3);

  // 질문
  let state = (await getState(host)).state;
  const askerId = state.currentAskerId;
  const asker = byId[askerId];
  const notAsker = players.find((p) => p.playerId !== askerId);
  const wrongAsk = await action(notAsker, 'question', { text: '내가 질문할래?' });
  check('질문 차례 아닌 사람 거부(403)', wrongAsk.status === 403);
  const asked = await action(asker, 'question', { text: '돈을 가장 잘 모을 것 같은 사람은?' });
  check('질문 던지기(select 전환)', asked.status === 200 && asked.data.state.phase === 'select');

  // 선택 + 선택 완료 (전원 완료 시 자동 공개)
  for (const p of players) {
    const vote = await action(p, 'vote', { targetId: host.playerId });
    check(`선택 (player ${p.playerId})`, vote.status === 200);
  }
  state = (await getState(host)).state;
  check('공개 전 결과 숨김', state.phase === 'select' && state.result === null && state.completedCount === 0);
  let lastComplete = null;
  for (const p of players) {
    lastComplete = await action(p, 'complete');
    check(`선택 완료 (player ${p.playerId})`, lastComplete.status === 200);
  }
  check('전원 완료 시 결과 자동 공개(chat)', lastComplete.data.state.phase === 'chat' && !!lastComplete.data.state.result);
  check('결과 득표 집계', lastComplete.data.state.result.counts[host.playerId] === 3);

  // unchanged 폴링
  state = (await getState(host)).state;
  const unchanged = await getState(host, state.version);
  check('unchanged 폴링', unchanged.unchanged === true && unchanged.version === state.version);

  // 채팅 + 입력 중
  const chat = await action(p2, 'chat', { text: '역시 방장이지 ㅋㅋ' });
  check('채팅 전송', chat.status === 200 && chat.data.state.messages.some((m) => m.type === 'chat' && m.text.includes('방장이지')));
  await action(p3, 'typing', { isTyping: true });
  state = (await getState(host)).state;
  check('입력 중 표시', state.typingNames.includes('셋째'));
  await action(p3, 'typing', { isTyping: false });

  // 다음 질문자
  const nextByGuest = await action(p2, 'next');
  check('방장 아닌 사람 다음 넘기기 거부(403)', nextByGuest.status === 403);
  const next = await action(host, 'next');
  check('다음 질문자(question 복귀)', next.status === 200 && next.data.state.phase === 'question');
  check('다음 질문자는 이전 질문자와 다름', next.data.state.currentAskerId !== askerId);

  // 잘못된 토큰
  const badAuth = await api(`/api/rooms/${code}/state?playerId=${host.playerId}&token=wrong&v=0`);
  check('잘못된 토큰 401', badAuth.status === 401);

  console.log(`\n결과: ${passed}개 통과, ${failed}개 실패`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error('테스트 실행 오류:', e.message);
  process.exit(1);
});
