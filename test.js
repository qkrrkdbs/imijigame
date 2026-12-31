'use strict';
/* 전체 흐름 자동 테스트: node test.js (서버를 임시 포트로 띄워 API로 검증) */
const { spawn } = require('child_process');
const PORT = 34567;
const BASE = `http://127.0.0.1:${PORT}`;
let passed = 0;
function assert(cond, label) {
  if (!cond) throw new Error('실패: ' + label);
  passed += 1;
  console.log('  ✓', label);
}
async function req(path, options) {
  const res = await fetch(BASE + path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
const post = (path, body) => req(path, { method: 'POST', body: JSON.stringify(body) });

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore',
  });
  try {
    // 서버 기동 대기
    for (let i = 0; i < 50; i++) {
      try {
        const h = await req('/health');
        if (h.data.ok) break;
      } catch { /* 대기 */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    console.log('[1] 방 생성/입장/말 중복');
    const host = (await post('/api/rooms', { nickname: '시율', avatar: 'rabbit' })).data;
    assert(/^[A-Z0-9]{6}$/.test(host.code), '6자리 초대코드 발급');
    const dup = await post(`/api/rooms/${host.code}/join`, { nickname: '친구', avatar: 'rabbit' });
    assert(dup.status === 409 && /토끼/.test(dup.data.error), '이미 고른 말 중복 거부');
    const guest = (await post(`/api/rooms/${host.code}/join`, { nickname: '친구', avatar: 'dog' })).data;
    assert(guest.state.players.length === 2, '2명 입장');
    const dupName = await post(`/api/rooms/${host.code}/join`, { nickname: '시율', avatar: 'fox' });
    assert(dupName.status === 409, '중복 닉네임 거부');
    const badCode = await post('/api/rooms/ZZZZZZ/join', { nickname: 'x', avatar: 'fox' });
    assert(badCode.status === 404, '잘못된 초대코드 거부');

    const act = (who, type, extra) =>
      post(`/api/rooms/${host.code}/action`, { playerId: who.playerId, token: who.token, type, ...extra });

    console.log('[2] 시작/순서 안내/권한');
    const guestStart = await act(guest, 'start');
    assert(guestStart.status === 403, '비방장 시작 거부');
    let st = (await act(host, 'start')).data.state;
    assert(st.phase === 'question' && st.order.length === 2, '랜덤 순서 지정 후 질문 단계');
    assert(st.messages.some((m) => /질문 순서/.test(m.text)), '순서 안내 메시지 게시');
    const askerId = st.currentAskerId;
    const asker = askerId === host.playerId ? host : guest;
    const other = askerId === host.playerId ? guest : host;
    const wrongQ = await act(other, 'question', { text: '질문?' });
    assert(wrongQ.status === 403, '질문 차례 아닌 사람 질문 거부');

    console.log('[3] 질문/선택/완료/결과');
    st = (await act(asker, 'question', { text: '돈을 가장 잘 모을 것 같은 사람은?' })).data.state;
    assert(st.phase === 'select', '질문 후 선택 단계');
    await act(host, 'vote', { targetId: guest.playerId });
    st = (await act(host, 'complete')).data.state;
    assert(st.phase === 'select' && !st.result, '한 명만 완료하면 결과 미공개');
    const guestView = (await req(`/api/rooms/${host.code}/state?playerId=${guest.playerId}&token=${guest.token}&v=0`)).data.state;
    assert(guestView.myVote === null, '다른 사람 선택 내용 비노출');
    await act(guest, 'vote', { targetId: guest.playerId });
    st = (await act(guest, 'complete')).data.state;
    assert(st.phase === 'chat' && st.result.counts[guest.playerId] === 2, '전원 완료 시 결과 공개(2표)');

    console.log('[4] 채팅/입력 중/다음 질문자');
    await act(guest, 'typing', { isTyping: true });
    const hostView = (await req(`/api/rooms/${host.code}/state?playerId=${host.playerId}&token=${host.token}&v=0`)).data.state;
    assert(hostView.typingNames.includes('친구'), '입력 중 표시');
    st = (await act(guest, 'chat', { text: '내가 저축왕이지' })).data.state;
    assert(st.messages.some((m) => m.type === 'chat' && m.text.includes('저축왕')), '채팅 전송');
    const guestNext = await act(guest, 'next');
    assert(guestNext.status === 403, '비방장 다음 넘기기 거부');
    st = (await act(host, 'next')).data.state;
    assert(st.phase === 'question' && st.currentAskerId !== askerId, '다음 질문자로 교체(중복 없음)');

    console.log('[5] 순서 바꾸기 권한');
    const guestReshuffle = await act(guest, 'reshuffle');
    assert(guestReshuffle.status === 403, '비방장 순서 바꾸기 거부');

    console.log('[6] 정적 파일/폴링');
    const home = await fetch(BASE + '/');
    assert(home.status === 200 && (await home.text()).includes('이미지 게임방'), '입장 화면 서빙');
    const img = await fetch(BASE + '/assets/rabbit.png');
    assert(img.status === 200, '말 이미지 서빙');
    const unchanged = (await req(`/api/rooms/${host.code}/state?playerId=${host.playerId}&token=${host.token}&v=${st.version}`)).data;
    assert(unchanged.unchanged === true, '변경 없을 때 가벼운 응답');

    console.log(`\n모든 테스트 통과 (${passed}개)`);
  } finally {
    server.kill();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
