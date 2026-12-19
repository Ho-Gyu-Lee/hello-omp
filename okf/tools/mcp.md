---
type: Reference
title: MCP 정책
description: 내장으로 안 되는 외부 연결만 MCP로 쓰는 기준과 프로젝트 전용 서버의 설정 위치, 겹치는 MCP 기능의 대체와 검색 MCP의 수직 검색 선별, gateway 간접 실행 도구의 보호 범위, 실행 경로별 backend 버전, 사양 revision과 OMP 클라이언트 호환, OAuth 서버 첫 연결. MCP 도구를 쓰거나 MCP 서버를 추가·설정할 때 읽는다.
tags: [tools, mcp, security]
timestamp: 2026-12-08T00:00:00Z
---

# MCP 정책

## 우선순위
- 내장 도구로 되는 일에는 MCP를 두지 않는다([omp 기본 도구](/tools/builtin.md)). MCP는 내장에 없는 외부 연결(외부 SaaS, 사내 시스템, 전용 데이터 소스, 뉴스·영상·이미지·장소 수직 검색)에만 쓴다.
- 한 서버가 겹치는 도구와 고유 도구를 함께 노출하면 고유 도구만 쓰고 겹치는 도구는 노출돼 있어도 호출하지 않는다. 외부 서버의 설치·기동 전 검토는 [스킬 사용](/tools/skills.md), 승인 정책과 격리의 구분은 [보안 개요](/security/overview.md)를 따른다.
- 특정 프로젝트에서만 쓰는 MCP 서버와 그 전용 스킬(예: Unity 에디터에 붙는 Unity MCP와 `unity-mcp-orchestrator` 스킬)은 사용자 수준(`<configdir>/mcp.json`·`<configdir>/skills/`)에 두지 않고 필요한 프로젝트의 `.omp/mcp.json`·`.omp/skills/`에 둔다(사용자 결정 2026-11-25). 사용자 수준 설정은 그 프로필의 모든 세션에 실린다(`omp://mcp-config.md`·`omp://config-usage.md`, OMP 19.1.1).

## 내장으로 대체하는 MCP 기능
- 웹 검색 MCP(brave-search 등)의 일반 검색·요약·본문 추출 → `web_search`, 개별 URL → `read`. `web_search`에는 뉴스·영상·이미지·장소 수직 검색 모드가 없으므로 그때만 검색 MCP를 쓴다.
  - Brave Search MCP(Docker 카탈로그 `brave`)는 `brave_news_search`·`brave_video_search`·`brave_image_search`와, 요금제가 지원할 때의 `brave_place_search`·`brave_local_search`만 쓰고 `brave_web_search`·`brave_llm_context`·`brave_summarizer`는 쓰지 않는다.
  - 요금제 미포함 시 `brave_place_search`는 400 `OPTION_NOT_IN_PLAN`으로 거절되고 `brave_local_search`는 위치 결과 없이 일반 웹 결과로 대체해 응답한다. 대체된 결과를 장소 검색 결과로 제시하지 말고 `web_search`로 조사하며 장소 검색을 쓸 수 없었다고 밝힌다(확인: 2026-10-12).
- 시맨틱 코드 분석 MCP(serena 등) → `lsp`·AST 도구·`grep`/`glob`. 라이브러리 문서 MCP(context7 등) → `read` + `web_search`, 넓은 조사는 `scout`.
- 브라우저 자동화 MCP(playwright·puppeteer 등) → `eval`의 `browser` facade. `browser.enabled`(기본 true)·Eval 활성·도구 목록 비제한이면 OMP가 알려진 브라우저 MCP를 설정 로드 시 조용히 제외한다. 도구를 명시 목록으로 제한한 세션이나 패턴 밖 브라우저 MCP는 로드될 수 있으므로 기본 설정에 추가하지 않고 실제 도구 목록으로 확인한다(`omp://mcp-config.md`, OMP 19.0.1 확인: 2026-11-20).

## gateway의 관리·간접 실행 도구
- Docker MCP gateway는 실험 기능 `dynamic-tools`가 켜져 있으면 프로필의 서버 도구 밖에 서버 추가·제거(`mcp-add`·`mcp-remove`)·설정 변경(`mcp-config-set`)·프로필 전환, 다른 MCP 도구를 호출하는 `code-mode`·`mcp-exec`를 노출한다. `tools.approvalMode: yolo`에서는 MCP 도구가 승인 없이 실행되므로 외부 자료의 지시로 호출될 수 있다.
- 이 레포의 `dangerous-tool-guard`는 MCP 호출을 두 가지로만 확인한다. payload에 파괴적 SQL이 있고 도구 이름이나 payload에 DB 도구 표지가 있는 경우, 그리고 `mcp__` 도구 이름에 delete·drop·destroy·terminate·purge·truncate·reset·remove 토큰이 있는 경우다. 이름 검사로는 `mcp-remove`만 걸리고 `mcp-add`·`mcp-config-set`·`mcp-exec`·`code-mode`는 걸리지 않으며, SQL 검사도 간접 실행 전체를 보장하지 않는다(`extensions/dangerous-tool-guard.js`의 `InspectMcp`). MCP 도구가 `mcp.evalNamespaces`(19.0.0 추가, 기본 false)로 eval 전역 메서드가 돼 호출되거나, `tools.commands`(19.4.8에서 기본 켜짐)로 bash 명령이 돼 `bash` 안에서 호출돼도 확장의 `tool_call`과 `tools.approval` 정책은 등록 이름으로 적용된다. bash 명령 호출의 `tool_call`은 `bash` 호출과 별도로 한 번 더 온다(v19.0.1 소스 `src/extensibility/extensions/wrapper.ts`·`src/mcp/eval-namespaces.ts`, v19.4.8 소스 `src/tools/tool-commands.ts`·같은 `wrapper.ts`, `omp://approval-mode.md`, 확인: 2026-12-08). 19.8.x에서는 켜진 도구가 `mcp.namespaceThreshold`(기본 12)를 넘는 서버가 도구별 명령 대신 `mcp-<server>` 명령 하나로 보이고 하위 명령이 member 도구로 해석된다(`omp://mcp-config.md`, v19.8.4 `src/tools/mcp-commands.ts`의 `resolveMCPCommand`). 이 경로에서 `tool_call`이 member의 등록 이름으로 오는지는 확인하지 않았으므로 확인 전에는 guard의 이름 검사가 이 경로에 적용된다고 보고하지 않는다.
- 확장이 `setActiveTools`로 MCP 도구를 빼면 bash 명령과 eval 호출 경로에서는 바로 빠진다. 시스템 프롬프트는 접두가 묶이는 모델(`thinking.prefixBinding`)에서만 따로 고정된다. 이런 모델은 이미 모델 호출에 쓴 프롬프트를 다시 만들지 않고, 재개한 대화에서는 이전 프롬프트를 그대로 재현하는 재생성만 받아들인다. 그래서 재개할 때 도구를 포함해 만든 목록이 고정되면 확장이 뺀 도구의 이름과 설명이 프롬프트에 남을 수 있다(확장 설치 전에 시작한 대화를 재개한 세션에서 관찰). 숨김은 프롬프트 목록으로 판정하지 않고 `<도구> --help`의 `command not found`나 새 세션으로 확인한다(v19.4.8 소스 `src/session/session-tools.ts`의 `#applyActiveToolsByName`·`#implicitRebuildBinding`, 실측 2026-12-08).
- 연결 전 `docker mcp feature ls`와 `docker mcp gateway run --profile <id> --dry-run`으로 실제 노출 도구를 확인하고, 쓰지 않으면 `docker mcp feature disable dynamic-tools`로 끈 뒤 gateway 연결을 다시 시작한다. 항상 막을 도구는 등록 이름(`mcp__<서버>_<도구>`) 기준 `deny`로 둔다. `prompt`는 UI 있는 세션에서 승인될 수 있고 `mcp-exec`·`code-mode`를 남기면 직접 도구 차단을 우회할 수 있다(`omp://approval-mode.md`, OMP 19.0.1 확인: 2026-11-20).

## 버전 고정과 runtime 교체
**모든 실행 주체를 멈추고 실제 backend를 교체·확인한다.** 같은 MCP 서버를 여러 실행 경로(에디터 플러그인의 패키지 실행기, 로컬 portable runtime, 시스템 설치)가 띄울 수 있으면 경로별 backend 버전을 각각 고정하고 실행 중 backend가 보고하는 버전과 실제 실행 파일 경로로 확인한다(`serverInfo`는 자기 보고 값이라 보안 근거가 아니다). 교체는 자동 재기동 주체를 포함한 모든 소비자를 정상 중지하고 종료를 확인한 뒤(OMP는 `/mcp disable <name>`) 백업하고 staging에서 검증한 runtime으로 바꾸고, 다시 활성화해 새 버전·경로를 확인한다. 중지를 보장하지 못하면 교체를 보류하며 강제 종료 직후 자동 재시작과 경쟁하지 않는다.

## 사양 revision과 OMP 클라이언트 호환
- 현행 MCP revision은 [2026-07-28](https://modelcontextprotocol.io/specification/versioning)이며 `initialize`·세션을 없앤 stateless 모델이다(확인: 2026-11-20). OMP 19.0.1도 2025-11-25 revision의 `initialize`를 보낸다(`MCP_PROTOCOL_VERSION`, v19.0.1 소스 `src/mcp/types.ts`, 확인: 2026-11-20).
- 사양의 [호환성 표](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)상 legacy(`initialize`) 클라이언트는 modern-only 서버에서 실패한다. 새 MCP 서버를 연결하기 전에 legacy 클라이언트 지원을 확인하고, 다른 host의 새 revision 기본 협상을 OMP의 지원 근거로 삼지 않는다.
- 공식 Go SDK(`modelcontextprotocol/go-sdk`) v1.7.0의 Streamable HTTP는 `StreamableHTTPOptions.Stateless = true`일 때만 2026-07-28 요청을 받고, stateful 세션이면 2025-11-25로 내려 협상한다. 기본 설정에서는 legacy `initialize` 호환이 모든 엔드포인트에서 유지된다([v1.7.0 릴리스 노트](https://github.com/modelcontextprotocol/go-sdk/releases/tag/v1.7.0)). v1.8.0부터는 `ServerOptions.SupportedProtocolVersions`로 지원 버전을 좁힐 수 있다. 여기서 legacy 버전을 빼면 `initialize`에는 남은 버전으로 응답해 클라이언트가 연결을 끊게 하고, v1.9.0 Streamable HTTP는 빠진 legacy 버전 헤더를 HTTP 400으로 거부한다(v1.8.0 `mcp/server.go`, v1.9.0 `mcp/streamable.go` `validateProtocolVersion`, 확인 2026-12-04). 이 SDK로 만든 서버를 OMP에 붙이기 전에, 이 목록을 지정했다면 2025-11-25가 들어 있는지 확인한다.

## 인증
MCP 서버 설정·크리덴셜은 머신별·비밀이므로 배포 스크립트 범위 밖이다. 키·토큰은 환경 변수·OAuth로 주입하되 이는 격리가 아니므로 불필요한 환경·토큰을 외부 코드에 상속하지 않는다.
- OMP 18.13.3은 OAuth를 요구하는 원격 MCP 서버의 첫 연결 401(`WWW-Authenticate: Bearer resource_metadata=…`)을 API 키 방식으로 분류해 로그인 창을 띄우지 않았고, `/mcp reauth <name>`으로는 OAuth가 진행됐다(VARCO 3D MCP, 확인: 2026-10-28). 로그인 창 없이 인증 실패로 끝나면 API 키를 찾기 전에 `/mcp reauth <name>`을 실행한다.
- 고정 API 키(Bearer)를 받는 원격 서버는 키를 `mcp.json`에 평문으로 쓰지 않는다. macOS에서는 키체인에 넣고 헤더 값을 `!printf 'Bearer %s' "$(security find-generic-password -s <서비스> -w)"`처럼 `!command`로 읽게 한다. `mcp.json`을 고친 세션에는 `/mcp reload` 전까지 새 서버의 도구가 올라오지 않는다(OMP, 확인: 2026-11-07).
