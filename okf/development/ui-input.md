---
type: Concept
title: UI 입력·표시 검증과 지역화
description: 실제 창 입력 검사의 OS 포커스 충돌, 입력 소유·정리 범위와 최종 화면 검증 원리, 가변 높이 가상 리스트, 비트맵 한글 웹폰트(Galmuri)의 WebKit 거절, 금칙어 필터의 정규화, 사용자 생성 텍스트 기계 번역의 원문 언어 지정(Google Cloud Translation Basic), Translation LLM의 v2 호출 조건과 용어집의 v3 전용 제약·크기 한도를 다룹니다.
tags: [development, ui, input, verification, localization, translation]
timestamp: 2026-12-22T00:00:00Z
---

# UI 입력·표시 검증과 지역화

Godot 구현·고정 버전 관찰은 [Godot UI](/game/godot-ui.md)를 따릅니다.

## 입력·표시 검증

- **OS 포커스:** 포커스를 잃으면 이동·경로를 취소하는 제품 계약이 있으면, 실제 창에서 도는 자동 검사는 다른 프로세스(병렬 작업자·빌드·새 콘솔 창)가 전경 창을 가져가는 순간 이동이 막혀 기한 초과로 실패합니다. 실제 창 실행 구간에는 창을 만드는 다른 실행을 직렬화하고, 실패마다 포커스 변화와 전경 창을 기록해 포커스 상실 실패와 다른 실패를 구분합니다.
- **입력 소유·정리 범위:** 입력의 소유와 정리는 같은 범위로 맞춥니다. 개별 터치 cancel은 해당 포인터만 정리하고 포커스 상실·앱 비활성화·장면 전환은 전역 정리로 다룹니다. 검증기가 주입한 입력(예: OS 입력의 DOWN)도 실패 경로에서 짝을 맞춰 해제합니다.
- **최종 화면 검증:** UI 요구(겹침·간격·경계)는 사용자가 실행하는 조건의 최종 합성에서 지원 해상도·안전 영역마다 확인합니다. 기대 좌표와 입력 좌표를 같은 transform으로 산출한 자기참조 결과, 강제한 창 크기·위치에서의 성공, Windows 터치 에뮬레이션·가상 inset 검사는 실제 기기 조건의 증거가 아닙니다. 참조 화면은 실제 플레이 캡처인지(광고 합성·키아트가 아닌지) 판정한 뒤 씁니다.
- **가변 높이 가상 리스트:** 높이가 다른 항목(채팅·우편·로그)을 가상 리스트로 보일 때 크기 정보를 주지 않으면 전체 길이와 스크롤 위치를 보이는 항목의 평균 높이로 추정해 스크롤바와 인덱스 이동이 튑니다(LoopScrollRect 1.1.2 `GetVerticalOffsetAndSize`). 항목 높이는 데이터가 들어올 때 측정해 캐시하고 누적합으로 위치를 계산하며, 앞쪽 항목을 지울 때는 content 위치와 드래그 기준점을 함께 보정합니다.
- **비트맵 한글 웹폰트:** npm `galmuri` 2.40.3이 배포하는 `woff2`(Galmuri11 확인)는 Chromium에서는 읽히지만 WebKit에서는 `NetworkError`로 거절되어 조용히 대체 글꼴로 나옵니다(원인 미확정). 같은 패키지의 TTF에서 `subset-font` 2.10.0으로 다시 만든 `woff2`는 두 엔진에서 모두 읽혔고, 완성형 한글 11,172자와 라틴·기호·가나를 담고도 505KB에서 180KB로 줄었습니다(2026-12-22 실측). 웹폰트는 `document.fonts.load`의 결과를 WebKit에서도 확인합니다.

## 사용자 생성 텍스트의 금칙어 필터

- 금칙어 필터는 검사·치환·찾기 모든 모드가 같은 정규화를 거친 뒤 판정합니다. NFKC로 전각·호환 문자(한글 호환 자모 포함)를 통일하고, 대소문자를 접고, 형식 문자(`\p{Cf}`, 폭 없는 공백 등)와 유니코드 공백·기호를 지웁니다. Go `regexp`의 `\s`는 `[\t\n\f\r ]`뿐이라 U+3000·U+00A0을 잡지 못하므로 `\p{Z}`를 씁니다([regexp/syntax](https://pkg.go.dev/regexp/syntax), 확인 2026-12-10). 치환 모드는 정규화한 위치를 원문 위치로 되돌리는 대응표로 원문을 가립니다. 허용 목록은 그 단어를 품은 금칙어를 등록에서 빼는 방식이 아니라, 같은 위치를 덮는 더 긴 허용 구간이 이기는 방식으로 판정해야 정상 단어 속 금칙어 오탐을 풉니다. 오픈소스 trie 필터(`importcjj/sensitive` 계열)를 가져다 쓸 때는 정규화가 검사 모드에만 적용되는지 확인합니다. 한 판은 기본 치환 모드가 공백 하나로 우회됐습니다.

## 기계 번역의 원문 언어

- 채팅 같은 사용자 생성 텍스트를 기계 번역할 때 원문 언어를 세션·UI 언어로 지정하지 않습니다. 지정하면 자동 감지를 하지 않아 실제 본문 언어가 다를 때 번역되지 않거나 잘못 번역됩니다.
- Google Cloud Translation Basic(v2)은 원문 언어를 지정하면 자동 감지를 하지 않고, 생략한 요청에서 감지하지 못하면 HTTP 500을 반환하며 원문 언어를 명시하라고 안내합니다([v2 translate 참조](https://docs.cloud.google.com/translate/docs/reference/rest/v2/translate), [문제 해결](https://cloud.google.com/translate/troubleshooting), 확인 2026-10-15). 원문을 그대로 돌려준 정상 결과와 실패를 구분하는 원리는 [코딩 스타일의 근본 원리](/coding-style.md#근본-원리-사건별-실수를-일반화)를 따릅니다.

## 기계 번역 모델과 용어집

- Google Cloud Translation의 Translation LLM은 Basic(v2)에서도 `model`에 `projects/<프로젝트>/locations/<지역>/models/general/translation-llm` 전체 리소스 이름을 넣어 호출할 수 있지만, v2 호출은 API 키 인증만 됩니다. 용어집은 Advanced(v3)의 `translateText`에서만 쓰고, 문맥을 반영하는 용어집 적용(`contextual_translation_enabled`)은 Translation LLM만 지원합니다([TLLM](https://docs.cloud.google.com/translate/docs/translation-llm), [용어집](https://docs.cloud.google.com/translate/docs/advanced/glossary), 확인 2026-11-04). 용어집 크기는 합계 10,485,760 UTF-8 바이트, 용어 하나 1,024바이트가 한도이고 한도를 넘는 용어는 오류 없이 무시됩니다(확인 2026-10-01). 게임 용어 고정이 요구에 있으면 v3 전환과 그 인증 방식을 함께 설계합니다.
