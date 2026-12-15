# AGENTS.md — herdr-issues

Herdr 앱용 GitHub 이슈 패널 mod. 사용 설명은 README.md.

- Herdr mod 작성 규칙의 권위는 `~/.config/herdr-app/AGENTS.md`와 같은 폴더의 `herdr.d.ts`·`gpui-kit.d.ts`다
  (앱이 버전마다 새로 쓴다). 고치기 전에 해당 절을 읽는다.
- 원본은 이 저장소의 `mod/`다. `~/.config/herdr-app/mods/issues/`를 직접 고치지 않는다(설치가 덮어씀).
  고친 뒤 `python3 install.py --check`로 설치·검사하고, `node tests/grouping.test.mjs`와 `node tests/panel.test.mjs`를 실행한다.
- 화면 확인: `herdr-app do layout.select --stack panel-body --child issues`,
  `herdr-app do layout.show --id panel`, `herdr-app shot <file.png>`, 오류는 `herdr-app status`의 `errors`.
- 패널이 GitHub에 쓰는 것은 펼친 카드에서 하는 이슈의 라벨(우선순위 포함, 없는 라벨 만들기)과 제목·본문 편집뿐이다
  (`mod/data.js`, #7). 그 밖의 쓰기 기능(닫기, 댓글, 담당자, 라벨 지우기·이름 바꾸기 등)을 넣으려면 먼저 사용자에게 묻는다.
- 패널에 보이는 문구(라벨·툴팁·오류)와 README는 영어로 쓴다.

## 작업은 GitHub 이슈에서 시작한다

- 기능을 더하거나 작업을 시작하기 전에 맞는 이슈를 찾는다. 없으면 `gh issue create`로 만든다(묻지 않아도 된다).
  제목과 본문은 영어로 쓴다.
- 라벨은 패널이 묶는 기준을 따른다. 유형 하나(`bug`·`feature`·`performance`·`tech-debt`·`documentation` 등,
  README의 Type 목록), `priority:P0`~`P3` 하나, 해당하는 `area:ui`·`area:data`·`area:install`.
  다른 이슈를 기다리면 GitHub의 "blocked by"로 잇는다. 패널은 특정 저장소의 라벨 체계에 기대지 않는다(#10):
  라벨 읽기 규칙을 바꿀 때는 `mod/data.js`의 `priorityOf`·`typeOf`·`areaOf`·`isBlockedLabel`과 테스트를 함께 고친다.
- 브랜치 이름에 이슈 번호를 넣고(`feature/12-short-name`, `fix/12-short-name`), 커밋에 `#N`을 쓰고,
  PR 본문에 `Closes #N`을 쓴다. 병합은 사용자가 요청할 때만 한다.
- 작업 중 새로 발견한 일은 지금 범위가 아니면 따로 이슈로 남긴다.
