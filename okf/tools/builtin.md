---
type: Reference
title: omp 기본 도구
description: OMP 내장 도구의 비자명 계약(AST 기본값, 브라우저, bash 서비스 셸, Windows `/dev/null`, `omp` CLI 인자)과 실행·관측 주체 구분, 긴 작업의 실패 판정, TypeScript+Bun 작업 스크립트를 다루며, 셸·eval·브라우저로 실행·관측하거나 작업 스크립트를 쓸 때 읽는다.
tags: [tools, builtin, lsp, ast, browser, background, typescript, bun]
timestamp: 2026-12-08T00:00:00Z
---

# omp 기본 도구

omp는 배터리 포함이다. 기본으로 되는 일에 MCP를 두지 않으며([MCP 정책](/tools/mcp.md)), 현재 세션에 노출된 도구와 호출 문서가 우선이다. 문서에 이름이 있다는 이유로 활성 상태를 가정하거나 쓰려고 설정을 임의로 켜지 않는다.

## 코드 분석·탐색
- `lsp`가 가용하면 의미 분석에 우선 쓰고 텍스트 검색으로 대신하지 않는다. 쓸 수 없으면 검색의 한계를 밝히고 실제 코드·런타임으로 보완한다.
- `astGrep.enabled` 기본값은 `false`, `astEdit.enabled` 기본값은 `true`다(OMP 19.0.1 `omp config list --json`, 확인: 2026-11-20).
- **한글에 붙은 영어 용어를 `\b`로 찾지 않는다.** grep·rg(`grep` 도구 포함)의 `\b`는 한글을 단어 문자로 보아 `\bwire\b`가 `wire가`·`wire와`를 놓치고, JS 정규식의 `\b`는 ASCII 기준이라 같은 줄을 찾는다(실측 2026-12-07). 용어 전수 조사는 경계 없이 후보를 모은 뒤 걸러 내고, 치환은 `(?<![A-Za-z0-9_])wire(?![A-Za-z0-9_])`처럼 JS `\b`와 같은 ASCII 경계를 직접 적어 `wire2`·`wire_id` 같은 식별자를 건드리지 않으며, 도구를 바꿔 센 횟수끼리 비교하지 않는다.

## 실행·관측
- **실행·환경·관측의 주체를 맞춘다.** 다른 주체(별도 셸, 이전 모듈 인스턴스, 블로킹된 같은 커널)에서 얻은 결과를 대상 주체의 증거로 쓰지 않는다. 예:
  - 상태가 유지되는 `eval`에서 소스를 갱신한 뒤 이전 모듈의 객체와 새 모듈의 함수를 섞지 않는다(`WeakMap`·클래스 identity는 모듈 인스턴스의 계약). 검증은 새 프로세스의 정식 진입점에서 하며 검증을 완화해 섞인 객체를 받아주지 않는다. Windows의 Bun 1.4.5는 `file:///` URL로 import한 파일을 `?query`만 바꿔 다시 import하면 그 프로세스에서 처음 읽은 소스를 돌려주고, 경로 문자열에 `?query`를 붙이면 그 파일은 다시 읽지만 그 파일이 정적으로 import하는 모듈은 처음 읽은 소스를 그대로 쓴다(`eval`과 `bun` 프로세스 모두 실측 2026-12-08). 그래서 파일을 고친 뒤의 `eval` 검증은 커널을 `reset`한 뒤 한다.
  - 같은 `eval` 커널의 동기 호출(`Bun.spawnSync`)은 그 커널의 비동기 관측 루프(로그 tail·주기 표본)도 멈춘다. 시각을 재는 하위 프로세스는 `Bun.spawn`이나 별도 프로세스로 실행하고 관측 시각 차이를 지연 근거로 쓰지 않는다.
  - 별도 셸의 `export`는 IDE에서 시작한 빌드에 전달되지 않는다. Visual Studio의 [CMake preset](https://learn.microsoft.com/en-us/cpp/build/cmake-presets-vs)은 변수 확장 뒤 CMake를 호출하므로 target 의존 경로는 target 환경이나 toolchain 진입 파일에서 정한다.
  - bash 도구의 일반 호출은 내장 bash 엔진에서 돈다. OMP 19.0.1에서는 `name`(서비스)·`pty` 실행도 외부 셸이 아니라 omp 내장 셸을 별도 프로세스로 띄워 실행하고 세션의 환경·함수·별칭을 넘겨준다(v19.0.1 소스 `src/launch/services.ts`·`src/tools/bash.ts`의 `shellProcessCommand`, 확인 2026-11-20. 설치본 `omp://tools/bash.md`는 아직 `shellPath`의 외부 셸이라고 적는다). 그래서 `shellPath`를 두지 않은 Windows에서도 서비스의 `uname -s`가 `Windows_NT`였고 `bun`이 `C:\Users\…\.bun\bin\bun.exe`로 잡혔다(실측 2026-11-20). 서비스 셸이 의심되면 `uname -s`·`command -v <도구>`를 서비스로 한 번 실행해 확인한다. 이전 버전(18.14.2 실측)은 서비스를 외부 셸에서 띄워, PATH의 첫 `bash`가 WSL `C:\Windows\System32\bash.exe`이면 서비스가 WSL `/bin/bash`(cwd `/mnt/c/...`)에서 돌았다. 그때 WSL은 기본값으로 Windows PATH를 `/mnt/c/...` 형태로 덧붙이지만([`interop.appendWindowsPath`](https://learn.microsoft.com/en-us/windows/wsl/wsl-config#interop-settings)) 확장자를 보충하지 않으므로 Windows 실행 파일은 `bun.exe`처럼 확장자까지 붙여 부르고(`bun`은 찾지 못하고 `bun.exe`는 찾음, 실측: 2026-11-01), 그래도 찾지 못하면 `C:/` 경로가 아니라 `/mnt/c/...` 절대 경로로 부른다. 이렇게 띄운 Windows 프로세스에는 서비스 pty로 보낸 Ctrl+C(`\x03`)가 전달되지 않았으므로(실측: 2026-10-26) 자기 것임을 확인한 프로세스에 종료 신호를 보내는 다른 경로로 멈추고, 종료 로그와 남은 프로세스로 종료를 확인한다.
- OMP 18.18.2 이하의 Windows에서 bash 도구의 일반 호출은 `/dev/null`을 열지 못한다. `cmd 2>/dev/null`이 `cmd`를 실행하지 않은 채 상태 1로 끝나 `x=$(cmd 2>/dev/null)`이 빈 값이 되고 "일치 없음" 같은 거짓 음성 판정을 만든다(18.18.2 Windows 실측: 2026-11-09). 18.18.3에서 고쳐졌으므로([변경 내역](https://github.com/can1357/oh-my-pi/blob/main/packages/coding-agent/CHANGELOG.md), 확인: 2026-11-13, Windows 재실측은 하지 않음) 이 증상이 보이면 `omp --version`을 확인하고, 그 미만 버전에서는 버릴 출력을 `2>NUL`로 보내거나 작업 디렉터리의 로그 파일에 남긴다.
- bash 도구의 일반 호출은 한 세션의 지속 셸에서 돌아 작업 디렉터리는 턴마다 되돌아가도 `set -e`·`set -o pipefail`·`set -u` 같은 셸 옵션은 이후 호출에 남는다(OMP 18.20.0 macOS 실측: 2026-11-14, OMP 18.20.2·19.0.1 Windows 실측: 2026-11-15·2026-11-20). errexit가 남으면 뒤 호출에서 0이 아닌 상태로 끝난 명령(차이를 찾은 `diff`, 일치 없는 `grep`, `false`) 뒤의 명령줄이 오류 표시 없이 실행되지 않아, 반복문·비교 결과가 빠진 출력을 "차이 없음"이나 도구 결함으로 잘못 읽게 된다. 셸 옵션은 `( set -e; … )` 서브셸 안에서만 켜고, 이미 현재 셸에서 켰다면 `set +e +u +o pipefail`로 되돌린다. 출력이 예상보다 짧으면 `echo $-`로 옵션을 확인한다(Windows 실측에서 한 호출의 `set -e;` 뒤 `$-`에 `e`가 남음).
- bash 도구의 일반 호출에서는 `exec 3<>/dev/tcp/<host>/<port>` 같은 `/dev/tcp` 리디렉션이 동작하지 않는다. 서브셸과 `bash -c`는 `No such file or directory`로 실패하고, `/bin/bash -c`도 연결 결과를 출력하지 않는다(OMP 19.0.1 macOS 실측: 2026-11-20). 이 방식으로 짠 포트 프로브는 대상 상태와 무관하게 모두 실패로 기록되므로, 연결 시험에는 `nc -z`나 `curl`을 쓴다. 변경 중 연속성을 재는 프로브는 변경 전 기준선에서 성공하는지 먼저 확인한다. 컨테이너 안 bash는 해당하지 않는다.
- Windows의 bash 도구 일반 호출에는 `/dev/urandom`이 없다(`test -e /dev/urandom` 실패, OMP 19.0.1 Windows 실측: 2026-11-21). `x=$(od -An -N2 -tx1 /dev/urandom | tr -d ' ')` 같은 난수 생성은 오류 한 줄만 내고 빈 값을 돌려, 뒤 명령이 접미사 없는 경로를 만든다. 난수 접미사는 `printf '%04x' $((RANDOM % 65536))`나 `eval` JS의 `crypto.randomUUID()`로 만들고, 경로에 쓰기 전에 값이 비지 않았는지 확인한다.
- Windows에서 Git을 GitHub Desktop으로만 설치했으면 bash 도구에서 `git: command not found`가 나도 Git은 있다. Desktop 번들 Git은 PATH에 등록되지 않고 `%LOCALAPPDATA%\GitHubDesktop\app-<버전>\resources\app\git\cmd\git.exe`에 있으며(Desktop 3.7.2, Git 2.56.1 실측: 2026-12-06), 버전 폴더는 Desktop 갱신마다 바뀌므로 `app-*`로 찾아 그 호출에서만 PATH 앞에 붙인다. Git이 없다고 결론 내거나 Git이 필요한 절차를 건너뛰지 않는다.
- bash 도구의 `tar`는 PATH의 실행 파일이 아니라 셸 내장 명령이고(`type tar` → `shell builtin`) ZIP을 읽지 못해 정상 ZIP에도 `This does not look like a tar archive`로 실패한다(OMP 19.4.11 Windows 실측: 2026-12-10). 이 오류로 파일 손상을 결론 내지 않는다. Windows에서는 `tar.exe`(System32 bsdtar 3.8.9, libarchive)를 명시해 부르면 ZIP 목록·해제가 되고, 한국어 로캘에서는 UTF-8 플래그 없는 CP949 항목 이름도 한글로 풀린다(같은 실측).
- Windows에서 `wsl.exe [옵션] -- <명령>`은 나머지 명령줄을 배포판의 기본 셸에 그대로 넘기므로, 호출 쪽에서 한 인수로 인용한 `ctest -R 'a|b'`의 `|`·`;`·`$`도 Linux 셸이 다시 해석한다(파이프로 갈려 `b`를 찾지 못한 상태 127, 실측 2026-11-27). 인수를 그대로 전달하려면 기본 셸을 거치지 않는 `wsl.exe --exec <명령> <인수…>`를 쓴다(`wsl.exe --help`의 `--exec`·`--` 설명, 확인 2026-11-27).
- 신호로 종료된 `Bun.Subprocess`는 `exited`를 기다린 뒤에도 `exitCode`가 `null`이고 `signalCode`가 채워질 수 있다. `exitCode === null`만으로 실행 중이라 판정하지 않고 강제 종료를 정상 exit 0으로 바꾸지 않는다([Bun](https://bun.com/docs/runtime/child-process#exit-handling), 확인: 2026-10-18).
- Bun Shell(`$` 템플릿)은 `cmd > ${log} 2>&1`을 "expected a command or assignment but got: Redirect"로 거부하므로 표준 출력·오류를 한 파일로 모을 때는 `cmd &> ${log}`를 쓴다. 인수 배열은 `` $`${tool} ${args}` ``처럼 넘기면 원소마다 따로 인용된다. `.nothrow()`를 쓰면 이런 실패가 종료 코드로만 드러나므로 로그 파일이 실제로 채워지는지 함께 본다(Bun 1.4.3 확인: 2026-10-18).
- 하위 프로세스의 로그와 종료 코드는 실패를 그대로 드러내지 않을 수 있다. `Bun.spawn`의 `stdout`·`stderr`에 `Bun.file(path)`를 주면 기존 파일을 비우지 않고 앞에서부터 덮어써, 더 짧은 실행 뒤에 이전 로그의 꼬리가 남는다. 실행 전에 `await Bun.write(path, "")`로 비운다(Bun 1.4.3 macOS 실측: 2026-10-23). Blender `-b -P script.py`는 스크립트가 예외로 끝나도 종료 코드 0을 내므로 실패를 종료 코드로 잡으려면 `-P` 앞에 `--python-exit-code 1`을 둔다(Blender 5.2.2 `--help`와 실측: 2026-10-23).
- `eval`의 `browser` facade는 활성화된 경우에만 있으며 API는 `xd://eval/browser`를 읽는다. 정적 URL은 `read`가 우선이고, 로그인 벽·JS 챌린지에 막히면 막혔다고 결론 내기 전에 omp 자체 브라우저(`app: "own"`, relay 아님)로 연다. 위임 조사에도 `app: "own"`을 지정한다. 서브에이전트는 18.22.1부터 `app` 없는 `open`에서 relay·Tern·cmux를 건너뛰지만 설정된 `browser.cdpUrl`에는 붙으므로, `app`을 생략하면 그 주소의 사용자 브라우저 세션에서 돌 수 있다. OMP 18.19.0부터 자체 브라우저는 ABKit(WebKit) 엔진이 설치돼 있으면 headless WebKit, 없으면 관리 Chromium이고, WebKit 탭에서는 응답 본문을 읽을 수 없으므로 필요하면 `app: "chromium"`으로 연다. relay/CDP는 사용자의 실제 로그인 세션이므로 사용자가 연 페이지만 `browser.targets()`로 확인해 `target`을 지정하고 요청 없이 보이는 탭을 탐색하지 않는다. 18.19.0에서 `open`의 `app`은 문자열 하나(`"relay"`·`"chromium"`·CDP 주소·실행 파일 경로 등)가 되고 `app.target`은 최상위 `target`으로 옮겨졌으며, `allow_file_access`가 없어져 `file:` 페이지가 다른 로컬 파일을 읽을 수 있다. 출처를 모르는 HTML을 `file:`로 열지 않고, `file:`에서 된 로컬 파일 읽기를 웹으로 제공할 때의 증거로 쓰지 않는다(`omp://tools/browser.md`·[변경 내역](https://github.com/can1357/oh-my-pi/blob/main/packages/coding-agent/CHANGELOG.md), OMP 19.0.1 확인: 2026-11-20).
- `eval` 브라우저의 `tab.screenshot()`은 이미지 바이트가 아니라 임시 파일 경로 문자열(Windows `%TEMP%\omp-sshots-<id>.png`, 19.4.8에서는 `.webp`)을 돌려주고 그 임시 파일은 나중에 지워진다(OMP 19.5.1 Windows 실측, 2026-12-13). 그래서 `Bun.write(out, await tab.screenshot())`는 경로 문자열만 담은 수십 바이트 텍스트 파일을 만들고, 그 파일로 만든 SHA-256 기록도 검사를 통과한다. 캡처를 보존하려면 반환된 경로의 파일을 확장자에 맞춰 복사하고 매직 바이트·크기로 형식을 확인한다.
- 스케줄러·서비스가 실행 중에 직접 읽는 스크립트·설정은 `edit`로 여러 번 나눠 고치지 않는다. `edit`는 호출마다 파일을 저장하므로 그 사이의 실행이 반쯤 고친 파일을 읽고 실패하며, 그 회차의 동작(감시·복구 등)이 빠진다(launchd 주기 작업에서 `ReferenceError`로 한 회차가 빠진 실측: 2026-11-11). 먼저 작업을 멈추거나, 사본을 고쳐 검사한 뒤 `mv`로 한 번에 바꾼다.
- `omp` CLI는 모르는 첫 단어를 하위 명령 오류로 거부하지 않고 메시지로 받아 모델을 호출한다(`omp --help`의 `MESSAGES` 인자, OMP 18.20.0에서 `omp docs`가 모델 호출 한 번을 썼다, 확인: 2026-11-13). 하위 명령은 `omp --help`로 이름을 확인한 뒤 실행한다.
- 설치본 `omp://` 문서는 소스·변경 내역보다 늦을 수 있다. 18.20.0의 `omp://config-usage.md`는 18.18.8에서 바뀐 `PI_CODING_AGENT_DIR` 아래 `TITLE_SYSTEM.md`·사용자 agents·commands 탐색을 이전 동작으로 적고 있었다(확인: 2026-11-13). 문서와 변경 내역이 어긋나면 설치본 소스나 격리한 설정 폴더의 프로브로 판정한다. 소스를 읽기 전에 그 패키지의 `package.json` 버전이 `omp --version`과 같은지 확인한다. `omp`가 단일 실행 파일이면 Bun 전역 패키지 디렉터리(`~/.bun/install/global/node_modules/@oh-my-pi/pi-coding-agent`)가 이전 버전으로 남아 있을 수 있고(실행 파일 19.1.0·패키지 18.22.2, 실측 2026-11-23), 버전이 다르면 같은 버전 태그의 GitHub 소스(`https://raw.githubusercontent.com/can1357/oh-my-pi/v<버전>/packages/coding-agent/src/...`)로 판정한다.
- `eval` JS의 `commit` 초안에서 `d.commit(subject, body?, options?)`는 OMP 19.0.1에서 본문(문자열 또는 줄 배열)을 두 번째 인자나 옵션 `body`로 받고, 마지막 인자가 배열이 아닌 객체면 옵션(`body`·`fixes`·`amend`·`noVerify`·`silent`)으로 읽으며, 모르는 옵션 이름·위치 인자 초과·본문 중복 지정은 `TypeError`로 거부한다(v19.0.1 소스 `src/commit/selective/prelude.js`, 확인 2026-11-20). 18.22.0에서는 두 번째 인자가 옵션 객체만이어서 본문 배열을 넘기면 오류 없이 본문 없는 커밋이 되고 세 번째 인자의 `amend`도 무시돼 새 커밋이 쌓였다(실측: 2026-11-17). 버전과 무관하게 커밋 뒤 `git log -1 --format=%B`로 본문이 들어갔는지 확인하고, 푸시되기 전에 고친다.
- `ask` 폼의 응답은 `type="password"` 입력까지 도구 결과에 평문 JSON으로 실려 세션 기록에 남는다(가림 없음, 실측 2026-11-30). 토큰·비밀번호를 폼으로 받으면 받는 순간 노출된 것으로 보고 사용자에게 사용 뒤 폐기를 안내한다. 기록에 남기지 않아야 하는 비밀은 폼으로 묻지 않고 사용자가 대상 UI에서 직접 입력하게 한다.

## 긴 작업과 대기
- 정상 작업은 중간에 멈추거나 승인을 구하지 않고 끝까지 완료한다. 실패는 경과 시간이나 변하지 않는 로그가 아니라 프로세스 종료·오류 출력·교착·충족 불가 조건 같은 실제 근거로 판정하고(긴 링크·컴파일은 정상 중에도 진행 표시가 그대로다), 원인 확인 전에 같은 조건으로 재시도하지 않는다.

## 원본 보존
**원본의 바이트·의미·수락된 영역을 보존하고 요구된 차이만 결정적으로 바꾼다.** 예:
- `edit`는 UTF-8이 아닌 파일(CP949 주석이 섞인 소스 등)을 거부할 수 있다. 전체를 UTF-8로 다시 저장하지 않는다. 바꿀 줄이 ASCII이면 `eval`의 `js`에서 Latin-1 바이트 그대로 읽어 정확히 한 번 일치하는 줄만 치환하고 비ASCII 바이트 열이 전과 같은지 확인한다.
- 이미지의 정밀한 이동·표식 제거 같은 국소 수정을 생성 편집으로 반복하지 않는다. 생성 모델은 요청하지 않은 영역도 다시 해석해 이미 고친 결함을 되살린다. 기준 이미지 위에 바뀐 영역만 합성하고 이동은 픽셀 측정값으로 적용하며, 생성 결과를 다음 편집의 입력으로 연쇄하지 않는다.

## 작업용 스크립트와 실행 언어
사용자의 작업 방식 전반은 [방향](/direction.md)을 따른다.
- 새로 쓰는 작업용 자동화·분석·재현·스모크 스크립트는 TypeScript(`.ts`)로 저장하고 `bun <파일.ts>`로 실행한다. 위치는 [워크플로](/workflow.md)의 작업 디렉터리를 따른다. 기존 제품 코드·프로젝트 테스트·빌드 도구를 이식하라는 뜻은 아니다.
- 전용 도구 → 기존 프로젝트 명령·CLI → 파일이 필요 없으면 `eval`의 `language: "js"`(Bun) → 보존·재실행이 필요하면 `.ts` 순으로 고르고, 스크립트 하나 때문에 npm 패키지·가상환경을 추가하지 않는다.
- Python 지원은 선택 사유가 아니다. 편의·습관으로 `eval language: "py"`·`python -c`·새 `.py`로 바꾸지 않고 같은 작업의 코드를 언어 사이에 나누지 않는다. 다른 언어는 사용자 지정, 기존 프로젝트의 언어·실행 환경, 필수 도구의 런타임 제약이 있을 때만 쓰고 근거와 최소 범위를 밝힌다. Bun이 필요한데 없으면 설치·대체의 승인을 받으며 Python으로 조용히 대체하지 않는다.
- TypeScript 6.0부터 `compilerOptions.types`의 기본값이 `[]`라 `node_modules/@types`의 패키지를 자동으로 포함하지 않는다. Bun 프로젝트의 `tsconfig.json`에는 `@types/bun`을 설치하고 `"types": ["bun"]`도 넣는다. 빠지면 타입 검사와 언어 서버가 `Cannot find name 'Bun'`을 낸다([TypeScript 6.0](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html), [Bun](https://bun.com/docs/typescript-6), TypeScript 7.0.2 실측: 2026-12-07).
