# 이미지 게임방 🎮 (외부 호스팅 버전)

친구들과 초대코드로 입장해, 질문에 맞는 사람을 고르고 이유를 이야기하는 이미지게임 채팅방입니다.
Muse 공유 링크의 상단 배너 없이, 내 주소(예: `https://image-game-chat.onrender.com`)로 바로 열립니다.

- 방 만들기 → 6자리 초대코드, 친구는 코드 + 닉네임 + 플레이어 말 선택으로 입장
- 질문 순서는 랜덤 지정, 한 바퀴 돌 때까지 중복 질문 없음, 방장만 순서 바꾸기 가능
- 질문 → 선택(각자 선택 완료하기) → 결과 공개 → 채팅 순서
- 입력 중 표시, 기록 복사, 초대코드 복사, 새로고침해도 같은 자리 복귀
- 의존성 없는 Node.js 서버라 `npm install` 없이도 실행됩니다. 방 데이터는 서버 메모리에만 보관됩니다.

---

## 1. 내 컴퓨터에서 먼저 실행해 보기 (선택)

Node.js 18 이상이 설치돼 있으면 됩니다.

```bash
cd image-game-hosting
npm start
# 또는
node server.js
```

브라우저에서 `http://localhost:3000` 을 열면 됩니다.
포트 변경은 `PORT=8080 npm start` 처럼 환경변수로 지정합니다.

자동 테스트:

```bash
npm test
```

---

## 2. Render 무료 호스팅으로 배포하기 (추천)

Render는 GitHub 저장소의 코드를 가져가 서버를 띄워 주는 서비스입니다.
무료 Web Service로 이 게임을 그대로 올릴 수 있습니다.

### 2-1. GitHub에 코드 올리기

1. [github.com](https://github.com) 에 가입/로그인합니다.
2. 오른쪽 위 **＋ → New repository** 를 눌러 저장소를 만듭니다. (이름 예: `image-game-chat`, Public/Private 모두 가능)
3. 이 패키지의 ZIP을 풀고, **폴더 안의 파일 전체**(`server.js`, `public` 폴더, `package.json`, `render.yaml` 등)를 저장소에 올립니다.
   - 웹에서 올릴 때: 저장소 화면의 **Add file → Upload files** 에 파일과 `public` 폴더를 끌어다 놓고 **Commit changes** 를 누릅니다.
   - 주의: `image-game-hosting` 폴더째 올리면 한 단계 깊어져서 배포가 꼬일 수 있습니다. 저장소 최상위에 `server.js` 와 `render.yaml` 이 바로 보여야 합니다.

### 2-2. Render에 연결하기 (Blueprint 방식, 가장 쉬움)

이 패키지에는 `render.yaml` 이 들어 있어서 설정이 자동으로 잡힙니다.

1. [render.com](https://render.com) 에 가입합니다. (GitHub 계정으로 가입하면 연결이 쉽습니다)
2. 대시보드에서 **New → Blueprint** 를 누릅니다.
3. 방금 만든 GitHub 저장소를 연결/선택합니다. (처음이면 GitHub 권한 허용 화면이 나옵니다)
4. `render.yaml` 내용을 확인하고 **Apply / Create** 를 누릅니다.
5. 배포가 끝나면 `https://image-game-chat.onrender.com` 같은 주소가 생깁니다. 이 주소를 친구들에게 보내면 됩니다.

### 2-3. 수동으로 Web Service 만들기 (Blueprint가 안 될 때)

1. Render 대시보드에서 **New → Web Service** 를 누르고 GitHub 저장소를 선택합니다.
2. 아래처럼 입력합니다.

   | 항목 | 값 |
   |---|---|
   | Name | `image-game-chat` (원하는 이름, 주소에 들어갑니다) |
   | Region | Singapore (한국에서 가장 가까움) |
   | Branch | `main` |
   | Runtime / Language | Node |
   | Build Command | `npm install` |
   | Start Command | `npm start` |
   | Instance Type / Plan | **Free** |
   | Health Check Path | `/health` |

3. **Create Web Service** 를 누르고 배포가 끝날 때까지 기다립니다.
4. `PORT` 환경변수는 Render가 자동으로 넣어 주므로 직접 설정하지 마세요. 이 서버는 `PORT` 를 읽어 `0.0.0.0` 으로 열립니다.

### 2-4. 친구들과 게임하기

1. 배포된 주소를 엽니다. (오래 안 열었다면 아래 "슬립" 주의점 참고, 1분쯤 기다릴 수 있어요)
2. 닉네임과 플레이어 말을 고르고 **방 만들기** → 6자리 초대코드가 나옵니다.
3. 친구들에게 **주소 + 초대코드**를 보냅니다.
4. 친구는 같은 주소에서 닉네임·말을 고르고 초대코드로 입장합니다.
5. 2명 이상 모이면 방장이 **게임 시작**을 누릅니다. 질문 순서는 랜덤으로 정해져 채팅방에 안내됩니다.

---

## 3. 무료 호스팅 주의점 (꼭 읽어 주세요)

Render 무료 Web Service에는 다음 제한이 있습니다. (2026년 12월 기준 Render 공식 문서)

- **슬립(잠자기)**: 15분 동안 접속이 없으면 서버가 잠듭니다. 다음 접속 때 다시 깨어나는 데 **약 1분** 걸리고, 그 동안 로딩 화면이 보일 수 있습니다.
  - 팁: 친구들과 약속한 시간 **1~2분 전에 방장이 먼저 주소를 열어** 서버를 깨워 두세요.
  - 게임 중에는 화면이 1초마다 서버와 통신하므로 플레이 도중 잠들지 않습니다.
- **방 데이터 초기화**: 방 정보는 서버 메모리에만 있어서, 서버가 잠들거나 재시작·재배포되면 **진행 중인 방과 기록이 사라집니다.**
  - 오래 쉬었다가 이어서 할 수 없으니, 한 번 모였을 때 끝까지 노는 용도로 쓰세요.
  - 다 놀고 나면 **기록 복사** 버튼으로 기록을 복사해 두면 남습니다.
- **무료 시간**: 워크스페이스당 월 750시간의 무료 인스턴스 시간이 주어집니다. 친구들과 가끔 노는 용도로는 충분합니다.
- 유료 플랜으로 올리면 슬립은 없어지지만, 재배포·재시작 시 메모리 방이 초기화되는 점은 같습니다.

참고: Render 공식 문서 <https://render.com/docs/free>

---

## 4. 코드 수정 후 재배포

- GitHub 저장소에 수정한 파일을 다시 올리면(commit), Render가 자동으로 새 버전을 배포합니다.
- 재배포되는 동안 진행 중인 방은 초기화되니, 게임 중에는 배포하지 마세요.
- Render 대시보드의 **Manual Deploy → Deploy latest commit** 으로 수동 배포도 가능합니다.

## 5. 다른 호스팅에 올리기

Node.js 서버를 띄울 수 있는 곳이면 어디든 됩니다. 핵심은 두 가지입니다.

- 시작 명령: `npm start` (또는 `node server.js`)
- 포트는 환경변수 `PORT` 사용, `0.0.0.0` 바인딩 (이미 그렇게 돼 있습니다)

`Dockerfile` 도 포함돼 있어 Docker를 지원하는 호스팅(Railway, Fly.io, 자체 서버 등)에서는 이미지로 바로 배포할 수 있습니다.

```bash
docker build -t image-game-chat .
docker run -p 3000:3000 image-game-chat
```

## 6. 자주 생기는 문제

| 증상 | 해결 |
|---|---|
| 첫 접속이 1분쯤 걸림 | 무료 서버 슬립에서 깨어나는 중입니다. 조금 기다리면 열립니다. |
| 초대코드로 입장했는데 방이 없다고 나옴 | 서버가 잠들었다 깨어나며 방이 초기화됐을 수 있습니다. 방장이 새 방을 만들어 새 코드를 알려 주세요. |
| 배포 실패 (package.json 못 찾음) | 저장소 최상위에 `server.js`, `package.json`, `render.yaml` 이 있는지 확인하세요. 폴더째 올렸으면 파일을 최상위로 옮기세요. |
| 주소가 이미 사용 중이라고 나옴 | Render 서비스 이름(Name)을 다른 이름으로 바꾸세요. 주소가 그 이름으로 바뀝니다. |
| 친구 화면이 옛날 버전 | 친구가 페이지를 새로고침하면 최신 버전이 열립니다. |

## 7. 파일 구성

```
image-game-hosting/
├─ server.js        # 게임 서버 (의존성 없음, Node 내장 http)
├─ public/
│  ├─ index.html    # 화면
│  ├─ style.css     # 모바일 스타일
│  ├─ app.js        # 게임 화면 로직
│  └─ assets/       # 토끼·강아지·늑대·백호·여우 말 이미지
├─ package.json
├─ render.yaml      # Render Blueprint 설정
├─ Dockerfile
├─ test.js          # 전체 흐름 자동 테스트 (npm test)
└─ README.md        # 이 문서
```

## 8. 개인정보/보안 메모

- 회원가입이 없고, 닉네임·채팅은 서버 메모리에만 잠시 보관되며 방이 만료(6시간 무활동)되거나 서버가 재시작되면 사라집니다.
- 초대코드를 아는 사람만 방에 들어올 수 있습니다. 모르는 사람에게 코드와 주소를 함께 공개하지 마세요.
