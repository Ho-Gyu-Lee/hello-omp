# omp 다중 PC 자동 설정

다른 로컬 PC(macOS/Linux/Windows)에 같은 omp 환경을 재현하는 부트스트랩이다. 설정의 목적은 에이전트가 사용자와 같은 지식을 갖게 하는 것이 아니라, **모델의 기본 선택을 사용자의 방향으로 바꾸고 모델에 부족한 지식을 채우는 것**이다. 모델이 이미 정확히 아는 일반 지식과 일회성 작업 기록은 쌓지 않는다.

## 구성

```
hello-omp/
  setup.sh / setup.ps1     OS별 부트스트랩 (사전 점검 후 8단계 배포)
  config/settings.conf     OMP 설정 키의 단일 소스: 역할별 모델·fallback·advisor·표시·도구 승인·격리·이미지 생성
  config/lsp.json          OMP 기본 정의에 없는 언어 서버의 공유 정의 (→ <configdir>/.lsp.yml)
  rules/RULES.md           모든 에이전트(서브에이전트 포함)에 매 요청 적용되는 공통 방향 (sticky rule)
  rules/AGENTS.md          메인 세션 전용 규칙: 소통·질문·검증·독립 검토·지식 기록
  rules/WATCHDOG.md        advisor 전용 지침 (한국어 노트, 근거 없는 빈 노트 금지, 처리량·위험 실행·중단 지시 감시)
  rules/PERSONALITY.md     메인 세션의 기본 personality 블록을 대신하는 한국어 문체·처리량 기준
  rules/TITLE_SYSTEM.md    세션 제목을 한국어로 짓는 제목 생성 프롬프트
  ttsr/                    TTSR 알림 규칙 → <configdir>/rules/ (현재 없음, 배포·정리 경로만 유지)
  model-instructions/      모델별 추가 지침 → <configdir>/model-instructions/ (OMP 19.8.7+, GPT-6.2·6.3의 최종 답변 공개 지침)
  okf/                     OKF 지식 번들 소스 (필요할 때 읽는 방향·규칙·비자명 사실)
  commands/                슬래시 명령 /interview, /arch-review, /project-map, /cleanup
  skills/                  archify, goldfish-review, knowledge-sync, project-map
  extensions/              런타임 확장 (dangerous-tool-guard, AdvisorFinalAnswer)
  scripts/                 validate-okf, deploy-okf, deploy-skills, setup-lsp, sync-managed, FillOkfPaths, usage-report
  AGENTS.md                이 레포에만 적용하는 프로젝트 지침
  agents/                  사용자 정의 에이전트 design-reviewer, design-drafter (그 밖은 빌트인 + 역할별 모델)
```

## 지식이 에이전트에 닿는 경로

```mermaid
flowchart LR
  R[RULES.md<br/>공통 방향] -->|매 요청| M[메인 세션]
  R -->|매 요청| S[서브에이전트]
  A[AGENTS.md<br/>메인 전용] -->|세션 시작| M
  B[rules/okf-*<br/>개념별 rulebook] -->|목록·경로·설명 매 요청| M
  B -->|목록·경로·설명 매 요청| S
  T[rules/okf-*-on-edit<br/>apply_on_edit 개념] -->|일치 파일 편집 시 본문 주입| M
  T -->|일치 파일 편집 시 본문 주입| S
  P2[PERSONALITY.md·TITLE_SYSTEM.md] -->|세션 시작| M
  O[OKF 개념 본문<br/>direction·style·workflow…] -->|필요할 때 읽음| M
  O -->|필요할 때 읽음| S
  P[프로젝트 레포<br/>AGENTS.md·결정 기록·용어집] -->|그 프로젝트에서| M
```

| 층 | 내용 | 크기 원칙 |
|---|---|---|
| `RULES.md` | 코드 표기(PascalCase·줄·빈 줄), 구현 선택 순서, 멀티스레드 관점, 작업 기본값(TS+Bun·작업 파일 위치·증거·실행 경계), OKF 진입점 | 짧게. 매 요청 비용 |
| `AGENTS.md` | 한국어 존댓말·보고 형식, 질문과 요구 정렬, 정확성·보안 경고, 위험에 비례한 독립 검토, 프로젝트 지도 트리거, 지식 기록 기준 | 메인 세션에만 로드 |
| `PERSONALITY.md` | omp 기본 personality(영어 단문·조각 문체)를 대신하는 한국어 완결 문장·결론 우선·처리량 기준 | 메인 세션에만. 서브에이전트는 personality가 없어 `RULES.md`의 「언어」를 따른다 |
| `TITLE_SYSTEM.md` | 세션 제목을 한국어로 짓게 한다(`title.generator=tiny`의 제목 모델에 적용) | 제목 생성 호출에만 |
| `okf/` | [사용자 개발 방향](okf/direction.md), 코딩 스타일, 워크플로, 도메인별 비자명 사실 | 작업에 맞는 개념의 본문을 읽음 |
| `<configdir>/rules/okf-*` | setup·`--record`가 개념마다 생성하는 rulebook 규칙(이름과 `제목 (/개념 경로) — 설명`이 매 요청 시스템 프롬프트에 나열, 본문은 `rule://`)과, `apply_on_edit`가 있는 개념의 편집 시 자동 주입 규칙. 규칙 이름은 `/`를 `-`로 바꿔 경로로 되돌릴 수 없으므로 설명에 개념 경로를 함께 싣는다 | 품질 우선: 개념 목록을 매 요청 보인다 |
| `ttsr/` → `<configdir>/rules/` | 메인 세션 전용 TTSR 알림의 배포 경로. 현재 규칙은 없다. 예전 `design-review-reminder`는 첫 편집마다 출력을 끊고 설계 검토를 다시 묻게 해 과잉 절차를 부추겨 지웠고, setup의 관리 항목 정리가 배포본을 옮겨 둔다 | 규칙이 생기면 세션당 1회 |
| `model-instructions/` → `<configdir>/model-instructions/` | frontmatter `models` glob에 맞는 모델이 활성일 때만 시스템 프롬프트의 지정 절에 붙는 모델별 지침(OMP 19.8.7+). 현재는 GPT-6.2·6.3에 Codex 앱이 넣는 최종 답변 공개 문장 하나다 | 해당 모델의 요청에만 |
| 프로젝트 레포 | 그 프로젝트의 현행 지침(`AGENTS.md`)·결정 기록·용어집 | 작업 이력·검증 기록은 쓰지 않음 |

OMP 19.0.1에서 task 서브에이전트는 `AGENTS.md`를 상속하지 않고 rule(`RULES.md`·`rules/*` 포함)은 받는다(`omp://system-prompt-customization.md`, `omp://rulebook-matching-pipeline.md`, 확인 2026-11-20). 그래서 서브에이전트에도 필요한 방향은 `RULES.md`에 두고, OKF 개념은 `okf-*` 규칙으로 서브에이전트에도 보인다.

기록 기준은 [OKF 학습 축적](okf/learning/accumulation.md)이 정본이다. 후보마다 "이 문장이 없으면 모델이 다르게 행동하는가 / 다시 쓰이는가 / 기존 원리로 설명되지 않는가"를 묻고 셋 다 통과한 사용자 방향과 비자명 사실만 기록한다. 실수는 사건이 아니라 위반한 원리로 기록한다. 개념의 frontmatter `description`이 `index.md` 항목 설명의 정본이며, 고친 뒤 `bun scripts/validate-okf.ts --fix okf`가 항목 문구를 맞춘다.

## 사용

전제: **OMP 19.9.0 이상**(`media.enabled`를 지원하는 첫 버전이며 이보다 낮으면 setup이 사전 점검에서 중단한다. 역할·모델 계약은 19.8.8에서 확인했다), **Bun 1.2.21 이상**(`validate-okf.ts`가 `Bun.YAML` 사용)이 PATH에 있어야 한다. setup은 자동 업그레이드하지 않는다. 교차 provider fallback을 쓰려면 두 provider의 유효 인증이 필요하다([구독과 인증의 경계](okf/agents/guide.md#구독과-인증의-경계)).

```sh
# macOS / Linux
sh setup.sh
```

```powershell
# Windows
.\setup.ps1
```

배포한 지침은 **새 세션**부터 적용된다. 이미 열린 세션은 이전 지침을 계속 쓰므로 `omp`를 다시 시작한다.

역할별 모델·추론 강도·fallback은 `config/settings.conf`가 정본이다. 메인·계획·구현 `task`는 Anthropic Opus이고 정밀 검토(`reviewer`·`security-reviewer`)는 OpenAI GPT-6.2 Astra라 메인과 구현을 교차 검토한다. 메인·계획·정밀 검토·구현은 `xhigh`, 디자인·화면 분석·advisor는 `high`, 탐색·커밋은 `medium`, 제목·메모리·작업 위젯은 `low`이며 각 chat 역할에 다른 provider의 fallback을 같은 강도로 하나 둔다. `design-drafter`와 에스컬레이션의 첫 단계는 Opus 5.6 `max`이고, 자식의 추론 강도가 부모 강도에 눌리지 않도록 `task.capEffortAtParent=false`로 둔다. `premium` 역할(Fable)은 task 호출의 `model` 지정 근거로만 두며 역할 자체의 fallback은 없다. task 호출의 `model` 지정은 Fable·Astra·Opus만 허용한다. 메인 세션은 Fable을 에스컬레이션의 마지막 단계(Opus 5.6 max로도 원인이 열린 경우, 사용자 지정)와 Astra를 쓸 수 없을 때의 검토 예외에만 쓰고, Fable 주간 칸이 주간 경과율보다 높거나 Anthropic 주간 한도가 80% 이상이면 승인을 받는다. GPT-6.2·6.3 모델에는 `model-instructions/`로 Codex 앱이 넣는 최종 답변 공개 지침을 더한다. 되돌리기 비싼 설계 선택이 남은 구현은 설계 검토로 설계를 확정한 뒤 맡긴다. 검토자는 검토 대상을 쓴 모델과 다른 provider로 돌린다(기준은 `rules/RULES.md`). 사용률·경과율과 provider·모델·에이전트별 소비는 `bun scripts/usage-report.ts`로 본다. 배정 이유는 [에이전트 가이드](okf/agents/guide.md#현재-배정의-이유)를 본다. 적용값은 `omp config list`로 확인한다. 현재 대화의 모델만 바꿀 때는 `/switch <provider/model:effort>`를 쓴다(`/model`은 선택기라 인자를 받지 않는다).

비동기 advisor는 작업 중 위험·과잉 절차 감시용으로 켜 둔다(`advisor.enabled=true`). 독립 검토를 대신하지 않는다([워크플로](okf/workflow.md#독립-검토-시점과-최종-응답)). 최종 답변 뒤에 온 advisor 지적을 받아 이어 쓰는 답변이 앞 답변을 대체하는 통합 최종본이 되도록 `extensions/AdvisorFinalAnswer.js`가 그 요청의 모델 입력에만 형식 지침을 붙인다. 같은 지침을 상시 지침(`rules/AGENTS.md`)에 두었을 때는 긴 세션에서 지켜지지 않은 사례가 있었다.

`eval`의 미디어 생성은 켜 두고(`media.enabled=true`, OMP 19.9.0에서 `generate_image.enabled`를 대신한다) `image` 역할을 구독 경로의 `openai-codex/gpt-image-2`로 고정하며 fallback을 두지 않는다. API 과금 경로로 자동 전환되지 않게 하려는 것으로, 이유와 한계는 [에이전트 가이드](okf/agents/guide.md#현재-배정의-이유)를 본다.

## 언어 서버(LSP)

OMP는 서버 명령이 해석되고(프로젝트 로컬 bin을 먼저, 그다음 PATH) OMP를 시작한 디렉터리에 root marker가 있을 때 언어 서버를 켠다. clangd·rust-analyzer·gopls·pyright와 TypeScript/JavaScript의 `tsc --lsp`·typescript-language-server는 OMP 기본 정의가 있어 설치만 하면 되고, 기본 정의에 없는 csharp-ls는 `config/lsp.json`이 정의한다.

- **공유 정의:** setup 8단계가 `config/lsp.json`을 `<configdir>/.lsp.yml`로 쓴다. OMP는 같은 폴더에서 `lsp.json` > `.lsp.json` > `lsp.yaml` > `.lsp.yaml` > `lsp.yml` > `.lsp.yml` 순으로 우선하고 서버마다 필드 단위로 덮어쓰므로, PC별 값은 `<configdir>/lsp.json`에 바꿀 필드만 쓴다(예: `{"servers": {"csharp-ls": {"args": []}}}`). `.lsp.yml`을 직접 고치면 다음 setup이 되돌린다. 첫 줄이 관리 표식이 아닌 `.lsp.yml`이 이미 있으면 사용자 파일로 보고 사전 점검에서 멈추므로, 그 내용을 `lsp.json`으로 옮기고 지운 뒤 다시 실행한다. 다른 도구의 설정 폴더(`~/.claude` 등)나 홈의 `lsp.*`에 같은 서버의 같은 필드가 있으면 공유 정의가 이긴다.
- **점검:** setup은 도구 체인이 있는 언어(C/C++는 컴파일러, Rust는 rustup, Go는 go, Python은 python, C#은 .NET SDK, TypeScript/JavaScript는 node 또는 bun)마다 PC 전역의 서버 명령이 실제로 실행되는지 보고하고, 실패해도 계속 진행한다. rust-analyzer는 PATH의 명령과 설치된 rustup 툴체인마다 따로 판정한다. Windows에서는 현재 셸의 PATH와 레지스트리 PATH를 따로 확인해, 새 터미널에서만 보이는 서버는 재시작 안내와 함께 통과로 본다. 프로젝트 로컬 실행 파일(`node_modules/.bin`, `.venv` 등)과 프로젝트별 서버 선택은 점검하지 않는다.
- **설치:** `bun scripts/setup-lsp.ts --install`이 실행에 실패한 서버만 설치한다. rust-analyzer는 `rustup component add`, gopls는 `go install`, pyright·typescript·typescript-language-server는 `npm install -g`(Node.js 필요), csharp-ls는 `dotnet tool install -g`, clangd는 Windows에서 winget을 쓴다. macOS clangd는 Xcode Command Line Tools, Linux clangd는 배포판 패키지로 직접 설치한다. 도구 체인 자체는 설치하지 않는다. 설치 뒤에는 새 터미널에서 OMP를 다시 시작한다.
- **언어 선택:** 감지 결과와 다르게 하려면 `<configdir>/lsp-languages.json`에 `{"python": false, "cpp": true}`처럼 쓴다. `true`는 감지와 무관하게 점검하고 `false`는 제외한다. PC마다 두는 파일이라 레포에 넣지 않는다.
- **C# 서버:** omnisharp와 csharp-ls가 둘 다 설치되면 OMP 기본 순서대로 omnisharp가 선택된다. csharp-ls를 쓰려면 `<configdir>/lsp.json`에 `{"servers": {"omnisharp": {"disabled": true}}}`를 쓴다.
- **rustup 툴체인:** 점검 뒤 rustup이 새로 받은 툴체인(프로젝트의 `rust-toolchain.toml` 등)에는 rust-analyzer가 없을 수 있다. 그 프로젝트가 허용하면 `rust-toolchain.toml`에 `components = ["rust-analyzer"]`를 넣고, 아니면 `--install`을 다시 실행한다.
- **TypeScript 서버:** OMP는 프로젝트의 `tsc`(`node_modules/.bin`, 없으면 PATH)가 TypeScript 7 이상이면 `tsc --lsp`를, 6 이하면 typescript-language-server를 쓴다. 전역 `tsc`는 로컬 TypeScript가 없는 프로젝트용이라 점검은 `tsc --lsp`가 응답해야 통과하고, typescript-language-server는 TypeScript 6 이하를 고정한 프로젝트용이다. 두 서버 모두 실행에 Node.js가 필요하다. root marker는 `package.json`·`tsconfig.json`·`jsconfig.json`이라 이 파일이 없는 폴더의 단독 Bun 스크립트에서는 서버가 켜지지 않는다. Bun 전역(`Bun`·`bun:*`)의 타입은 `@types/bun`을 설치하고 `tsconfig.json`의 `compilerOptions.types`에 `"bun"`을 넣어야 잡힌다. TypeScript 7.0.2에서는 `@types/bun` 설치만으로는 `Cannot find name 'Bun'`이 났다.
- **확인 범위:** `.lsp.yml` 배포와 `lsp.json` 필드 재정의는 OMP 19.4.7에서, Windows의 npm `.cmd` 서버 실행은 Bun 1.4.5에서 확인했다. TypeScript 서버 선택(전역 TypeScript 7.0.2의 `tsc --lsp`, 로컬 TypeScript 5.9.3의 typescript-language-server)은 OMP 19.4.7에서 확인했다. 다른 버전에서는 프로젝트 디렉터리에서 OMP의 `lsp status`로 서버가 잡히는지 확인한다.

## 명령과 스킬

| 입력 | 하는 일 |
|---|---|
| `/interview [대상]` | 기능·설계를 결정 트리로 끝까지 정렬한다. 질문마다 추천 답을 붙이고, 확정된 용어·결정은 프로젝트 문서에 남긴다. 이해가 맞았다고 확인하기 전에는 구현하지 않는다. |
| `/arch-review [범위]` | 다음 변경을 어렵게 만드는 구조 마찰(얕은 모듈·소유 경계 누수·같은 지식의 중복 구현·테스트하기 어려운 곳)을 찾아 후보만 보고한다. 코드는 사용자가 고른 후보만 이후에 고친다. |
| `/project-map`, `/project-map status` | 프로젝트 책임·상태·할 일 지도를 만들거나 갱신한다. `status`는 읽기 전용. 기준은 [프로젝트 지도와 작업 동기화](okf/project-navigation.md)와 [화면 설계](okf/project-map-design.md). |
| `/cleanup`, `/cleanup preview`, `/cleanup all` | 작업 산출물을 목록·승인 기반으로 정리한다. `.omp-artifacts/<작업-ID>/`와 `<홈>/omp-work/<짧은 이름>/` 작업 폴더는 폴더 단위로 승인받아 통째로 지우고, `all`은 그 밖에 흩어진 큰 폴더와 프로젝트의 정리 명령까지 한 표로 보인다. 그 밖의 파일·외부 경로·설정 원복·리소스 종료는 생성 근거로 항목마다 판정한다. `all`은 탐색 확대일 뿐 전체 삭제 승인이 아니다. 정본은 [`commands/cleanup.md`](commands/cleanup.md). |
| `/skill:knowledge-sync` | 원격에 푸시된 지식·설정을 로컬 작업과 로컬 지식을 지키며 병합하고 setup을 실행한다. push·rebase는 하지 않는다. 적용 완료 기록은 설정 폴더의 `.knowledge-sync-applied.json`에 남기므로 작업 폴더를 지워도 다음 실행에 영향이 없다. |
| `/skill:archify …` | 아키텍처·흐름을 인터랙티브 HTML 다이어그램으로 만든다. 일반 작업에서 HTML을 자동 생성하지 않는다. |
| (자동) `goldfish-review` | 설계 선택이 결과를 좌우하는 작업([워크플로](okf/workflow.md#독립-검토-시점과-최종-응답): 여러 모듈 새 기능 통합, 버전 이식, 되돌리기 비싼 미결 대안)이면 에이전트가 지시 없이 사용한다. 짧은 설계 문서를 대화 맥락이 없는 `design-reviewer`가 검토하며 기본은 한 단계, 재검토는 1회까지다. 한 가지 목적의 스크립트·한 지점 수정에는 쓰지 않지만, 되돌리기 비싼 설계 선택이 남으면 작업 형태와 무관하게 쓰고 상위 모델 지정(Opus max·Fable)이 이를 대신하지 않는다. 직접 부를 때는 `/skill:goldfish-review`(사용자가 요청하면 전체 경로). 출처는 [Elephant-Goldfish Model](skills/goldfish-review/UPSTREAM.md). |

명령 파일은 세션 시작과 cwd 변경 때 발견된다. 실행 중인 세션에서는 `/reload`로 갱신한다. 작업 디렉터리의 `.omp/commands/`에 같은 이름이 있으면 그쪽이 우선한다.

## 배포 순서 (setup이 수행)

사전 점검(하나라도 걸리면 설정을 바꾸기 전에 중단): `omp`·`bun` PATH, `media.enabled` 지원(OMP 19.9.0 이상), `<configdir>`가 레포 루트와 다른지, `deploy-skills.ts --check`(OKF·스킬 경로 겹침), `deploy-okf.ts --check`(로컬 지식 검증·이전 setup의 삭제 감지·레거시 이관 충돌·생성할 `okf-*` 규칙 이름이 개념끼리 겹치거나 `okf_source` 없는 사용자 규칙(`.md`·`.mdc`)과 겹치는지·`rules` 디렉터리나 `okf-*` 규칙이 링크인지), `setup-lsp.ts --check`(`config/lsp.json` 서버 정의 형식, `lsp-languages.json` 값, `<configdir>/.lsp.yml`이 관리본인 일반 파일인지).

1. **설정:** `config/settings.conf`의 키를 `omp config set`으로 적용한다.
2. **글로벌 룰:** `rules/AGENTS.md`·`rules/RULES.md`·`rules/WATCHDOG.md`·`rules/PERSONALITY.md`·`rules/TITLE_SYSTEM.md` → `<configdir>/`(각 기존 파일은 최초 1회 `.bak`). `AGENTS.md`·`RULES.md`의 자리표시자 `__OKF_DIR__`(배포본)·`__OKF_SOURCE_DIR__`(소스)를 절대경로로 바꾼다. 다른 자리표시자는 없으므로 레포 루트가 필요하면 `__OKF_SOURCE_DIR__/..`로 쓴다. `TITLE_SYSTEM.md`는 OMP가 일반 config base(기본 `~/.omp/agent`)에서 찾는다. OMP 18.18.7 이하에서는 `PI_CODING_AGENT_DIR`이 그 위치를 바꾸지 않아 이 변수로 격리 배포하면 제목 프롬프트가 적용되지 않고, 18.18.8부터는 그 위치도 이 변수를 따른다(설치본 `src/config.ts`와 18.20.0 실측, 확인 2026-11-13. `omp://config-usage.md`에는 이전 동작이 남아 있다). setup은 이 변수가 있으면 버전과 무관하게 경고한다. `ttsr/*.md` → `<configdir>/rules/`(같은 이름 덮어씀, `okf-*` 생성 규칙과 다른 이름). `model-instructions/*.md` → `<configdir>/model-instructions/`(같은 이름 덮어씀).
3. **OKF:** `validate-okf.ts`로 소스를 검사한 뒤(concept frontmatter, `index.md`의 섹션 제목과 항목 title·description 일치, 루트 index에서의 도달성, `log.md` 날짜 제목 형식·최신순) `deploy-okf.ts`가 공개 번들을 `<configdir>/okf/`에 제자리 갱신한다. 레포에서 사라진 공개 파일은 지우고 `<configdir>/okf/learned/`의 로컬 concept은 건드리지 않는다. `learned/index.md`만 레포 틀과 로컬 concept의 frontmatter로 다시 만든다. 이어서 배포본의 모든 개념을 `<configdir>/rules/okf-*.md` 규칙으로 생성하고 사라진 개념의 규칙은 지운다. `okf_source`가 없는 사용자 규칙은 건드리지 않으며, 같은 이름이면 중단한다.
4. **확장:** `extensions/*.{js,ts}` → `<configdir>/extensions/`.
5. **에이전트(있을 때만):** `agents/*.md` → `<configdir>/agents/`.
6. **명령:** `commands/*.md` → `<configdir>/commands/`. 다른 사용자 명령은 보존한다. 명령·스킬은 자리표시자를 치환하지 않으므로 OKF가 필요하면 전역 지침의 OKF 절대경로를 가리킨다.
7. **스킬:** `skills/<name>/` → `<configdir>/skills/<name>/`. 동일본은 생략하고, 다른 기존본은 `<configdir>/.skill-backup-<고유값>/`에 보존한 뒤 교체한다.
8. **LSP·관리 항목 동기화:** `setup-lsp.ts`가 `config/lsp.json`을 `<configdir>/.lsp.yml`로 배포하고 언어 서버를 점검한다([언어 서버](#언어-서버lsp)). 이어서 `sync-managed.ts`가 배포 기록 `<configdir>/.hello-omp-managed.json`을 갱신한다. 레포에서 사라진 설정 키는 setup이 적용한 값 그대로일 때만 `omp config reset`하고, 사라진 확장·에이전트·명령·TTSR 규칙·모델별 지침·스킬은 바뀌지 않았을 때만 `<configdir>/.managed-retired-<stamp>/`로 옮긴다. 모든 키가 `omp config list --json`과 일치하는지 검증한다.

2단계의 `AGENTS.md`·`RULES.md`와 5단계의 에이전트 파일은 `scripts/FillOkfPaths.ts`가 자리표시자를 바꿔 쓰고, 나머지 파일은 그대로 복사한다.

`<configdir>`는 `omp config path`로 해석한다(기본 `~/.omp/agent`, `PI_CODING_AGENT_DIR`로 재지정, 이름 있는 프로필은 `~/.omp/profiles/<name>/agent`이고 `PI_CODING_AGENT_DIR`을 무시). setup이 만든 `.bak`·`.skill-backup-*`·`.managed-retired-*`·`.okf-local/`은 자동 삭제하지 않는다.

### 공개 지식과 로컬 지식

- **공개 지식:** 이 레포의 `okf/`에서 고치고 setup으로 배포한다. 배포본만 고치면 다음 setup에서 되돌아간다.
- **로컬 지식:** 공개하기 어려운 개인 선호와 검토 중인 지식만 `<configdir>/okf/learned/`에 직접 둔다(이 PC 전용, 동기화 안 됨). 레포 `okf/learned/`에 두지 않는다. `git merge`·`git pull`은 기본값 `--overwrite-ignore`로 같은 경로의 무시된 파일을 덮어쓰기 때문이다. 만들거나 고치거나 지운 뒤에는 `bun scripts/deploy-okf.ts --record <configdir>`로 검사하고 `learned/index.md` 목록을 다시 만든다.
- **삭제 감지와 복원:** 커밋 `92b4987` 이전 setup은 `<configdir>/okf`를 지운 뒤 복사했다. 새 setup은 배포 마커와 `.okf-local/` 이력으로 그런 삭제를 감지하면 중단하며, `bun scripts/deploy-okf.ts --restore <configdir>`로 복원한 뒤 다시 실행한다. `--record` 뒤의 의도적 삭제는 되살리지 않는다.
- **프로젝트 지식:** 프로젝트 한정 결정·용어는 그 프로젝트 레포의 문서에 둔다.

## 안전한 테스트 (실제 설정 미변경)

`OMP_PROFILE=default`와 `PI_CODING_AGENT_DIR`을 이 레포의 `.omp-artifacts/<작업-ID>/config`로 지정해 격리 배포한다. 이름 있는 프로필은 `PI_CODING_AGENT_DIR`을 무시하므로 `omp config path`가 격리 경로인지 먼저 확인하고 다르면 중단한다. 검증 배포본은 자동 삭제하지 않는다. 메인 clone에서 실행하면 clone의 `okf/learned/`에 남은 레거시 파일이 격리 설정 폴더로 복사될 수 있다(실제 설정 폴더는 바뀌지 않음). OMP 18.18.7 이하에서는 격리 경로에 복사한 custom agent가 발견되지 않아 실행 검증이 되지 않는다(18.18.8부터 사용자 수준 agents·commands 탐색이 `PI_CODING_AGENT_DIR`을 따른다, 확인 2026-11-13).

```sh
# macOS / Linux
(
  export OMP_PROFILE=default
  export PI_CODING_AGENT_DIR="$PWD/.omp-artifacts/<작업-ID>/config"
  mkdir -p "$PI_CODING_AGENT_DIR"
  [ "$(CDPATH= cd "$(omp config path)" && pwd -P)" = "$(CDPATH= cd "$PI_CODING_AGENT_DIR" && pwd -P)" ] || exit 1
  sh setup.sh
)
```

```powershell
# Windows
$oldProfile = $env:OMP_PROFILE
$oldAgentDir = $env:PI_CODING_AGENT_DIR
try {
  $env:OMP_PROFILE = 'default'
  $env:PI_CODING_AGENT_DIR = Join-Path $PWD '.omp-artifacts/<작업-ID>/config'
  if ([IO.Path]::GetFullPath((omp config path).Trim()).TrimEnd([char[]]'\/') -ne [IO.Path]::GetFullPath($env:PI_CODING_AGENT_DIR).TrimEnd([char[]]'\/')) { throw 'unexpected config path' }
  .\setup.ps1
} finally {
  $env:OMP_PROFILE = $oldProfile
  $env:PI_CODING_AGENT_DIR = $oldAgentDir
}
```
