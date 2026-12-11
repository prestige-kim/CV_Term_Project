# Shirt Finder

카메라에 보이는 상의를 상품 후보 사진과 비교하는 컴퓨터 비전 프로젝트입니다. 브랜드, 색상, 프린트 단서로 검색 범위를 좁힌 뒤 영상 속 상의와 비교합니다. 본인이 촬영한 참조 사진을 등록해 카메라나 저장된 영상과 바로 비교할 수도 있습니다.

## 주요 기능

| 기능 | 구현 |
| --- | --- |
| 상품 검색 | 브랜드와 상의 종류를 선택하고, 색상과 프린트 단서를 추가합니다. 지원하는 공식몰과 Datafiniti에서 후보를 찾고, 색상이 확인된 사진을 최대 8장 색인합니다. |
| 검출과 추적 | YOLOv5n으로 사람을 검출하고 SegFormer로 상의 영역을 분할합니다. 연속 프레임의 박스 겹침(IoU)과 중심 이동을 이용해 사람과 상의에 추적 ID를 부여합니다. |
| 사진 비교 | 상의 영역의 ORB 특징을 해밍 거리와 최근접 거리비로 비교하고 Lab 색상 분포를 반영합니다. 최근 4프레임 중 3프레임에서 같은 후보를 확인하면 매칭을 표시합니다. |
| 회전 중 매칭 유지 | 사람과 상의의 ID가 이어지고 색상 유사도가 0.70 이상이면, 마지막 직접 확인 후 최대 1.5초 동안 해당 상품을 표시합니다. |
| 시연과 평가 | 조건별 프레임 판정을 확인하고 TSV로 내보낼 수 있습니다. 로컬 시연 사진이 준비되면 고정 후보 시연과 세 벌 비교도 열립니다. |

빠른 회전, 가림, 비슷한 상의, 검색 후보에 없는 상품은 보류로 이어질 수 있습니다. 여러 사람이 검출되면 매칭을 일시 중단합니다.

## 설치와 실행

**필요 환경**은 Node.js 22 이상, CMake 3.20 이상, C++17 컴파일러, DNN과 ORB 모듈을 포함한 OpenCV입니다. macOS의 Homebrew OpenCV 5에서 검증했습니다. CMake가 OpenCV를 찾지 못하면 `OpenCV_DIR`에 OpenCV CMake 패키지 경로를 지정하세요.

저장소를 복제한 뒤 모델 두 개를 내려받아 로컬 서버를 실행합니다.

```sh
git clone https://github.com/prestige-kim/CV_Term_Project.git
cd CV_Term_Project
mkdir -p models

curl -fL 'https://github.com/ultralytics/yolov5/releases/download/v7.0/yolov5n.onnx' \
  -o models/yolov5n.onnx
curl -fL 'https://huggingface.co/Xenova/segformer_b0_clothes/resolve/c336e8a/onnx/model.onnx' \
  -o models/segformer_b0_clothes.onnx

./webcam-shirt-demo/run.sh
```

브라우저에서 [로컬 앱 열기](http://127.0.0.1:4173/)를 선택하세요. 모델을 다른 위치에 두었다면 `SHIRT_PERSON_MODEL`과 `SHIRT_CLOTHES_MODEL`에 각각 절대 경로를 지정할 수 있습니다.

## 사용 방법

### 내 사진으로 비교

1. **참조 사진**을 열고 등록 이름을 입력합니다. 같은 상의가 나온 JPG, PNG 또는 WebP 사진을 최대 3장 올립니다. 사진 한 장의 상한은 6MB입니다.
2. **상의 등록**을 누른 뒤 등록 카드에서 **이 상의로 비교**를 선택합니다.
3. **카메라 켜기**를 누르거나 **영상 열기**로 파일을 선택합니다. 상체와 프린트가 프레임에 잘 보이게 하면 검출 영역과 매칭 상태를 확인할 수 있습니다.

이 모드는 API 키 없이 사용할 수 있습니다. 카메라와 영상 프레임은 로컬 C++ 워커에서 분석합니다.

### 상품 검색으로 비교

1. **상품 검색**에서 브랜드와 상의 종류를 입력합니다. 색상과 프린트 단서는 알고 있는 경우에 추가합니다.
2. 검색 결과에서 색인된 후보를 확인한 뒤, 카메라를 켜거나 영상을 엽니다.
3. 후보가 매칭되면 화면에서 상품명, 사진 및 출처를 확인합니다. **자세 안내 시작**으로 정면, 회전, 정면 복귀 구간을 기록할 수 있습니다.

마하그리드 후드티·맨투맨·니트와 스파오 반팔은 공식몰 검색을 지원합니다. 검색 예시는 **마하그리드 / 후드티 / 네이비 / COLLEGE LOGO STUDIO**, **스파오 / 반팔 티셔츠 / 흰색 / 74**입니다.

Datafiniti 검색을 사용하려면 아래 명령으로 로컬 설정 파일을 만들고, `DATAFINITI_API_KEY` 값을 채워 서버를 다시 시작하세요.

```sh
cp -n webcam-shirt-demo/.env.example webcam-shirt-demo/.env.local
```

## 코드 구조와 테스트

- `webcam-shirt-demo/server.mjs`와 상품 검색 모듈은 검색, 참조 사진 등록 및 로컬 API를 담당합니다.
- `webcam-shirt-demo/detector.cpp`는 사람·상의 검출과 추적을, `worker.cpp`는 사진과 프레임의 비교를 담당합니다.
- `webcam-shirt-demo/public/`은 웹 UI와 프레임 간 매칭 상태를, `tests/`는 검색 및 매칭 규칙 검증을 포함합니다.

```sh
node --test webcam-shirt-demo/tests/*.test.mjs
```

로컬 설정, 다운로드한 모델, 원본 사진·영상, 검색 캐시, 평가 기록 및 제출 산출물은 Git에서 제외합니다.

## 라이선스

프로젝트에서 작성한 소스 코드와 문서는 [MIT 라이선스](LICENSE)로 배포합니다.

앱에서 사용하는 ONNX 가중치는 배포처에서 별도로 내려받습니다. 아래 표는 설치 명령에 지정된 모델의 라이선스 출처입니다.

| 모델 | 라이선스 근거 | 배포처 |
| --- | --- | --- |
| YOLOv5n v7.0 ONNX | v7.0 태그의 GNU GPL v3 [라이선스 원문](https://github.com/ultralytics/yolov5/blob/v7.0/LICENSE) | [Ultralytics v7.0 릴리스](https://github.com/ultralytics/yolov5/releases/tag/v7.0) |
| SegFormer B0 Clothes ONNX (`c336e8a`) | 원본 모델 카드에 MIT 표기 [mattmdjaga 모델 카드](https://huggingface.co/mattmdjaga/segformer_b0_clothes) | [Xenova ONNX 변환본](https://huggingface.co/Xenova/segformer_b0_clothes) |

가중치를 앱에 포함해 재배포할 때는 해당 모델의 라이선스 조건도 적용됩니다.
