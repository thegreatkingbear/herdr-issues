# herdr-issues

Herdr 앱의 오른쪽 패널에 GitHub 이슈를 보여 주는 mod.
지금 보고 있는 터미널의 저장소에서 열린 이슈를 `gh`로 읽어, 네 가지 방식으로 묶어 보여 준다.
GitHub에는 아무것도 쓰지 않는다.

| 보기 | 묶는 기준 |
|---|---|
| 중요도 | `priority:P0`~`priority:P3` 라벨, 없으면 "중요도 미지정" |
| 흐름 | 바로 시작 가능 · 결정 대기(`needs-decision`) · 다른 이슈 대기(열린 blocked-by) |
| 분야 | `area:*` 라벨 |
| 유형 | bug · test-failure · verification · balance · performance · feature · tech-debt · idea · inbox |

- 묶음 안의 순서: 중요도 → `release` → `bug`/`test-failure` → 다른 이슈를 많이 막는 것 → 최근 갱신.
- 선후관계는 GitHub 기본 기능인 "blocked by"와 하위 이슈(sub-issue)를 읽는다. 이슈 아래에
  `대기 #N`(먼저 끝나야 할 이슈), `→ #N`(이 이슈가 막는 이슈), `상위 #N`, `하위 1/3`이 붙는다.
  `#N` 칩을 누르면 그 이슈로 스크롤하고, 목록에 없으면 GitHub에서 연다.
- 이슈를 누르면 브라우저에서 연다. 5분마다(패널이 보일 때만), 폴더를 옮기면, ↻를 누르면 다시 읽는다.

## 필요한 것

- Herdr 앱(`herdr-app`), macOS. 이슈를 열 때 `open`을 쓴다.
- `gh` 로그인(`gh auth status`). 원격 머신의 터미널이면 그 머신의 `gh`를 쓴다.
- 탭 줄의 Issues 단추는 Power Tools의 `tabs-names` mod에 덧붙인다. 그 mod가 없으면 레이아웃의
  `panel-body` 자리만 생긴다.

## 설치와 갱신

```sh
python3 install.py --check      # 복사 + 레이아웃 자리 + 탭 단추 + herdr-app check
```

여러 번 실행해도 된다. 이미 된 단계는 건너뛴다. Herdr는 심볼릭 링크로 연결한 mod 폴더의
변경을 감지하지 않아서 **복사**한다. `mod/`를 고친 뒤 다시 실행하면 앱이 바로 다시 읽는다.

- 레이아웃: 기본은 창이 지금 보여 주는 레이아웃이다. `--layout NAME`으로 고른다. Herdr가
  제공하는 기본 레이아웃(`main` 등)은 앱이 덮어쓰므로 건너뛴다.
- 탭 단추: `tabs-names/main.js`를 고치기 전에 `main.js.before-issues`로 백업한다. Power Tools
  업데이트로 단추가 사라지면 다시 실행한다. 고칠 자리를 못 찾으면 아무것도 바꾸지 않고 알린다.

## 구조

```
mod/main.js      패널 화면: 머리줄, 보기 전환, 요약, 묶음 목록
mod/data.js      gh GraphQL 조회와 묶기·정렬 (화면과 무관)
mod/mod.json     Herdr mod 선언 (명령 팔레트: "GitHub Issues: refresh")
install.py       설치 스크립트
tests/           node tests/grouping.test.mjs
```
