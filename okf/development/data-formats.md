---
type: Concept
title: 데이터 형식·콘텐츠 게시 계약
description: 외부 decoder의 길이 검증 한계와 MessagePack-CSharp 보안 기본값, 런타임마다 다른 protobuf 문자열의 UTF-8 위반 처리, 부분 생성의 보호 기준 전환, CloudFront minimum TTL의 origin 캐시 지시어 우선 예외를 다룹니다.
tags: [development, serialization, content, cdn, cache, editor]
timestamp: 2026-12-10T00:00:00Z
---

# 데이터 형식·콘텐츠 게시 계약

콘텐츠 identity 결속 이동은 [서비스 수명](/development/service-lifecycle.md#identity에-결속된-데이터-이동), 관계형 저장과 전체 교체 경계는 [DB 설계](/database/design.md)를 따릅니다. 게임 클라이언트에 배포하는 정적 데이터는 열람·변조될 수 있으므로 서버 비밀을 넣지 않습니다([게임 보안](/security/game.md)).

## 외부 decoder와 길이 검증

- 외부 decoder·생성 런타임이 실패를 bool·오류 코드로 반환한다는 사실은 길이 필드를 안전하게 검사한다는 증거가 아닙니다. 부호 없는 길이를 범위 확인 없이 부호 있는 정수로 바꾼 뒤 `pos + len <= end`만 비교하면 음수 길이가 통과해 읽기 위치가 뒤로 가거나 그 값이 크기 인수로 쓰여 거대한 할당이 일어날 수 있고, 덧셈 overflow도 같은 비교를 무력화합니다. 채택 전에 음수로 해석되는 값·최대값·남은 크기 초과·잘린 입력이 거부되는지 확인하고, CDN·사용자 파일처럼 경로를 신뢰할 수 없는 데이터는 무결성 검증 뒤 decode합니다.
- MessagePack-CSharp의 기본 옵션은 `Security`가 `MessagePackSecurity.TrustedData`라서(2.3.58 소스 확인) 클라이언트 입력처럼 신뢰하지 않는 데이터는 `UntrustedData`를 명시해야 해시 충돌·깊은 중첩 방어가 켜집니다. 옵션과 별개로 2.5.187 전 판에는 해시 충돌·스택 overflow DoS(CVE-2024-48924), 2.5.303·3.1.9 전 판에는 중첩 배열이 버퍼 길이 상한을 넘는 할당(CVE-2026-92707)이 있으므로 신뢰하지 않는 입력을 역직렬화하는 판은 그 이상으로 올립니다([GHSA-4qm4-8hg2-g2xm](https://github.com/advisories/GHSA-4qm4-8hg2-g2xm), [GHSA-qhrr-8q5h-9q3h](https://github.com/advisories/GHSA-qhrr-8q5h-9q3h), 확인 2026-12-10).

## 직렬화의 UTF-8 계약

- protobuf `string` 필드는 UTF-8이어야 하지만 런타임마다 위반을 다르게 처리합니다. Google.Protobuf(C#) 3.19.4는 쌍 없는 서로게이트를 예외 없이 U+FFFD로 바꿔 직렬화합니다(.NET 8 관찰). protobuf-go v1.36.12는 잘못된 UTF-8 `string`을 Unmarshal 오류로 거부하고(관찰 2026-10-23), `proto.Marshal`은 오류와 함께 불완전한 바이트를 반환할 수 있습니다. 이 버전은 잘못된 필드의 태그와 문자열까지 쓴 뒤 멈추므로 그 필드는 포함되고 뒤 필드는 빠집니다([`codec_gen.go`](https://github.com/protocolbuffers/protobuf-go/blob/v1.36.12/internal/impl/codec_gen.go)의 `appendStringValidateUTF8`, [`encode.go`](https://github.com/protocolbuffers/protobuf-go/blob/v1.36.12/internal/impl/encode.go), 확인 2026-11-10). 반환 경계는 버전·필드 종류에 따라 다를 수 있으므로 Marshal 오류가 나면 받은 바이트를 보내지 않습니다. 수신 측이 Unmarshal 오류를 응답 없이 버리면 송신 측에는 시간 초과만 보입니다. 문자열을 가공하는 코드(필터·치환·잘라내기)는 출력이 유효한 UTF-8인지 시험합니다.

## 부분 생성의 보호와 게시

- 에디터 도구가 장면의 일부만 재생성할 때의 보호 hash는 파일/노드 identity와 의미 없는 자식 방문 순서·에디터 전용 metadata를 분리합니다. 저장된 기준선과 비교하는 hash 규칙이 바뀌면 버전을 올려 명시적으로 전환하고 기존 장면을 조용히 새 기준선으로 덮지 않습니다. 선택하지 않은 수동 편집·잠금, 전역 공유 리소스, 경계 연결을 검사한 뒤 변경할 부분만 적용하며 디스크 게시와 메모리 Undo를 구분합니다.

## CDN 캐시 계약

- CloudFront minimum TTL이 0보다 크면 origin의 `no-cache`/`no-store`/`private`보다 우선할 수 있고 viewer 요청 헤더만으로 origin 재조회를 강제하지 못합니다. origin·CDN cache behavior·클라이언트 앱 캐시를 함께 확인합니다([CloudFront expiration](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Expiration.html), 확인 2026-10-15).
