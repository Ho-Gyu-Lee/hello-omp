---
type: Checklist
title: 서버 프로토콜·메모리·큐 운영 기준
description: 비동기 완료와 연결별 입력의 처리 순서, 공유 상수·메시지 ID·codec 경계, 큐 소비 장벽의 처리율 상한, 공유 고정 풀 예약의 기본값 재도출, Mirror·Asio·OpenSSL·RabbitMQ·Poco·cpp-httplib·redis-plus-plus의 버전별 함정과 Go 서버 의존성(Fiber·go-grpc-middleware·client-go) 갱신의 동작 차이를 다룹니다.
tags: [development, server, concurrency, memory, codec, queue]
timestamp: 2026-12-10T00:00:00Z
---

# 서버 프로토콜·메모리·큐 운영 기준

특정 동시성 구조를 강제하지 않는다. 구조 선택(단일 로직 스레드·멀티스레드·샤드·액터)은 [개발 방향](/direction.md), 게임 권위·AOI는 [게임 서버 체크리스트](/game/server-checklist.md)를 따른다.

## 프로토콜과 비동기 수명
- [ ] 비동기 완료(I/O·DB 콜백)와 연결 이벤트(끊김 포함)는 선택한 상태 소유자(단일 로직 스레드·샤드·액터 등)의 처리 순서에서 적용한다. 대기 전후에 다른 명령이 끼어들 수 있으므로 요청 ID·세션/객체 generation·상태 버전을 확인해 역순 완료, 로그아웃 뒤 완료, 이동한 객체의 낡은 결과를 차단한다. 엔티티 generation과 상태 실행 세대는 별개이므로 상태 한정 타이머·완료는 진입 세대도 확인한다([상태 기계·탐색](/development/ai-navigation.md)). 예: 네트워크 스레드가 끊김을 감지해도 소유자가 아직 처리하지 않은 수신 메시지가 남아 있으므로 세션 초기화는 같은 수신 큐에 종료 표시로 넣어 순서대로 처리한다. 다음 접속에서야 올라가는 generation은 재접속 대기 중 처리되는 이전 연결 메시지를 막지 못한다.
- [ ] 한 연결(소유 단위)의 입력 메시지는 수신 순서대로 같은 직렬 실행 단위에서 처리한다. 순서 번호 검사를 통과한 메시지를 공유 스레드 풀에 넘기거나 패킷마다 별도 작업으로 던지면 같은 세션의 입장·채팅·퇴장이 동시에 또는 역순으로 실행된다. 병렬화는 소유 단위 사이에서만 하고, 실행 모델의 선택은 [개발 방향](/direction.md#동시성과-서버-구조)을 따른다.
- [ ] 큐가 비어 있으면 호출자 스레드에서 바로 실행하는 디스패처(asio `dispatch`, 처음 들어온 스레드가 큐를 비울 때까지 실행하는 실행기)는 호출자의 잠금과 실행 문맥을 물려받는다. 잠금을 쥐었거나 다른 소유 단위를 실행하는 중에는 항상 큐에 넣고(`post`), 바로 실행은 잠금 없는 최상위 루프에서만 하며, 큐를 비우는 쪽은 한 번에 처리할 작업 수에 상한을 둔다. 잠금 순서 위반을 피하려고 넣은 실행기가 호출자의 잠금 안에서 다른 객체의 작업을 실행해 같은 위반을 다시 만들 수 있다.
- [ ] 서버·클라이언트가 공유하는 고정 상한(예: 캐릭터당 동시 상태 수)을 바꾸면 wire·서비스 간 이전 이미지·검증 상한·내구 저장 형식 각각의 호환성을 판정한다. 개수 기반 배열은 바이트가 같아도 고정 길이로 채우는 보조 배열은 바뀔 수 있다. golden/고정 바이트 테스트로 실제 변화를 확인하고 바뀌면 프로토콜 버전을 올려 서버와 클라이언트를 함께 배포한다.
- [ ] Mirror(고정 revision `c4f3739`)는 메시지 ID를 타입명·메서드 시그니처의 16-bit hash로 정하고, 충돌하면 경고만 남기고 handler를 교체해 다른 처리로 조용히 분기한다. 이름을 바꾸면 wire ID가 바뀌고 다른 언어(GDScript·C++)에서 재현하기도 어렵다. ID는 공유 스키마에서 명시 할당하고 중복을 등록 단계에서 실패로 처리한다([`NetworkServer.cs`](https://github.com/MirrorNetworking/Mirror/blob/c4f3739966e151f405be1762d33502794fd034ff/Assets/Mirror/Core/NetworkServer.cs), 조회 2026-10-11).

## 큐·입장·처리 예산
- [ ] 연결마다 frame 하나를 application이 소비해야 다음 frame을 읽는 transport(소비 시점에 수신 정책을 바꾸는 장벽)에서는 처리율이 '루프당 소비 frame 수 ÷ 루프 주기'로 제한된다. 빈 event 뒤의 고정 sleep(1ms면 초당 약 900개 미만)이나 완결 frame이 남았는데 새 수신 통지를 기다리는 구조는 고주기 입력이 한계를 넘는 순간 지연을 끝없이 쌓는다. event 발행 시 깨우는 bounded wait를 쓰고 peek한 event는 반드시 소비한다. 클라이언트 쪽 상한은 [클라이언트 체크리스트](/game/client-checklist.md)의 수신 처리율 항목, 입력 시간 예산은 [시간·이동 검증](/game/network-time-movement.md)의 「이동 속도·시간 예산 검증」이 정본이다.
- [ ] `accept` 실패 중 일시 네트워크 오류(pending network errors)와 `EMFILE`/`ENFILE`/`ENOBUFS`/`ENOMEM` 자원 고갈은 구분해 처리하고 이미 성립한 연결을 닫지 않는다([accept(2)](https://man7.org/linux/man-pages/man2/accept.2.html)).
- [ ] RabbitMQ 4.3.0부터 Khepri가 유일한 메타데이터 저장소이고, transient non-exclusive 큐·`global_qos`·`x-queue-mode`(CQv1) 선언이 기본 거부된다. 4.4.x로의 롤링 업그레이드는 4.2.x·4.3.x에서만 지원되며 그 전에 모든 stable feature flag를 켜고, 업그레이드 뒤 새 flag를 `rabbitmqctl enable_feature_flag all`로 켠다. 4.4.0은 classic queue 메시지 저장 파일을 v2(`.sqs`)로 쓰기 시작하면 4.3 이하로 내릴 수 없으므로 롤백은 업그레이드 직전 데이터 디렉터리 사본으로만 한다. `definitions.local.path` 부트 가져오기는 기본값(`skip_if_unchanged=false`)에서 기동마다 실행되어 기존 사용자의 해시·태그·권한을 파일 내용으로 덮어쓴다([4.3.0](https://github.com/rabbitmq/rabbitmq-server/releases/tag/v4.3.0)·[4.4.0](https://github.com/rabbitmq/rabbitmq-server/releases/tag/v4.4.0) 릴리스 노트, [업그레이드 경로](https://www.rabbitmq.com/docs/upgrade), `rabbit_definitions.erl` v4.4.0, 확인 2026-10-29).

## 상시 운영 메모리와 계측
- [ ] 공유 고정 풀에 세션·owner 수명 동안 점유하는 예약을 새로 더하면, 그 풀을 함께 쓰는 기존 최대 시나리오(예: 최대 인원 한 단위의 전체 저장)가 운영 기본값에서도 성립하는지 블록 크기 등급까지 따져 다시 도출하고 기본값을 그 산식으로 표기한다. 축소한 시험 풀이 새 예약 때문에 실패하면 시험 설정만 늘리지 않는다. 축소 시험이 운영 기본값의 같은 부족을 먼저 드러낸 것일 수 있다.
- [ ] 무할당·총량 제한 주장은 초기화·접속/TLS 수립·정상 메시지·오류/종료 단계의 모든 소비 경로(queue node·문자열·JSON·codec parser 상태·비동기 operation·TLS 내부)를 계측한 결과로만 한다. 풀의 존재나 `reserve`는 증거가 아니다. 풀 고갈의 heap fallback과 반환 블록 보관량도 상한을 갖고, 저장소 수명은 callback 취소 요청이 아니라 마지막 사용과 deallocate까지 유지한다. 측정 범위는 [측정과 검증의 범위](/development/runtime-diagnostics.md#측정과-검증의-범위)를 따른다.
- [ ] 완결된 단위(datagram, 길이로 잘린 frame) 안의 내부 길이가 남은 바이트를 넘거나 정수 변환에서 넘치면 "데이터 부족 대기"가 아니라 프로토콜 오류로 즉시 연결을 끊는다. 대기로 처리하면 그 연결의 수신 큐가 영구 정지하고 이후 batch가 무제한 쌓인다. 부족 대기는 stream 재조립 경계에만 상한과 함께 둔다. 컬렉션은 `개수 × 요소의 최소 wire 크기 ≤ 남은 바이트`와 메시지별 의미 상한을 할당 전에 판정한다. Mirror는 이 경우 큐를 비우고 예외로 끊도록 고쳤으므로 fork는 upstream 보안 수정 반영 여부를 대조하고, 고정 소스의 `AllocationLimit`은 요소 수 기준이다([`Unbatcher.cs`](https://github.com/MirrorNetworking/Mirror/blob/c4f3739966e151f405be1762d33502794fd034ff/Assets/Mirror/Core/Batching/Unbatcher.cs), 조회 2026-10-11).
- [ ] `SSL_MODE_RELEASE_BUFFERS`는 유휴 TLS buffer 반납(반복 할당)과 연결별 상주 메모리의 교환이다. 전송 wrapper가 실제 설정하는 값을 확인한다([OpenSSL mode 문서](https://docs.openssl.org/4.0/man3/SSL_CTX_set_mode/), 확인 2026-10-15).
- [ ] Asio의 [associated allocator](https://think-async.com/Asio/asio-1.38.2/doc/asio/overview/core/allocation.html)가 [즉시 완료](https://think-async.com/Asio/asio-1.38.2/doc/asio/overview/composition/immediate_completion.html)·composed operation·executor 전달에서도 보존되는지 고정 소스로 확인한다. type erasure가 모든 allocator property를 전달한다고 가정하지 않는다(1.38.2 문서, 확인 2026-10-15).
- [ ] `operator new`만 세면 `malloc`·`aligned_alloc`·TLS C 할당을 놓친다. Asio 1.32/Linux에서 캐시를 끄면 `ASIO_DISABLE_STD_ALIGNED_ALLOC`까지 적용해야 기본 경로가 계측한 `operator new`로 이어지며, 캐시 비활성 분기의 [upstream 수정](https://github.com/chriskohlhoff/asio/commit/57bf938c7dc1f6ea1e224fb74e274e397edebcd1)은 1.32.0 태그에는 없고 1.34.0 태그부터 포함된다(확인 2026-10-12). 낮은 버전은 재현 가능한 의존성 패치로 관리하고 설치 헤더를 직접 고치지 않는다.

## C++ 서버 의존성

- [ ] Poco 풀의 대여·반납 계약(1.11.1 소스 확인, 2026-12-10): `ObjectPool::borrowObject()`의 기본 timeout은 0이라 상한에 닿으면 기다리지 않고 null을 돌려주고, factory의 `activateObject`·`deactivateObject`는 풀 mutex를 쥔 채 불리므로 여기서 재접속·PING 같은 네트워크 왕복을 하면 모든 대여가 직렬화된다. 기본 factory는 반납 때 상태를 되돌리지 않으므로 연결 단위 상태(Redis `SELECT`·`AUTH`, MySQL 세션 변수·트랜잭션)는 대여마다 조건 없이 설정하거나 `deactivateObject`에서 되돌린다. `if (db != 0) SELECT`처럼 기본값이면 생략하는 설정은 다른 DB를 고른 채 반납된 연결로 엉뚱한 DB를 읽고 쓴다. 1.11.1의 Redis `PooledConnection`은 빌리지 못한 null도 반납하고 `validateObject`가 늘 true라 끊긴 연결이 풀에 남는다(main은 `isConnected()` 검사와 null 반납 생략을 더함, [1.11.1](https://github.com/pocoproject/poco/blob/poco-1.11.1-release/Redis/include/Poco/Redis/PoolableConnectionFactory.h)·[main](https://github.com/pocoproject/poco/blob/main/Redis/include/Poco/Redis/PoolableConnectionFactory.h)). `Data::SessionPool`은 고갈되면 기다리지 않고 `SessionPoolExhaustedException`을 던지고, MySQL 커넥터의 `SessionImpl::reset()`은 연결 문자열에 `reset=true`가 있을 때만 `mysql_reset_connection`을 부른다(기본 false, [SessionImpl.cpp](https://github.com/pocoproject/poco/blob/poco-1.11.1-release/Data/MySQL/src/SessionImpl.cpp)).
- [ ] Poco `Timer`는 실행 내내 전역 기본 스레드 풀(`ThreadPool::defaultPool()`, 최대 16개를 넘으면 `NoThreadAvailableException`)의 스레드 하나를 점유하고, 콜백 안에서 `stop()`을 부르면 교착하므로 `restart(0)`을 쓴다. `ThreadPool` 생성자는 `minCapacity`개 OS 스레드를 바로 만들어 시작하므로 세션마다 `ThreadPool`·`Timer`를 두면 접속 수만큼 OS 스레드가 생긴다(1.11.1 `Timer.h`·`ThreadPool.cpp`, 확인 2026-12-10).
- [ ] cpp-httplib `Client`(v0.70.0 확인)는 요청 하나의 송신부터 응답 수신까지 인스턴스의 `request_mutex_`를 쥐어 같은 인스턴스의 요청을 직렬로 처리하고, `keep_alive_` 기본값이 false라 요청마다 TCP·TLS 연결을 새로 맺는다([httplib.h](https://github.com/yhirose/cpp-httplib/blob/master/httplib.h), 확인 2026-12-10). 여러 스레드가 싱글턴 인스턴스 하나로 외부 API를 동기 호출하면 처리량이 '1 ÷ 요청 왕복 시간'에 묶이고, 기다리는 I/O 스레드에 붙은 세션의 수신이 모두 멈춘다. I/O·로직 스레드에서 동기 호출하지 않고, 호출 작업자마다 인스턴스를 두며 `set_keep_alive(true)`를 명시한다.
- [ ] redis-plus-plus `Subscriber`는 `ReplyError`·`TimeoutError` 밖의 예외를 한 번 던지면 다시 쓸 수 없어 버리고 새로 만들어야 한다. 같은 객체로 `consume()`을 반복하면 연결이 한 번 끊긴 뒤 서버 사이 구독이 영구히 멈추고 오류 로그만 쌓인다([README](https://github.com/sewenew/redis-plus-plus/blob/master/README.md), 확인 2026-12-10).

## Go 서버 의존성 갱신

- [ ] Fiber v2(v2.52.16)는 v3로 대체되어 deprecated다. v3(v3.7.0)의 `c.Context()`는 v2처럼 서버 종료 때 취소되는 `*fasthttp.RequestCtx`가 아니라 `SetContext`를 부르지 않으면 `context.Background()`이므로, 종료 취소를 유지하려면 `c.RequestCtx()`를 넘긴다. `c.Bind().Body()`는 `application/json`과 `+json` vendor 타입만 JSON으로 읽어, v2 `BodyParser`가 받던 `json`으로 끝나는 다른 타입(`text/json` 등)은 `ErrUnprocessableEntity`가 된다(두 버전 소스 대조, 확인 2026-11-24).
- [ ] go-grpc-middleware v1 recovery는 panic을 `codes.Internal`과 `"%v"` 메시지로 바꿨지만, v2(v2.3.4) `interceptors/recovery`의 기본 처리기는 status가 아닌 `PanicError`를 반환해 클라이언트가 `codes.Unknown`과 스택 트레이스가 든 메시지를 받는다. 기존 응답·로그 계약을 지키려면 `WithRecoveryHandler`로 `status.Errorf(codes.Internal, "%v", p)`를 돌려준다. v1 `ChainUnaryServer`는 grpc의 `ChainUnaryInterceptor`·`ChainStreamInterceptor`가 같은 순서(첫 항목이 가장 바깥)로 대신한다(두 버전 소스 대조, 처리기를 넣은 v2의 panic 응답이 `Internal`인 것은 시험으로 확인, 2026-11-24).
- [ ] `k8s.io/client-go`를 쓰는 모듈에서 `go get -u ./...`는 `k8s.io/kube-openapi`를 k8s 릴리스가 고정한 것보다 새 버전으로 올려 `sigs.k8s.io/structured-merge-diff/v7`을 끌어오고, v6 타입을 기대하는 `k8s.io/apimachinery` v0.37.2의 컴파일이 깨졌다(관찰 2026-11-24). k8s 계열 간접 의존성은 `go get -u ./... k8s.io/kube-openapi@<그 k8s 릴리스가 요구하는 버전>`처럼 같은 릴리스의 버전에 묶고 갱신 뒤 빌드로 확인한다.
