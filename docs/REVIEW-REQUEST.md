# 코드 리뷰 요청 · v0.7.5-a22 (브랜치 `v0.7.5`)

- 범위: `git diff d5815af d6fbf8d` (GPT 리뷰 a20+a21 P2 한 건).
  - `core.js`: `declaredCopy(data, errors, { mem, chunk, expectContinue })` — 사본을 만들고 원래 답 `entities[i]`의 숨은 표시 `refFromId`를 되살린 뒤 `declareUnknownNames` → `validateResult`가 비면 `{ data, made }`.
  - `index.js` 요약 요청 자리: 세 줄 → `declaredCopy` 한 줄. 버전 `0.7.5-a22`.
- 처리 표와 망가뜨리기 결과: [REVIEW.md](REVIEW.md) 맨 위 v0.7.5-a22.
- 결과는 P1/P2/P3로 주세요.
  - 고치기 전 코드에서 새 검사(`request-flow.test.mjs` a22) FAIL. Node 562개: 559 통과 / 0 실패 / 3 건너뜀. 브라우저 70묶음 한꺼번에 모두 통과, 검사 모드 오류 0.

## 특히 봐 줄 곳
1. 답 객체에 붙는 숨은(열거 안 되는) 표시가 `refFromId` 말고도 있어 사본에서 사라지는지(찾은 것: `refFromId`, 저장 뒤의 `lootWhy`).
2. 표시를 되살리는 짝(같은 번호의 `entities[i]`)이 `declareUnknownNames`가 `entities` 끝에 새 항목을 더해도 어긋나지 않는지.
3. a21 리뷰에서 본 것 말고 자동 선언이 저장을 잘못 만드는 경우.

## 일부러 안 한 것
- (a21과 같음) ⚪ 문제 기록만 빼고 저장 · ⚪ 첫 답부터 자동 선언 · 별명·본명이 둘로 저장될 수 있음.
