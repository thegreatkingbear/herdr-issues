# AGENTS.md — herdr-issues

Herdr 앱용 GitHub 이슈 패널 mod. 사용 설명은 README.md.

- Herdr mod 작성 규칙의 권위는 `~/.config/herdr-app/AGENTS.md`와 같은 폴더의 `herdr.d.ts`·`gpui-kit.d.ts`다
  (앱이 버전마다 새로 쓴다). 고치기 전에 해당 절을 읽는다.
- 원본은 이 저장소의 `mod/`다. `~/.config/herdr-app/mods/issues/`를 직접 고치지 않는다(설치가 덮어씀).
  고친 뒤 `python3 install.py --check`로 설치·검사하고, `node tests/grouping.test.mjs`를 실행한다.
- 화면 확인: `herdr-app do layout.select --stack panel-body --child issues`,
  `herdr-app do layout.show --id panel`, `herdr-app shot <file.png>`, 오류는 `herdr-app status`의 `errors`.
- 패널이 GitHub에 쓰는 것은 펼친 카드의 우선순위 라벨(`priority:*`)과 제목·본문 편집뿐이다(`mod/data.js`의
  `setPriority`, `editIssue`, #7). 그 밖의 쓰기 기능(다른 라벨, 닫기, 댓글 등)을 넣으려면 먼저 사용자에게 묻는다.
