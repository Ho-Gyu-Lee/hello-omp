---
type: Reference
title: Claude Code·Codex CLI와 T3 Code의 설정·hook 계약
description: Claude Code·Codex CLI와 이를 묶어 돌리는 T3 Code에서 실측한 버전별 비자명 계약(Windows 셸 도구, PreToolUse hook의 판정 값·신뢰 등록·실패 처리, T3 서비스의 PATH와 무인 확인 경로)을 다루며, 이 CLI들의 설정·hook을 만들거나 고치거나 실제 실행 경로로 확인할 때 읽는다.
tags: [claude-code, codex, t3-code, hooks, windows, powershell]
timestamp: 2026-12-05T00:00:00Z
---

# Claude Code·Codex CLI와 T3 Code의 설정·hook 계약

배포기 시험이나 문서만으로 hook이 걸린다고 판정하지 않는다. 아래 사실은 대상 버전의 실제 CLI 실행 경로에서 관찰한 것이며, 버전이 바뀌면 같은 방식으로 다시 확인한다.

## Claude Code (2.1.332, Windows, 2026-12-05 실측)

- Windows에서는 셸 명령을 `Bash`가 아니라 `PowerShell` 도구로 실행한다. PreToolUse의 `matcher`에 `Bash`만 두면 셸 명령이 hook을 거치지 않으므로 `Bash|PowerShell`로 두고, 판정도 `Remove-Item -Recurse -Force` 같은 PowerShell 전용 파괴 명령을 다뤄야 한다.
- hook의 `permissionDecision: "ask"`는 실행 경로마다 다르게 끝난다. `claude -p`는 사용자에게 물을 수 없어 `permission_denied`(`decision_reason_type: "hook"`)로 막고, `--allowedTools`의 자동 허용 규칙보다 hook이 우선한다. Agent SDK로 돌리는 앱(T3 Code)에서는 앱의 승인 요청으로 넘어가며 hook의 이유 문자열이 요청에 실리고, 사용자가 승인하면 실행된다.

## Codex CLI (0.174.0, 2026-12-04~05 실측)

- `~/.codex/hooks.json`의 사용자 hook은 신뢰 등록 전에는 경고 없이 실행되지 않는다. app-server의 `hooks/list`가 주는 `key`와 `currentHash`를 `config/batchWrite`로 `hooks.state.<key>.trusted_hash`에 써야 하고, hook 명령 문자열을 바꾸면 해시가 달라져 다시 등록해야 한다.
- PreToolUse 결과에 사용자 확인(`ask`)이 없으므로 위험 명령은 `deny`로 막는다. 이유는 모델에게 `Command blocked by PreToolUse hook: <이유>`로 전달되고, T3 스레드의 모델은 그 이유를 보고 다시 시도하지 않았다.
- `onFailure: "block"`을 둔 hook은 실행 파일이 없거나 hook 스크립트가 없어 실패해도 명령을 실행하지 않고 `PreToolUse hook failed. This hook is configured to block continuation on failure`로 막는다(격리 `CODEX_HOME` 실측).
- Windows에서 hook 명령은 사용자 셸(PowerShell)로 실행되므로 셸마다 해석이 갈리지 않는 구문(공백 없는 절대 경로, 따옴표·변수 확장 없는 인자)으로 쓴다.
- `codex exec -s workspace-write`는 Windows 샌드박스 준비 없이 셸 도구 호출이 `approval request failed`로 실패했다. 격리 홈의 무인 시험은 `-s danger-full-access -c approval_policy=never`로 돌렸다.

## T3 Code (0.1.13, Windows, 2026-12-04~05 실측)

- 백그라운드 서비스는 시작 시점의 PATH로 provider를 실행한다. 서비스를 띄운 뒤 설치한 CLI는 `t3 service restart` 전까지 `NotFound: ChildProcess.spawn (codex app-server …)`로 실패한다.
- Claude provider는 사용자 `~/.claude` 설정(hooks·rules·skills)을 그대로 읽어 T3 스레드에서도 사용자 hook이 걸린다. Codex provider도 `~/.codex`의 지침과 신뢰 등록된 hook을 쓴다.
- `t3 thread start --provider <claudeAgent|codex> --model <id> --wait --json <projectId> -`에 지시문을 stdin으로 넣으면 GUI 없이 실제 provider 실행 경로(지침 로드·hook 판정)를 확인할 수 있다. 승인 대기로 멈추면 종료 코드 2를 내며, 내용은 `t3 thread show --messages <n> <threadId>`로 본다. 위험 명령 표본은 명령줄 인자가 아니라 지시문 파일로 넘겨야 실행 셸의 가드가 표본 자체를 막지 않는다.
