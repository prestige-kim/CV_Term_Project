#include "detector.hpp"

#include <opencv2/dnn.hpp>
#include <opencv2/imgproc.hpp>

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <vector>

namespace {

struct Track {
    cv::Rect box;
    int id;
    int lastFrame;
};

struct Association {
    int previous, current;
    double score;
    bool operator<(const Association& other) const { return score > other.score; }
};

// 11주차 YOLOv5n 전처리·후처리를 사람 클래스에 맞춰 사용한다.
std::vector<cv::Rect> detectPeople(cv::dnn::Net& net, const cv::Mat& frame, bool allowWeakPerson = false) {
    // ===== [핵심 1] 사람 검출: confidence = objectness × P(person) =====
    // 비율을 보존한 640×640 RGB 입력을 0~1로 정규화한다. 모델은 후보마다
    // (cx, cy, w, h), 물체 점수, COCO 클래스별 점수(person은 0번)를 반환한다.
    int inputSize = 640;
    double scale = static_cast<double>(inputSize) / std::max(frame.cols, frame.rows);
    cv::Mat resized, padded;
    cv::resize(frame, resized, cv::Size(cvRound(frame.cols * scale), cvRound(frame.rows * scale)));
    int left = (inputSize - resized.cols) / 2;
    int top = (inputSize - resized.rows) / 2;
    cv::copyMakeBorder(resized, padded, top, inputSize - resized.rows - top,
                       left, inputSize - resized.cols - left,
                       cv::BORDER_CONSTANT, cv::Scalar(114, 114, 114));
    net.setInput(cv::dnn::blobFromImage(padded, 1.0 / 255.0, padded.size(), cv::Scalar(), true));
    cv::Mat output = net.forward();
    if (output.dims != 3 || output.size[0] != 1 || output.size[1] != 25200
        || output.size[2] != 85 || output.type() != CV_32F) {
        throw std::runtime_error("Expected YOLOv5n float32 output [1, 25200, 85].");
    }

    constexpr float minConfidence = 0.30f;
    constexpr float weakConfidence = 0.20f;
    constexpr float nmsIoU = 0.45f;
    float candidateThreshold = allowWeakPerson ? weakConfidence : minConfidence;
    double scaleX = static_cast<double>(resized.cols) / frame.cols;
    double scaleY = static_cast<double>(resized.rows) / frame.rows;
    std::vector<cv::Rect2d> candidates;
    std::vector<float> scores;
    for (int i = 0; i < output.size[1]; ++i) {
        const float* row = output.ptr<float>(0, i);
        float confidence = row[4] * row[5];
        if (confidence <= candidateThreshold || row[5] < *std::max_element(row + 6, row + 85))
            continue;

        double x = (row[0] - row[2] / 2 - left) / scaleX;
        double y = (row[1] - row[3] / 2 - top) / scaleY;
        candidates.emplace_back(x, y, row[2] / scaleX, row[3] / scaleY);
        scores.push_back(confidence);
    }
    // 원본 좌표의 사람 후보 중 IoU가 nmsIoU를 넘는 중복 박스를 제거한다.
    bool weakOnly = allowWeakPerson && !scores.empty()
                 && *std::max_element(scores.begin(), scores.end()) <= minConfidence;
    std::vector<int> kept;
    cv::dnn::NMSBoxes(candidates, scores, weakOnly ? weakConfidence : minConfidence, nmsIoU, kept);
    if (weakOnly && kept.size() != 1)
        return {};
    std::vector<cv::Rect> people;
    cv::Rect image(0, 0, frame.cols, frame.rows);
    for (int index : kept) {
        cv::Rect person = static_cast<cv::Rect>(candidates[index]) & image;
        if (!person.empty())
            people.push_back(person);
    }
    return people;
}

cv::Rect detectShirt(cv::dnn::Net& parser, const cv::Mat& frame, cv::Rect person,
                     cv::Mat* shirtMask, bool tShirtOnly = false) {
    if (person.width < 20 || person.height < 30)
        return {};

    // ===== [핵심 2] 의류 분할: RGB_norm = (RGB / 255 − 평균) / 표준편차 =====
    // 사람 박스를 SegFormer B0에 넣어 18개 분류의 픽셀 점수를 받는다. 상의(4)의
    // 점수가 바지(6), 팔, 배경 등 모든 다른 분류보다 높은 픽셀만 흰색으로 남긴다.
    constexpr int inputSize = 256;
    cv::Size inputShape(inputSize, inputSize);
    cv::Mat blob = cv::dnn::blobFromImage(frame(person), 1.0 / 255, inputShape,
                                         cv::Scalar(), true);
    float mean[] = {0.485f, 0.456f, 0.406f};
    float deviation[] = {0.229f, 0.224f, 0.225f};
    for (int channel = 0; channel < 3; ++channel) {
        float* pixels = blob.ptr<float>(0, channel);
        for (int i = 0; i < inputSize * inputSize; ++i)
            pixels[i] = (pixels[i] - mean[channel]) / deviation[channel];
    }
    parser.setInput(blob);
    cv::Mat result = parser.forward();
    constexpr int upperClothes = 4;
    constexpr int classCount = 18;
    if (result.dims != 4 || result.size[0] != 1 || result.size[1] != classCount
        || result.type() != CV_32F)
        throw std::runtime_error("Expected SegFormer float32 output [1,18,H,W].");

    // 클래스 점수를 먼저 같은 격자로 선형 보간한 뒤 픽셀마다 argmax를 비교한다.
    cv::Size logitsSize(result.size[3], result.size[2]);
    cv::Mat upper;
    cv::Mat bestOther(inputShape, CV_32F, cv::Scalar(-std::numeric_limits<float>::max()));
    for (int id = 0; id < classCount; ++id) {
        cv::Mat logits(logitsSize, CV_32F, result.ptr<float>(0, id));
        cv::Mat score;
        cv::resize(logits, score, inputShape, 0, 0, cv::INTER_LINEAR);
        if (id == upperClothes)
            upper = score;
        else
            cv::max(bestOther, score, bestOther);
    }

    cv::Mat mask, labels, stats, centers;
    cv::compare(upper, bestOther, mask, cv::CMP_GT);
    // A box showing the full body can contain skirt or trouser pixels mislabeled as upper clothes.
    bool fullBody = tShirtOnly && person.height >= 2.4 * person.width;
    int torsoEnd = cvRound(0.58 * inputSize);
    int latestStart = fullBody ? cvRound(0.28 * inputSize) : inputSize / 2;
    if (fullBody)
        mask.rowRange(torsoEnd, inputSize).setTo(0);
    int count = cv::connectedComponentsWithStats(mask, labels, stats, centers);
    int best = 0;
    int bestArea = 0;
    for (int id = 1; id < count; ++id) {
        if (tShirtOnly && stats.at<int>(id, cv::CC_STAT_TOP) >= latestStart)
            continue;
        int area = stats.at<int>(id, cv::CC_STAT_AREA);
        if (area > bestArea) {
            bestArea = area;
            best = id;
        }
    }
    if (bestArea < 0.025 * mask.total())
        return {};
    cv::compare(labels, best, mask, cv::CMP_EQ);

    // ===== [핵심 3] 가느다란 꼬리 제거: 행의 옷감 폭 ≥ 몸판 대표 폭 × 0.35 =====
    // 손목·주머니 부근에서 모델이 상의와 연결한 좁은 픽셀 띠가 박스의
    // 밑단을 끌어내릴 수 있다. 성분 가운데 행의 폭 중앙값으로 밑단을 정한다.
    int top = stats.at<int>(best, cv::CC_STAT_TOP);
    int height = stats.at<int>(best, cv::CC_STAT_HEIGHT);
    int bottom = top + height;
    // Suppress an attached lower garment when its brightness differs sharply from the upper torso.
    int referenceEnd = cvRound(0.34 * inputSize);
    if (fullBody && top < referenceEnd && bottom > referenceEnd) {
        cv::Mat gray, difference, changed;
        cv::cvtColor(frame(person), gray, cv::COLOR_BGR2GRAY);
        cv::resize(gray, gray, inputShape, 0, 0, cv::INTER_AREA);
        double reference = cv::mean(gray.rowRange(top, referenceEnd), mask.rowRange(top, referenceEnd))[0];
        cv::absdiff(gray, cv::Scalar(reference), difference);
        cv::compare(difference, 70, changed, cv::CMP_GT);
        cv::bitwise_and(changed, mask, changed);
        constexpr int minRun = 8;
        int run = 0;
        for (int y = referenceEnd; y < bottom; ++y) {
            int width = cv::countNonZero(mask.row(y));
            if (width > 0 && cv::countNonZero(changed.row(y)) >= 0.65 * width)
                ++run;
            else
                run = 0;
            if (run == minRun) {
                bottom = y + 1 - run;
                break;
            }
        }
    }
    height = bottom - top;
    std::vector<int> torsoWidths;
    for (int y = top + height / 3; y <= top + 2 * height / 3; ++y)
        torsoWidths.push_back(cv::countNonZero(mask.row(y)));
    std::sort(torsoWidths.begin(), torsoWidths.end());
    int minimumWidth = std::max(1, cvRound(0.35 * torsoWidths[torsoWidths.size() / 2]));
    while (bottom > top && cv::countNonZero(mask.row(bottom - 1)) < minimumWidth)
        --bottom;
    mask.rowRange(bottom, mask.rows).setTo(0);

    // 모델 격자를 원본 사람 박스로 되돌리고 남은 픽셀의 외접 사각형을 구한다.
    cv::resize(mask, mask, person.size(), 0, 0, cv::INTER_NEAREST);
    int left = mask.cols;
    int right = 0;
    top = mask.rows;
    bottom = 0;
    for (int y = 0; y < mask.rows; ++y) {
        const unsigned char* row = mask.ptr<unsigned char>(y);
        for (int x = 0; x < mask.cols; ++x) {
            if (!row[x])
                continue;
            left = std::min(left, x);
            right = std::max(right, x + 1);
            top = std::min(top, y);
            bottom = y + 1;
        }
    }
    if (left >= right || top >= bottom)
        return {};
    cv::Rect bounds(left, top, right - left, bottom - top);
    if (shirtMask)
        *shirtMask = mask(bounds).clone();
    return bounds + person.tl();
}

// ===== [핵심 4] 박스 겹침: IoU = 교집합 넓이 / 합집합 넓이 =====
// 픽셀² 단위의 넓이로 0~1 값을 구한다. 수동 비교와 추적에 같은 계산을 쓴다.
double iou(cv::Rect a, cv::Rect b) {
    int intersection = (a & b).area();
    int unionArea = a.area() + b.area() - intersection;
    return unionArea > 0 ? static_cast<double>(intersection) / unionArea : 0.0;
}

void assignTracks(std::vector<Track>& tracks, const std::vector<cv::Rect>& shirts,
                  int frame, int& nextId, std::vector<int>& ids) {
    int maxMissed = 2;
    // ===== [핵심 5] 상의 대응: score = IoU − 0.4 × 중심 거리 / 이전 박스 대각선 =====
    // 상의 크기에 대한 상대 이동량을 쓰고, 겹침과 이동 범위를 모두 만족한 쌍 중
    // 점수가 높은 쌍부터 하나씩 대응한다. 두 프레임까지 검출 공백을 허용한다.
    std::vector<Association> pairs;
    for (int p = 0; p < static_cast<int>(tracks.size()); ++p) {
        cv::Rect previous = tracks[p].box;
        double diagonal = std::hypot(previous.width, previous.height);
        for (int c = 0; c < static_cast<int>(shirts.size()); ++c) {
            cv::Rect current = shirts[c];
            double dx = current.x + current.width / 2.0 - previous.x - previous.width / 2.0;
            double dy = current.y + current.height / 2.0 - previous.y - previous.height / 2.0;
            double movement = std::hypot(dx, dy) / diagonal;
            double overlap = iou(previous, current);
            if (overlap >= 0.25 && movement <= 0.20)
                pairs.push_back({p, c, overlap - 0.4 * movement});
        }
    }
    std::stable_sort(pairs.begin(), pairs.end());
    std::vector<bool> used(tracks.size(), false);
    ids.assign(shirts.size(), 0);
    for (Association pair : pairs) {
        if (used[pair.previous] || ids[pair.current] != 0)
            continue;
        Track& track = tracks[pair.previous];
        used[pair.previous] = true;
        ids[pair.current] = track.id;
        track.box = shirts[pair.current];
        track.lastFrame = frame;
    }

    // 이번 프레임에도 미검출이면, 다음 프레임에서 공백 상한을 넘을 트랙을 버린다.
    for (int p = static_cast<int>(tracks.size()) - 1; p >= 0; --p) {
        if (frame - tracks[p].lastFrame > maxMissed)
            tracks.erase(tracks.begin() + p);
    }
    for (size_t c = 0; c < shirts.size(); ++c) {
        if (ids[c] == 0) {
            ids[c] = nextId++;
            tracks.push_back({shirts[c], ids[c], frame});
        }
    }
}

int trackBox(std::vector<Track>& tracks, int& nextId, const cv::Rect& box, int number) {
    // Expire old tracks before association so a returning wearer gets a fresh ID.
    tracks.erase(std::remove_if(tracks.begin(), tracks.end(), [number](const Track& track) {
        return number - track.lastFrame > 3;
    }), tracks.end());
    const auto boxes = box.empty() ? std::vector<cv::Rect>{} : std::vector<cv::Rect>{box};
    std::vector<int> ids;
    assignTracks(tracks, boxes, number, nextId, ids);
    return ids.empty() ? 0 : ids.front();
}

} // namespace

struct Detector::State {
    cv::dnn::Net person, clothes;
    std::vector<Track> personTracks, shirtTracks;
    int nextPersonId = 1, nextShirtId = 1;
    int frameNumber = 0;
};

Detector::Detector(const std::string& personModel, const std::string& clothesModel)
    : state(std::make_unique<State>()) {
    state->person = cv::dnn::readNet(personModel);
    state->clothes = cv::dnn::readNet(clothesModel);
}

Detector::~Detector() = default;

Detection Detector::locate(const cv::Mat& frame) {
    Detection result;
    const auto people = detectPeople(state->person, frame, true);
    result.crowded = people.size() > 1;
    if (people.size() == 1) {
        result.person = people.front();
        result.shirt = detectShirt(state->clothes, frame, result.person, &result.mask, true);
    }
    return result;
}

Detection Detector::track(const cv::Mat& frame) {
    auto result = locate(frame);
    const int number = ++state->frameNumber;
    result.personTrackId = trackBox(state->personTracks, state->nextPersonId, result.person, number);
    result.trackId = trackBox(state->shirtTracks, state->nextShirtId, result.shirt, number);
    return result;
}

void Detector::reset() {
    state->personTracks.clear();
    state->shirtTracks.clear();
    state->frameNumber = 0;
    state->nextPersonId = state->nextShirtId = 1;
}
