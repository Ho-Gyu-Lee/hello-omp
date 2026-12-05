---
type: Reference
title: 서브에이전트 위임
description: 직접 처리와 위임의 경계, 위임 계약(AGENTS.md 비상속·소유·수락 기준), 여러 안의 후보별 독립 생성, 격리·독립 clone, 번들 에이전트 도구 경계와 반환 결과 수락. task로 작업을 위임하거나 반환 결과를 수락하기 전에 읽는다.
tags: [tools, subagents, task, parallel, ownership, verification, alternatives]
timestamp: 2026-11-20T00:00:00Z
---

# 서브에이전트 위임

## 직접 vs 위임
- 단순 조회와 범위가 명확한 작업은 직접 처리하고 호출 횟수만으로 위임하지 않는다. 넓고 미확인인 읽기 전용 조사, 서로 독립인 실질 작업, 메인 컨텍스트를 과도하게 차지할 자료는 분리하고 병렬 위임은 같은 배치에 묶는다. 독립 검토의 필수 시점은 [워크플로](/workflow.md)를 따른다.
- 위임 단위는 문제 유형이 아니라 맥락으로 자른다. 나머지 시스템에서 받을 입력이 적고 짧은 결과만 돌려주는 일(독립 조사 경로, 인터페이스가 고정된 별도 구성 요소의 구현, 맥락 없는 검증)을 맡긴다. 앞 단계 산출물을 다음 단계가 이어받거나 같은 데이터를 고치는 연쇄 단계(예: 프로토콜 정의 다음 서비스, 그다음 연결과 권위 처리)는 단계마다 새 서브에이전트로 나누지 않고 한 소유자에게 맡긴다. 단계마다 나누면 자식마다 같은 코드를 처음부터 다시 읽고 요약 전달에서 세부가 빠진다. 다른 모델을 쓰려는 위임도 같은 기준으로 자른다. 근거는 Anthropic의 [When to fold subagents into your main agent loop](https://claude.com/resources/articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop)(2026-10-22)로, 문제 유형별 분할은 전달마다 정확도가 떨어지는 전화 게임이 되고 서브에이전트는 맥락 비대·버릴 수 있는 새 맥락의 병렬 작업·도구 선택 실패나 지시 충돌이 있을 때 쓰라고 한다.
- 번들 에이전트의 도구는 서로 다르다(OMP 19.0.1 `omp agents unpack --dir <별도 디렉터리> --json`, 확인: 2026-11-20). `scout`은 `read`·`find`·`grep`·`glob`·`ast_grep`·`web_search`뿐이라 명령 실행(`git diff`·`--version`·빌드)이 필요한 확인을 맡길 수 없다. `reviewer`는 `bash`·`lsp`가 있지만 `write`·`edit`가 없고 `security-reviewer`는 `bash`도 없다. 그래서 커밋 범위를 `security-reviewer`에 맡길 때는 `git diff` 결과를 파일로 저장해 그 경로를 넘긴다. 명령만 적어 주면 검토자는 현재 파일의 일부만 읽고 범위가 빈 채로 완료를 반환한다(2026-11-26). 검토 결과를 파일로 보존해야 하면 통합 담당자가 반환 본문을 그대로 저장하고 저장자를 표시한다.

## 위임 계약
- **task 서브에이전트는 `AGENTS.md`를 상속하지 않는다**(OMP 19.0.1 `omp://system-prompt-customization.md` 세션별 표: Task subagent — AGENTS.md Not inherited, 확인: 2026-11-20). 이 설정은 모든 에이전트 공통 지침을 `RULES.md`(always-apply 규칙)로 배포해 서브에이전트에도 적용하므로 위임 context에 그 공통 지침은 반복하지 않는다. context에는 작업 고유 제약·write-set 소유·수락 기준과, 메인 `AGENTS.md`나 프로젝트 `AGENTS.md`에만 있고 작업에 필요한 규칙·실행 금지·환경 제약을 필요한 만큼 명시한다. 이 문서들은 자식에게 가지 않는다.
- 거르는 기준은 파일 이름이다. 같은 디렉터리에 `AGENTS.md`와 `CLAUDE.md`가 함께 있으면 OMP는 `AGENTS.md`만 로드하므로, 둘을 심볼릭 링크로 묶으면 메인은 지침을 받고 서브에이전트는 받지 못한다. Codex·Claude Code와 지침을 공유하는 저장소에서 서브에이전트까지 받게 하려면 정본을 `AGENTS.md`에 두고 `CLAUDE.md`는 `@AGENTS.md` 한 줄, 프로젝트 `.omp/config.yml`에 `disabledExtensions: [context-file:project:AGENTS.md]`를 둔다. 그러면 OMP는 `CLAUDE.md`를 로드하며 가져온 본문이 서브에이전트까지 간다(OMP 18.20.2 실측, 2026-11-16). 공유 저장소에서 `.omp/`를 다루는 방식은 [사용자 개발 방향](/direction.md)을 따른다. Codex는 프로젝트 `AGENTS.md` 묶음을 기본 32 KiB까지만 읽는다([Codex AGENTS.md](https://developers.openai.com/codex/guides/agents-md) `project_doc_max_bytes`, 확인 2026-11-16).
- 지시가 금지된 실행을 유도하지 않는지 보내기 전에 대조한다. "예를 들어"로 든 도구도 작업자는 그대로 실행하고 '기능 확인만' 같은 단서는 금지를 풀지 않으므로 같은 목적은 허용된 검사로 지정한다.
- fan-out 전에 공유 인터페이스·데이터 형식·완료 기준과 write-set 소유권을 고정하고 작업 루트·작업-ID는 [워크플로](/workflow.md)대로 전달한다. 의존성이 없고 write-set이 겹치지 않는 작업만 병렬로 돌리고 겹치면 한 소유자에게 합치거나 순차화한다. 수락 증거는 자식의 완료 보고가 아니라 부모가 직접 확인한 변경 파일·실행 증거이며 `reviewer`·advisor의 판단은 이를 대체하지 않는다.

## 여러 안을 만들어 비교할 때
- 고른 뒤 바꾸기 비싼 선택(아키텍처·데이터 구조·인터페이스 같은 설계안, 화면·아트 시안)을 여러 대안 비교로 정할 때는 한 에이전트나 메인이 후보를 전부 만들지 않는다. 후보마다 별도 에이전트가 독립적으로 만들고, 메인이나 별도 검토 에이전트가 비교·분석해 최종안을 정하거나 추천과 함께 사용자에게 보고한다. 한 작성자가 여러 안을 만들면 같은 판단·습관이 모든 안에 스며들어 차이가 표면에 그친다. 문구안이나 쉽게 되돌릴 수 있는 작은 구현 선택은 한 작성자가 만들어 비교한다(사용자 결정, 2026-10-27).
- 후보 작성자들은 서로의 결과를 보지 않고 같은 입력(내용·제약·평가 기준)과 서로 다른 출발점(참고 견본·방향·우선순위)만 받는다. 비교는 같은 기준표로 하고, 수락 기준을 통과하지 못한 후보는 표시하되 부모가 대신 고치지 않는다. 고른 안의 정본 적용은 통합 담당자 한 명이 맡는다.

## 병렬·격리
- 코드 변경이 포함된 병렬 작업은 `isolated`를 명시한다. 이 필드는 `task.isolation.enabled`가 켜져 있고 plan mode가 아닐 때만 노출되며 외부 캐시·서비스는 격리하지 않으므로 충돌 가능 리소스는 따로 분리한다. `isolation.backend=auto`(이 설정)는 `ovnfs` 실행 파일이 발견되면 격리 task를 ovnfs checkout에서 돌리고, 그때는 ovnfs가 실패해도 네이티브 백엔드로 되돌아가지 않고 task가 실패한다(OMP 18.17.0~, `omp://tools/task.md`, 19.0.1 확인: 2026-11-20).
- 격리 작업 공간은 세션 작업 디렉터리가 속한 git 저장소로 만들어지고 성공 결과도 그 저장소에 적용된다. 그래서 세션 cwd 밖의 다른 저장소를 고치는 작업에 `isolated`를 주면 대상 저장소는 격리되지 않고, 결과 patch는 엉뚱한 저장소에 적용하려 한다(OMP 19.4.3 실측). 이때는 대상 저장소에서 세션을 시작하거나, 격리 없이 작업자마다 대상 저장소의 작업 공간 사본과 write-set만 되돌려 복사하는 절차를 위임 계약에 넣는다. 사본끼리 빌드 산출물 디렉터리는 공유하지 않는다. Cargo는 path 패키지의 메타데이터 해시를 workspace 루트 기준 상대 경로로 만들므로, 같은 구조의 사본들이 `CARGO_TARGET_DIR`을 공유하면 산출물 이름이 같아져 한 사본의 빌드가 다른 사본의 rlib에 링크된다(Rust 1.100 실측).
- **병렬 작업은 쓰기 소유권과 격리 범위를 먼저 정하고 격리 밖 자원과 자동 적용을 조정한다.** `isolated` 성공 결과는 완료 시 부모 트리에 자동 적용된다(`task.isolation.apply` 기본 `true`, `false`면 patch 보관). 다른 소유자의 호출부 수정이 필요한 변경은 부모 트리 빌드를 깨뜨리고 다른 작업자가 원인을 오인하게 하므로, 부모 트리가 빌드 가능한 범위로 끊거나 patch만 산출하게 하고 적용 뒤 부모 트리 전체 빌드로 확인한다. 다른 작업자의 변경을 함께 되돌리지 않는다.
- 격리 백엔드가 submodule 내용이나 다른 OS 빌드 환경(예: WSL)을 재현하는지 확인되지 않은 병렬 C++ 작업은 작업자마다 독립 clone을 주고 그 clone에서만 빌드·테스트·커밋한다(push·부모 gitlink 스테이징 금지). 상대 URL submodule은 로컬 정본 checkout 경로로 바꿔 초기화한다. 통합 담당자는 cherry-pick 뒤 통합 트리 전체를 다시 빌드·테스트하고, 빌드 병렬도는 코어·메모리에 맞추며 빌드 중에는 FPS·지연·용량 관측 검증을 하지 않는다(겹쳤으면 contended로 표시). 한 PC에서 여러 작업자(Windows 빌드와 WSL·컨테이너 빌드 포함)가 동시에 빌드하면 각자 정한 병렬도가 합쳐져 메모리를 넘길 수 있으므로, 위임할 때 PC 전역 잠금(예: 공유 경로의 `flock`)과 작업자당 병렬도를 계약에 넣어 컴파일·링크를 한 번에 하나씩 돌린다.
- 공유 checkout의 동시 작업자가 `git stash`·`reset --hard`·덮어쓰는 checkout을 실행하지 못하게 하는 `bash.gitGuard`(기본 off)는 omp 내장 셸의 `git` 내장 명령만 막고, 경로로 직접 부른 git 실행 파일은 막지 않는다. OMP 19.0.1에서는 서비스·`pty`도 내장 셸을 세션 환경과 함께 띄우므로 그 안의 `git`도 막힌다(v19.0.1 소스 `src/exec/bash-executor.ts`의 `gitGuard`, `src/tools/bash.ts`의 `#sessionSeed`, 확인: 2026-11-20).
- 이 설정의 `extensions/dangerous-tool-guard.js`는 `rm` 등을 사용자 확인으로 막고, UI가 없거나 응답이 없으면 fail-closed로 차단한다(OMP 18.20.0 확장 API 확인: 2026-11-13). `bash` 도구를 거치지 않는 eval의 셸 경로(`sh` 헬퍼, Python `!cmd`·`%%bash`)도 같은 검사를 받는다. 에이전트 작업 순서는 단일 통합 담당자가 메시지로 조정하고, 파일의 `HELD`·`RELEASED` 같은 값은 상태 표시로만 쓴다. 읽은 뒤 덮어쓰는 파일을 원자적 잠금으로 간주하지 않으며 차단된 삭제를 우회하지 않는다.
- 기본 서브에이전트는 자체 빌드·테스트·스모크를 건너뛰고 검증을 메인에 맡기므로(번들 시스템 프롬프트가 서브에이전트의 검증 의무를 메인으로의 인계로 바꿈, `omp://system-prompt-customization.md`, OMP 19.0.1 확인: 2026-11-20) 작업자 빌드가 필요하면 위임 context에 명시한다.

## 반환 결과
- task 서브에이전트는 기본(`task.structured=false`)에서 `yield`·스키마 없이 최종 메시지를 일반 텍스트로 반환하므로 본문 전체를 확인한다. 적용된 스키마가 없는 자식에는 `yield` 도구가 아예 없다(18.22.1~). 스키마는 `task.structured`를 켰거나 에이전트 정의가 `structured: true`일 때 task 도구 스폰에 적용되고, eval `agent()`·`workpool()` 스폰에서는 호출자 스키마나 에이전트 정의의 `output`이 적용되며 `workpool()`은 배치 스키마를 스스로 만든다(`omp://task-agent-discovery.md`, v19.0.1 소스 `src/task/structured-subagent.ts`·`src/task/workpool.ts`, 확인: 2026-11-20).
- 그래서 이 설정에서 task 도구로 띄운 번들 `reviewer`·`security-reviewer`는 정의의 `output` 스키마가 무시되고 `yield` 도구도 받지 않는다. 정의 본문은 여전히 지적을 증분 `yield`로 보내라고 하지만 지적은 최종 메시지 본문으로 돌아온다(OMP 19.0.1 실측 2026-11-20: task 도구로 띄운 `reviewer`가 우선순위·위치·근거·권고를 갖춘 지적을 본문으로 반환). eval `agent()`로 띄우면 스키마가 적용돼 `yield`를 쓴다. 본문에 판정만 있고 지적 근거가 없으면 세션 기록에서 확인한 뒤 반영 여부를 판단한다.

## 에이전트 선택
현재 세션의 가용 에이전트 목록에서 이름을 고르며, 역할별 에이전트와 모델 배정은 [에이전트 가이드](/agents/guide.md)가 정본이다.
