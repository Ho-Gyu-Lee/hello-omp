---
type: Concept
title: Godot 에셋 팩·렌더 정밀도와 에디터 미리보기
description: 표시·충돌·정렬 계약의 분리(y-sort와 z_index), 4.7.2 TileMapLayer 원점·정렬 Y, 같은 캔버스 일부만 그리는 SubViewport, Compatibility 데이터 텍스처 정밀도와 텍스처 압축(BC7 알파 오차)·메모리 집계, 숨긴 노드의 필터 변경, 렌더 직전 콜백 스레드, 비저장 미리보기 규칙입니다.
tags: [game, godot, cpp, assets, tilemap, rendering, editor]
timestamp: 2026-11-13T00:00:00Z
---

# Godot 에셋 팩·렌더 정밀도와 에디터 미리보기

상위 개념: [Godot와 C++ 게임 개발](/game/godot-cpp.md)(버전 핀 포함). 에셋 검수·AI 사용 권리·조립 계약은 [공통 에셋 기준](/development/assets-editor.md), 탐색은 [제약·경로 탐색](/development/ai-navigation.md), 고정 표시 프로필은 [렌더링·애니메이션](/development/rendering-animation.md)을 따릅니다.

## 표시·충돌·정렬 계약의 분리

표시 범위·물리 footprint·앞뒤 정렬 키·경로 격자는 서로 다른 계약입니다. 한쪽의 결함을 다른 계약의 확대·삭제로 가리지 않고(예: 가림을 없애려 줄기 충돌을 수관 크기로 넓히거나 정렬 문제를 충돌 확대로 고치지 않음) 각 계약의 출력(exporter·canonical·판정 파일·화면)을 같은 좌표에서 대조합니다. 두 그림의 alpha mask 교집합은 같은 화면 위치를 차지한다는 측정이지 잘못된 정렬의 증거가 아닙니다. 배율·줌·속도 같은 표현 변환을 바꾸면 결합된 항목(걷기 stride·picking 영역·라벨 간격·효과 부착 위치·화면상 속도)을 그 변환에서 다시 측정합니다.

Y 정렬은 같은 `z_index`의 노드끼리만 적용되므로([CanvasItem](https://docs.godotengine.org/en/4.7/classes/class_canvasitem.html), 확인 2026-11-01) 개체에 붙는 앞·뒤 층(궤도 이펙트·무기·망토 같은)을 `z_index`로 나누면 그 층이 다른 개체와의 앞뒤 관계를 벗어납니다(앞 층은 앞에 선 개체 위에, 뒤 층은 뒤의 소품 아래에 그려짐). 붙은 층은 `y_sort_enabled`를 끈 개체 노드 아래 트리 순서로 두어 개체의 정렬 Y 하나로 함께 정렬하고, `z_index`는 모든 개체 아래에 깔리는 지면 층(바닥 그림자·데칼)에만 씁니다.

## TileMapLayer와 렌더 (4.7.2)

소스는 엔진 [`ed1daf0b`](https://github.com/godotengine/godot/tree/ed1daf0bf001b61586d9930840f2f1394092c079)의 표기한 파일입니다.

- **아이소메트릭 원점:** 변형 없는 타일 그리기 시작점은 셀 위치 기준 `−texture_size/2 − texture_origin`입니다(`scene/2d/tile_map_layer.cpp` L2768-L2769). 원본에서 셀 중심에 맞출 지면 기준 픽셀이 좌상단 기준 `anchor`이면 `texture_origin = anchor − texture_size/2`이고 양수 y는 그림을 위로 올립니다. 팩의 origin 값을 크기가 같은 다른 타일에 일반화하지 않고 transpose/flip 경로는 따로 대조합니다.
- **y-sort quadrant:** y-sorted `TileMapLayer`는 같은 정렬 Y의 셀을 quadrant CanvasItem으로 묶고 그 원점을 `MODEL_MATRIX`에 전달합니다. 정렬 Y만 필요한 셰이더는 이 값을 쓸 수 있으며 `texture_origin`으로 올라간 그림 픽셀 Y와 지면 정렬 Y를 혼동하지 않습니다. 근사 동률·삽입 순서(`servers/rendering/renderer_canvas_cull.h`)는 실제 GPU 픽셀로 검사합니다.
- **같은 캔버스의 일부만 그리는 SubViewport (macOS Compatibility 실측, 2026-11-27):** `SubViewport.world_2d`에 본 화면의 `World2D`를 넣고 `canvas_cull_mask`를 한 비트로 두면, 그 비트를 켜지 않은 바닥 레이어가 빠진 마스크가 나왔습니다. `visibility_layer`는 상속되지 않고 컬링은 비트가 없는 항목에서 그 하위 트리 전체를 건너뛰므로(`servers/rendering/renderer_canvas_cull.cpp` L311-L313), 마스크에 넣을 물체는 자신과 렌더링 부모 체인의 CanvasItem 조상, 함께 그릴 자식에 그 비트를 켜야 하고 비트를 켠 조상 자신의 그림도 마스크에 들어갑니다. `top_level` 항목은 렌더링 부모가 없어(`scene/main/canvas_item.cpp` `_enter_canvas`) 씬 트리 조상의 비트와 무관합니다. `canvas_transform`은 SubViewport를 트리에 넣은 뒤 대입해야 하며, 그 전에 대입하면 `viewport_set_canvas_transform`이 `!viewport->canvas_map.has(p_canvas)` 오류를 내고 적용되지 않습니다. 공유 캔버스를 다시 그리므로 노드에 붙인 머티리얼 효과도 마스크에 함께 그려집니다. 마스크에서 빼야 할 표시는 그 비트가 없는 별도 자식 노드로 둡니다.
- **Compatibility 데이터 텍스처:** GLES3 경로는 float-linear 지원이 없으면 RF/RGBAF를 half-float로 변환할 수 있으므로(`drivers/gles3/storage/texture_storage.cpp`) 큰 좌표·정렬 깊이를 보존할 데이터에 요청 형식만 믿지 않습니다. RGBA8로 인코딩하면 색공간 변환·필터링을 끄고 binary32 복원을 실제 셰이더에서 검증하며, 비트는 `Image::ptrw()`로 raw byte를 직접 씁니다. `Image::set_pixel`의 float→RGBA8 변환은 4.7.2까지 채널×255 절삭, 4.8부터 반올림이라([godot#112541](https://github.com/godotengine/godot/pull/112541), 4.8 실측 1/256→1) 한쪽 반올림 규칙을 전제한 `(byte+1)/256` 같은 색 인코딩은 엔진을 올리면 바이트가 하나씩 어긋납니다.
- **Compatibility 텍스처 압축·메모리 집계 (macOS OpenGL 4.1):** 데스크톱 GL은 `etc2_supported=false`이고 BPTC·ASTC는 확장에 의존하므로(`drivers/gles3/storage/config.cpp`) 이 경로에서 BC7·ETC2·ASTC 텍스처는 RGBA8로 풀려 4배로 상주하고 BC3만 압축 상태로 올라갔습니다. 엔진 집계 `RENDERING_INFO_TEXTURE_MEM_USED`는 밉맵 없는 RGBA8을 밉맵 포함 크기로 세고(`texture_storage.cpp` `texture_2d_initialize`) 풀린 압축 텍스처는 압축 크기로 세며, `compress/mode=0`의 `.ctex`는 WebP 무손실이라 파일 크기도 GPU 메모리가 아닙니다. 텍스처 예산은 대상 플랫폼에서 OS GPU 메모리 증가분으로 잽니다(M4 Pro, 2026-11-01 실측).
- **미리 곱한 알파 시트의 가져오기 (4.8 Windows Compatibility 실측, 2026-12-29):** `process/fix_alpha_border`의 기본값(켬)은 알파가 0인 화소의 색을 바꾸므로, 알파 0에 빛의 색을 담은 시트(`BLEND_MODE_PREMULT_ALPHA`용)는 이 값을 끈다. 새 PNG 옆에 `[params]`에 바꿀 값만 적은 최소 `.import`를 두면 첫 가져오기부터 적용된다. BC7로 가져오는 그림의 폭·높이가 4의 배수가 아니면 엔진이 최근접 방식으로 4의 배수까지 늘려 저장한다. 텍스처 크기는 원래 값을 돌려주고 UV가 비례해 GPU가 그린 결과는 맞지만, `get_image()`는 늘어난 그림이라 원본과 화소끼리 견주면 큰 오차로 보인다. 압축 품질은 SubViewport에 그린 화소로 비교한다.
- **BC7의 알파 반올림과 상주 (4.8 Windows Compatibility 실측, 2026-12-30):** BC7은 가장자리의 거의 불투명한 알파(225~254)를 255까지 올릴 수 있습니다. 압축 전 PNG에서 `알파 ≥ 250`처럼 불투명 화소로 선택 영역·충돌 상자를 재면 화면에 보이는 몸이 상자 밖으로 나가므로, 기준을 압축 오차만큼 낮추고 압축된 텍스처로 전수 검사합니다. NVIDIA 드라이버에서는 BC7이 압축된 채 올라갔습니다(시트 150장, RGBA8 계산값 3,125 MB, 드라이버 증가분 924 MB).
- **숨긴 노드의 `texture_filter` 변경 (4.8 Windows Compatibility 관찰, 2026-12-30):** 화면 밖이라 `hide()`한 스프라이트의 부모에서 `texture_filter`를 바꾼 뒤 `frame_pre_draw`에서 다시 `show()`하면, 그 프레임에는 그려지지 않고 다음 프레임부터 보입니다. 그리기 직전에 표시를 켜고 끄는 컬링과 함께 쓸 때는 필터를 트리에 붙이기 전에 정합니다.
- **아틀라스 프레임의 셰이더 외곽선 (4.8 Windows Compatibility 실측, 2026-12-30):** `AtlasTexture`는 영역(`region`)만큼만 사각형을 그리고 `filter_clip`이 켜지면 `UV`도 영역 안으로 잘려, 영역 끝에 닿은 몸은 외곽선이 끊긴다. `vertex()`에서 `VERTEX_ID % 6`으로 모서리를 구해 `VERTEX`를 바깥으로 넓히고, 같은 양만큼 넓힌 UV를 `varying`으로 넘긴 뒤 `REGION_RECT` 밖은 투명으로 읽으면 시트를 다시 만들지 않고 이어진다. 선 두께는 `dFdx`·`dFdy`로 화면 화소에 맞춘다. 색과 겹칠 보조 그림(선 마스크 등)은 `AtlasTexture.atlas`에 `CanvasTexture`를 넣고 `NORMAL_TEXTURE`로 읽으면 같은 UV를 쓴다. 보조 그림이 없을 때의 기본 노멀은 파랑이 1이므로 파랑 채널에 "선 없음 = 1"로 담는다.
- **`frame_pre_draw` 스레드:** `RenderingServerDefault::draw`는 메인 스레드 여부를 검사한 뒤 `frame_pre_draw`를 발행하고, 이어 `create_thread`가 참이면 별도 렌더 스레드의 `_draw`를 큐에 넣고 거짓이면 메인 스레드에서 `_draw`를 직접 호출합니다(`servers/rendering/rendering_server_default.cpp` L443-L453). 이름이나 렌더 스레드 설정만으로 신호가 워커에서 나온다고 추정하지 말고 SceneTree를 읽는 콜백은 실제 발행 위치를 확인합니다.

## 비저장 미리보기

저장되지 않는 표시는 실제 소비 경로(에디터 화면과 F5 실행 양쪽)에 적용하고 검증 러너에서만 적용하지 않습니다. [`editor` feature](https://docs.godotengine.org/en/4.7/tutorials/export/feature_tags.html)는 편집·게임 실행을 모두 포함하지만 `Engine.is_editor_hint()`는 편집 문맥만 뜻합니다. owner 없는 표시 자식은 PackedScene 저장에서 제외되므로([소유권](/game/godot-runtime.md#소유권)) pack→instantiate로 원본 참조 보존과 임시 노드·이미지 부재를 확인하고, aspect-fit 이미지를 부모 텍스처 위에 덧그릴 때는 레터박스에 원래 그림이 비치지 않도록 비저장 불투명 배경을 둡니다.
