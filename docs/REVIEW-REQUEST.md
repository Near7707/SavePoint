# 코드 리뷰 요청 · v0.7.6-a1 (브랜치 `v0.7.6`)

- 범위: `git diff 20a37ad 1ecbf5d` (설계 의견 P1 셋·P2 둘 반영, A안 중 a1 "옮기기를 안전하게"만).
  - `vault.js`: `canon`(키 정렬 문자열) · `keptCopy`(내용 해시 id `kept_…`, 이름 끝 `(설정에서 옮김)`, 시각 그대로, `roomHash`·`memMark` 뺌) · `put` → `run(putNow)` · `migrate(record, { keepRooms, still })`.
  - `index.js` `migrateLocal`: `vault.migrate` 사용, 지우기 직전에도 `still()`, 별도 보관 알림 한 번. 버전 `0.7.6-a1`.
  - 옮기는 때(시작 때 한 번)는 그대로예요. 다시 연결·성공 뒤 옮기기는 a2에서.
- 처리 표와 망가뜨리기 결과: [REVIEW.md](REVIEW.md) 맨 위 v0.7.6-a1.
- 결과는 P1/P2/P3로 주세요.
  - Node 570개: 567 통과 / 0 실패 / 3 건너뜀. 브라우저 70묶음 한꺼번에 모두 통과, 검사 모드 오류 0. 새 브라우저 검사(`vault.cjs` 10)는 고치기 전 코드에서 실패.

## 특히 봐 줄 곳
1. `migrate`의 자리 판단: QUICK은 그 방의 QUICK 전부, FILE은 같은 id, AUTO는 같은 id만 "같은 것" 후보. 목록엔 있는데 파일이 없으면(404) 다른 내용으로 보고 별도 보관.
2. `canon` 비교가 서버 파일(JSON 왕복)과 설정 사본 사이에서 같은 세이브를 같게 보는지(`undefined` 칸, `local` 표시, 예전 설정 슬롯의 빠진 칸).
3. `still()`과 큐: 시작·쓰기 직전·지우기 직전 세 번. 쓰기 직전 확인과 실제 직렬화 사이에 `await`가 없는지(`putNow`의 첫 `await`가 `io.put(file, fileBody(record))`, 쓰는 것은 큐 시작 때 만든 사본).
4. `migrate`가 `entries`를 서버 목록으로 바꾸고 `onChange`(설정의 `slotCache`) 부르는 것이 다른 흐름(화면 목록, 다른 저장본 안내 `autos`)에 영향이 없는지.

## 일부러 안 한 것
- 평소 세이브(`storeSave` → `put`)도 쓰기 전에 목록을 다시 읽기: 이번 범위 밖(다른 기기 목록 덮기는 예전부터 있는 틈). 필요하면 따로.
- 읽기 ~ 쓰기 사이의 다른 기기 동시 쓰기(서버에 비교 후 쓰기 없음) · `(설정에서 옮김)` 슬롯 자동 정리 · 크기 상한(B).
