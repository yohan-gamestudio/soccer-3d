# 3D Soccer — Red Comets vs Blue Harbors

브라우저에서 도는 5대5 3D 축구 게임 (Three.js).

- 플레이: https://soccer3d.game.cola.io.kr
- 로컬: `npm install` 후 아무 정적 서버로 이 폴더를 띄우고 `game.html` 열기 (예: `python -m http.server 8771`)
- 테스트: `npm test` (시뮬레이션 `src/sim.js` 는 DOM·Three.js 의존 없음 — 나중에 멀티 서버에서 그대로 사용)

## 조작

| 키 | 공격 | 수비 |
|---|---|---|
| 방향키 | 이동 | 이동 |
| S | 땅볼 패스 | 탭: 서서 태클 / 누름: 견제 |
| A | 로빙 패스·크로스 | 누름: 동료 압박 |
| W | 스루패스 | - |
| D | 슛 (누른 시간 = 파워) | 슬라이딩 태클 |
| E | 전력질주 | 전력질주 |
| Q | - | 선수 전환 |
| Esc | 일시정지 | 일시정지 |
