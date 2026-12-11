#include "detector.hpp"

#include <opencv2/features2d.hpp>
#include <opencv2/imgcodecs.hpp>
#include <opencv2/imgproc.hpp>
#if CV_VERSION_MAJOR >= 5
#include <opencv2/geometry.hpp>
#else
#include <opencv2/calib3d.hpp>
#endif

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <iostream>
#include <map>
#include <sstream>
#include <stdexcept>
#include <unordered_set>
#include <vector>

namespace {

namespace fs = std::filesystem;

constexpr int canvasSide = 192;
constexpr double minimumScore = 0.53;
constexpr double minimumOrbColor = 0.55;
constexpr double minimumMargin = 0.045;

struct Features {
    cv::Mat mask, descriptors, colors;
    std::vector<cv::KeyPoint> points;
    double texture = 0.0;
};

struct Reference {
    std::string garment, photo;
    Features features;
    std::vector<Features> narrower;
    bool demoPrimary = false;
};

cv::Mat flatPhotoMask(const cv::Mat& photo) {
    const int width = photo.cols;
    const int height = photo.rows;
    std::vector<cv::Vec3b> edges[4];
    for (int x = 0; x < width; x += 3) {
        edges[0].push_back(photo.at<cv::Vec3b>(0, x));
        edges[1].push_back(photo.at<cv::Vec3b>(height - 1, x));
    }
    for (int y = 0; y < height; y += 3) {
        edges[2].push_back(photo.at<cv::Vec3b>(y, 0));
        edges[3].push_back(photo.at<cv::Vec3b>(y, width - 1));
    }
    std::vector<cv::Vec3b> border;
    for (const auto& edge : edges)
        border.insert(border.end(), edge.begin(), edge.end());
    cv::Scalar background;
    for (int channel = 0; channel < 3; ++channel) {
        std::sort(border.begin(), border.end(), [channel](auto a, auto b) {
            return a[channel] < b[channel];
        });
        background[channel] = border[border.size() / 2][channel];
    }
    // At least three borders should mostly agree on a background color.
    int plainEdges = 0;
    for (const auto& edge : edges) {
        const auto similar = std::count_if(edge.begin(), edge.end(), [&](const cv::Vec3b& pixel) {
            return std::abs(pixel[0] - background[0]) <= 25
                && std::abs(pixel[1] - background[1]) <= 25
                && std::abs(pixel[2] - background[2]) <= 25;
        });
        plainEdges += similar >= 0.70 * edge.size();
    }
    if (plainEdges < 3)
        return {};

    cv::Mat difference;
    cv::absdiff(photo, background, difference);
    const auto kernel = cv::getStructuringElement(cv::MORPH_ELLIPSE, {9, 9});
    for (int tolerance : {14, 7, 4}) {
        cv::Mat mask, labels, stats, centers;
        cv::inRange(difference, cv::Scalar::all(0), cv::Scalar::all(tolerance), mask);
        cv::bitwise_not(mask, mask);
        cv::morphologyEx(mask, mask, cv::MORPH_CLOSE, kernel);
        int count = cv::connectedComponentsWithStats(mask, labels, stats, centers);
        int best = 0;
        int area = 0;
        for (int i = 1; i < count; ++i) {
            int candidate = stats.at<int>(i, cv::CC_STAT_AREA);
            if (candidate > area) {
                best = i;
                area = candidate;
            }
        }
        if (area < 0.10 * mask.total() || area > 0.80 * mask.total())
            continue;
        cv::compare(labels, best, mask, cv::CMP_EQ);
        std::vector<std::vector<cv::Point>> outer;
        cv::findContours(mask, outer, cv::RETR_EXTERNAL, cv::CHAIN_APPROX_SIMPLE);
        cv::drawContours(mask, outer, -1, cv::Scalar(255), cv::FILLED);
        return mask;
    }
    return {};
}

Features describe(const cv::Mat& source, const cv::Mat& mask, const cv::Ptr<cv::ORB>& orb,
                  std::vector<Features>* narrower = nullptr) {
    auto bounds = cv::boundingRect(mask);
    if (bounds.empty() || bounds.width < 20 || bounds.height < 20)
        return {};
    const double scale = 174.0 / std::max(bounds.width, bounds.height);
    cv::Size size(cvRound(bounds.width * scale), cvRound(bounds.height * scale));
    cv::Rect position((canvasSide - size.width) / 2, (canvasSide - size.height) / 2,
                      size.width, size.height);
    Features result;
    result.mask = cv::Mat::zeros(canvasSide, canvasSide, CV_8UC1);
    cv::resize(mask(bounds), result.mask(position), size, 0, 0, cv::INTER_NEAREST);
    cv::Mat color, lab, gray;
    cv::resize(source(bounds), color, size, 0, 0, cv::INTER_AREA);
    cv::cvtColor(color, lab, cv::COLOR_BGR2Lab);
    cv::cvtColor(color, gray, cv::COLOR_BGR2GRAY);
    cv::Mat interior;
    cv::erode(result.mask(position), interior, cv::getStructuringElement(cv::MORPH_ELLIPSE, {9, 9}));
    if (!cv::countNonZero(interior))
        return {};
    cv::Mat blurred, detail;
    cv::GaussianBlur(gray, blurred, {0, 0}, 2.0);
    cv::absdiff(gray, blurred, detail);
    result.texture = cv::mean(detail, interior)[0];
    orb->detectAndCompute(gray, interior, result.points, result.descriptors);
    // Smooth the Lab histograms so modest lighting shifts do not jump between bins.
    const int bins = 16;
    result.colors = cv::Mat::zeros(3, bins, CV_32F);
    const float weight = 1.0f / cv::countNonZero(interior);
    for (int y = 0; y < lab.rows; ++y) {
        for (int x = 0; x < lab.cols; ++x) {
            if (!interior.at<unsigned char>(y, x))
                continue;
            const auto pixel = lab.at<cv::Vec3b>(y, x);
            for (int channel = 0; channel < 3; ++channel) {
                const float value = pixel[channel] * (bins - 1) / 255.0f;
                const int lower = static_cast<int>(value);
                const int upper = std::min(bins - 1, lower + 1);
                result.colors.at<float>(channel, lower) += weight * (1.0f - value + lower);
                result.colors.at<float>(channel, upper) += weight * (value - lower);
            }
        }
    }
    if (narrower) {
        for (const double widthRatio : {0.80, 0.65}) {
            cv::Mat warpedGray, warpedMask;
            const cv::Matx23d transform(widthRatio, 0, (1 - widthRatio) * gray.cols / 2.0, 0, 1, 0);
            cv::warpAffine(gray, warpedGray, transform, gray.size(), cv::INTER_LINEAR);
            cv::warpAffine(interior, warpedMask, transform, interior.size(), cv::INTER_NEAREST);
            Features variant;
            orb->detectAndCompute(warpedGray, warpedMask, variant.points, variant.descriptors);
            narrower->push_back(std::move(variant));
        }
    }
    return result;
}

int orbMatches(const Features& query, const Features& reference, int* consistent) {
    if (query.descriptors.empty() || reference.descriptors.rows < 2)
        return 0;
    std::vector<std::vector<cv::DMatch>> neighbors;
    cv::BFMatcher(cv::NORM_HAMMING).knnMatch(query.descriptors, reference.descriptors, neighbors, 2);
    std::unordered_set<int> used;
    std::vector<cv::Point2f> from, to;
    for (const auto& pair : neighbors) {
        if (pair.size() != 2 || pair[0].distance >= 50
            || pair[0].distance >= 0.75 * pair[1].distance
            || !used.insert(pair[0].trainIdx).second) continue;
        if (consistent) {
            from.push_back(reference.points[pair[0].trainIdx].pt);
            to.push_back(query.points[pair[0].queryIdx].pt);
        }
    }
    if (consistent && from.size() >= 8) {
        cv::Mat inliers;
        if (!cv::estimateAffine2D(from, to, inliers, cv::RANSAC, 3.0).empty()) {
            std::vector<cv::Point2f> support;
            for (std::size_t i = 0; i < from.size(); ++i)
                if (inliers.at<unsigned char>(static_cast<int>(i))) support.push_back(from[i]);
            const auto area = cv::boundingRect(support);
            if (area.width >= 22 && area.height >= 22) *consistent = static_cast<int>(support.size());
        }
    }
    return static_cast<int>(used.size());
}

struct Score {
    const Reference* reference = nullptr;
    double value = 0.0;
    double color = 0.0;
    double textureDifference = 0.0;
    int detailMatches = 0;
    int consistent = 0;
};

const char* scoreRejection(const Score& score, bool requireDetail) {
    if (score.value < minimumScore) return "score";
    if (!requireDetail && score.color >= 0.90 && score.textureDifference <= 1.0) return nullptr;
    if (score.detailMatches < 12) return "orb";
    if (score.color < minimumOrbColor) return "color";
    return nullptr;
}

bool geometricPass(const Score& score) {
    return score.reference && score.value >= 0.55 && score.color >= 0.45
        && score.consistent >= 8 && 10 * score.consistent >= 7 * score.detailMatches;
}

void demoScoreJson(const Score& score, bool geometryOnly = false) {
    if (!score.reference) {
        std::cout << "null";
        return;
    }
    const bool geometryAccepted = geometricPass(score);
    const auto* reason = geometryOnly ? (geometryAccepted ? nullptr : "geometry") : scoreRejection(score, true);
    std::cout << "{\"score\":" << score.value << ",\"detailMatches\":" << score.detailMatches
              << ",\"consistent\":" << score.consistent
              << ",\"geometricPass\":" << (geometryAccepted ? "true" : "false")
              << ",\"color\":" << score.color << ",\"rejection\":";
    if (reason) std::cout << '"' << reason << '"';
    else std::cout << "null";
    std::cout << '}';
}

void continuityColorJson(const cv::Mat& colors) {
    std::cout << '[';
    for (int channel = 0; channel < colors.rows; ++channel) {
        for (int bin = 0; bin < colors.cols; ++bin) {
            if (channel || bin) std::cout << ',';
            std::cout << colors.at<float>(channel, bin);
        }
    }
    std::cout << ']';
}

Score compare(const Features& query, const Reference& reference, bool demo) {
    cv::Mat intersection, combined;
    cv::bitwise_and(query.mask, reference.features.mask, intersection);
    cv::bitwise_or(query.mask, reference.features.mask, combined);
    const double shape = double(cv::countNonZero(intersection)) / cv::countNonZero(combined);
    // The distance between cumulative 1D histograms tolerates small shifts in white balance.
    const double channelWeight[] = {0.40, 0.30, 0.30};
    double distance = 0.0;
    for (int channel = 0; channel < 3; ++channel) {
        double cumulative = 0.0;
        for (int bin = 0; bin < query.colors.cols - 1; ++bin) {
            cumulative += query.colors.at<float>(channel, bin)
                        - reference.features.colors.at<float>(channel, bin);
            distance += channelWeight[channel] * std::abs(cumulative) / (query.colors.cols - 1);
        }
    }
    const double color = std::clamp(1.0 - 5.0 * distance, 0.0, 1.0);
    int consistent = 0;
    const int matches = orbMatches(query, reference.features, demo ? &consistent : nullptr);
    const double detail = std::min(1.0, matches / 17.0);
    const double textureDifference = std::abs(query.texture - reference.features.texture);
    const double penalty = std::clamp((textureDifference - 1.5) / 7.0, 0.0, 0.20);
    return {&reference, 0.31 * shape + 0.52 * color + 0.17 * detail - penalty,
            color, textureDifference, matches, consistent};
}

bool normalizedPhoto(cv::Mat& photo) {
    if (photo.empty() || photo.cols < 40 || photo.rows < 40)
        return false;
    const double ratio = 720.0 / std::max(photo.cols, photo.rows);
    if (ratio < 1)
        cv::resize(photo, photo, {}, ratio, ratio, cv::INTER_AREA);
    return true;
}

using Clock = std::chrono::steady_clock;

double elapsedMilliseconds(Clock::time_point start) {
    return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
}

void locateReference(Detection& detection, const cv::Mat& image) {
    if (detection.shirt.empty() && !detection.crowded) {
        detection.mask = flatPhotoMask(image);
        if (!detection.mask.empty()) detection.shirt = cv::Rect(0, 0, image.cols, image.rows);
    }
}

cv::Mat evaluationCrop(const cv::Mat& image, const Detection& detection) {
    const auto bounds = cv::boundingRect(detection.mask);
    cv::Mat crop(bounds.size(), image.type(), cv::Scalar::all(127));
    image(detection.shirt)(bounds).copyTo(crop, detection.mask(bounds));
    return crop;
}

void boxJson(const cv::Rect& box) {
    if (box.empty()) {
        std::cout << "null";
        return;
    }
    std::cout << '[' << box.x << ',' << box.y << ',' << box.width << ',' << box.height << ']';
}

const char* modelPath(const char* variable, const char* fallback) {
    const auto* configured = std::getenv(variable);
    const auto* path = configured && *configured ? configured : fallback;
    if (!fs::is_regular_file(path)) {
        throw std::runtime_error(std::string("Missing ONNX model: ") + path
            + ". See README.md or set " + variable + ".");
    }
    return path;
}

bool safeId(const std::string& id) {
    return !id.empty() && id.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789-") == std::string::npos;
}

} // namespace

int main(int argc, char** argv) {
    const bool offlineEvaluation = argc == 2 && std::string(argv[1]) == "--offline-evaluation";
    if (argc != 1 && !offlineEvaluation) {
        std::cerr << "Usage: shirt-worker [--offline-evaluation]\n";
        return 1;
    }
    try {
        cv::setNumThreads(4);
        Detector detector(modelPath("SHIRT_PERSON_MODEL", SHIRT_DEFAULT_PERSON_MODEL),
                          modelPath("SHIRT_CLOTHES_MODEL", SHIRT_DEFAULT_CLOTHES_MODEL));
        const auto orb = cv::ORB::create(450);
        std::vector<Reference> references;
        std::cout << "{\"ready\":true}" << std::endl;
        for (std::string line; std::getline(std::cin, line);) {
            try {
                std::istringstream command(line);
                std::string operation;
                std::getline(command, operation, '\t');
                if (operation == "reset") {
                    detector.reset();
                    std::cout << "{\"ok\":true}" << std::endl;
                    continue;
                }
                std::string path;
                const bool referenceCrop = operation == "eval_reference_crop";
                if (offlineEvaluation && (referenceCrop || operation == "eval_crop")) {
                    std::string output;
                    std::getline(command, path, '\t');
                    std::getline(command, output);
                    auto image = cv::imread(path);
                    if (image.empty() || (referenceCrop && !normalizedPhoto(image))) {
                        std::cout << "{\"error\":\"invalid_frame\"}" << std::endl;
                        continue;
                    }
                    const auto started = Clock::now();
                    auto detection = referenceCrop ? detector.locate(image) : detector.track(image);
                    if (referenceCrop) locateReference(detection, image);
                    const double detectionMs = elapsedMilliseconds(started);
                    const bool detected = !detection.shirt.empty() && cv::countNonZero(detection.mask) > 0;
                    const auto cropStarted = Clock::now();
                    const auto crop = detected ? evaluationCrop(image, detection) : cv::Mat{};
                    const double cropMs = elapsedMilliseconds(cropStarted);
                    if (detected && !cv::imwrite(output, crop))
                        throw std::runtime_error("Could not write the evaluation crop.");
                    std::cout << "{\"detected\":" << (detected ? "true" : "false")
                              << ",\"personTrackId\":" << detection.personTrackId
                              << ",\"trackId\":" << detection.trackId
                              << ",\"detection_ms\":" << detectionMs << ",\"crop_ms\":" << cropMs
                              << '}' << std::endl;
                    continue;
                }
                const bool demoPrimary = operation == "add_demo_primary";
                const bool liveReference = operation == "add_live_reference";
                const bool maskedReference = operation == "add_masked_reference";
                if (operation == "add" || demoPrimary || liveReference || maskedReference) {
                    std::string garment, photo, output;
                    std::getline(command, garment, '\t');
                    std::getline(command, photo, '\t');
                    std::getline(command, output, '\t');
                    std::getline(command, path);
                    if (!safeId(garment) || !safeId(photo))
                        throw std::runtime_error("Invalid reference ID.");
                    const auto referenceStarted = offlineEvaluation ? Clock::now() : Clock::time_point{};
                    cv::Mat image = cv::imread(path, maskedReference ? cv::IMREAD_UNCHANGED : cv::IMREAD_COLOR);
                    cv::Mat shirt, mask;
                    if (maskedReference && image.type() == CV_8UC4) {
                        cv::extractChannel(image, mask, 3);
                        cv::cvtColor(image, shirt, cv::COLOR_BGRA2BGR);
                    } else if (!maskedReference && normalizedPhoto(image)) {
                        auto detection = detector.locate(image);
                        if (!liveReference) locateReference(detection, image);
                        if (!detection.shirt.empty()) {
                            shirt = image(detection.shirt);
                            mask = detection.mask;
                        }
                    } else {
                        std::cout << "{\"ok\":false,\"reason\":\"invalid_photo\"}" << std::endl;
                        continue;
                    }
                    Features features;
                    std::vector<Features> narrower;
                    if (!shirt.empty() && liveReference) {
                        const auto bounds = cv::boundingRect(mask);
                        if (bounds.empty()) {
                            shirt.release();
                        } else {
                            mask = mask(bounds);
                            cv::Mat isolated = cv::Mat::zeros(bounds.size(), CV_8UC3);
                            shirt(bounds).copyTo(isolated, mask);
                            shirt = isolated;
                        }
                    }
                    if (!shirt.empty()) features = describe(shirt, mask, orb, demoPrimary ? &narrower : nullptr);
                    if (features.mask.empty() || ((liveReference || maskedReference) && features.descriptors.empty())) {
                        std::cout << "{\"ok\":false,\"reason\":\"no_reference_shirt\"}" << std::endl;
                        continue;
                    }
                    const double referenceMs = offlineEvaluation ? elapsedMilliseconds(referenceStarted) : 0.0;
                    if (liveReference) {
                        cv::cvtColor(shirt, image, cv::COLOR_BGR2BGRA);
                        cv::insertChannel(mask, image, 3);
                    }
                    if (!output.empty() && !cv::imwrite(output, image))
                        throw std::runtime_error("Could not write reference image.");
                    if (liveReference || maskedReference) {
                        const auto existing = std::find_if(references.begin(), references.end(), [&](const Reference& ref) {
                            return ref.garment == garment && ref.photo == photo;
                        });
                        if (existing != references.end()) references.erase(existing);
                    }
                    references.push_back({garment, photo, std::move(features), std::move(narrower), demoPrimary});
                    std::cout << "{\"ok\":true";
                    if (offlineEvaluation) std::cout << ",\"timing\":{\"reference_ms\":" << referenceMs << '}';
                    std::cout << '}' << std::endl;
                    continue;
                }
                if (operation == "remove") {
                    std::string garment;
                    std::getline(command, garment);
                    references.erase(std::remove_if(references.begin(), references.end(), [&](const Reference& ref) {
                        return ref.garment == garment;
                    }), references.end());
                    std::cout << "{\"ok\":true}" << std::endl;
                    continue;
                }
                if (operation == "remove_photo") {
                    std::string garment, photo;
                    std::getline(command, garment, '\t');
                    std::getline(command, photo);
                    references.erase(std::remove_if(references.begin(), references.end(), [&](const Reference& ref) {
                        return ref.garment == garment && ref.photo == photo;
                    }), references.end());
                    std::cout << "{\"ok\":true}" << std::endl;
                    continue;
                }
                const bool demo = operation == "frame_demo";
                const bool live = operation == "frame_live";
                const bool offlineProducts = offlineEvaluation && operation == "eval_frame_products";
                const bool evaluationTiming = live || offlineProducts;
                const bool scoped = demo || live || operation == "frame_products" || offlineProducts;
                if (!scoped && operation != "frame")
                    throw std::runtime_error("Unknown worker command.");
                std::unordered_set<std::string> selected;
                if (scoped) {
                    std::getline(command, path, '\t');
                    while (command.good()) {
                        std::string garment;
                        std::getline(command, garment, '\t');
                        if (!safeId(garment))
                            throw std::runtime_error("Invalid reference ID.");
                        selected.insert(std::move(garment));
                    }
                } else {
                    std::getline(command, path);
                }
                auto frame = cv::imread(path);
                if (frame.empty()) {
                    std::cout << "{\"error\":\"invalid_frame\"}" << std::endl;
                    continue;
                }
                const auto detectionStarted = evaluationTiming ? Clock::now() : Clock::time_point{};
                auto detection = detector.track(frame);
                const double detectionMs = evaluationTiming ? elapsedMilliseconds(detectionStarted) : 0.0;
                const auto matchingStarted = evaluationTiming ? Clock::now() : Clock::time_point{};
                const auto eligible = [&](const Reference& reference) {
                    return !scoped || selected.count(reference.garment) != 0;
                };
                const bool hasEligibleReferences = scoped
                    ? std::any_of(references.begin(), references.end(), eligible) : !references.empty();
                std::map<std::string, Score> byGarment;
                Score baseline, alternate, perspective;
                cv::Mat continuityColor;
                const char* status = detection.crowded ? "multiple_people" : "no_shirt";
                if (!hasEligibleReferences && (scoped || !detection.shirt.empty())) {
                    status = "empty_catalog";
                } else if (!detection.shirt.empty()) {
                    status = "hold";
                    const auto query = describe(frame(detection.shirt), detection.mask, orb);
                    if (!query.mask.empty()) {
                        if (scoped && !offlineProducts) continuityColor = query.colors;
                        for (const auto& reference : references) {
                            if (!eligible(reference))
                                continue;
                            auto score = compare(query, reference, demo || live);
                            if (demo) {
                                if (reference.demoPrimary) {
                                    baseline = score;
                                    if (scoreRejection(baseline, true) && !geometricPass(baseline)) {
                                        for (const auto& variant : reference.narrower) {
                                            Score trial = baseline;
                                            trial.consistent = 0;
                                            trial.detailMatches = orbMatches(query, variant, &trial.consistent);
                                            trial.value += 0.17 * (std::min(17, trial.detailMatches)
                                                                - std::min(17, baseline.detailMatches)) / 17.0;
                                            if (!perspective.reference || (geometricPass(trial) && !geometricPass(perspective))
                                                || (geometricPass(trial) == geometricPass(perspective)
                                                    && trial.consistent > perspective.consistent))
                                                perspective = trial;
                                        }
                                    }
                                } else alternate = score;
                                continue;
                            }
                            auto [chosen, inserted] = byGarment.try_emplace(reference.garment, score);
                            if (!inserted && score.value > chosen->second.value)
                                chosen->second = score;
                        }
                    }
                }
                if (demo && baseline.reference) {
                    const bool useAlternate = scoreRejection(baseline, true) && alternate.reference
                        && (!scoreRejection(alternate, true) ||
                            (!geometricPass(baseline) && geometricPass(alternate)));
                    const auto& chosen = useAlternate ? alternate : baseline;
                    const bool usePerspective = scoreRejection(chosen, true) && !geometricPass(chosen)
                        && geometricPass(perspective);
                    byGarment.emplace(baseline.reference->garment, usePerspective ? perspective : chosen);
                }
                std::vector<Score> ranked;
                for (const auto& entry : byGarment)
                    ranked.push_back(entry.second);
                std::sort(ranked.begin(), ranked.end(), [](const Score& a, const Score& b) {
                    return a.value > b.value;
                });
                // Plain garments need very similar color and cloth texture before they are shown.
                // ORB evidence permits more variation in textured clothing, with a separate color floor.
                // A single product cannot be checked against alternatives, so it needs ORB evidence.
                const bool requireDetail = live || (scoped && ranked.size() == 1);
                const bool separated = !ranked.empty() &&
                    (ranked.size() == 1 || ranked[0].value - ranked[1].value >= minimumMargin);
                const auto* rejected = ranked.empty() ? "no_features" : !separated ? "margin"
                    : scoreRejection(ranked[0], requireDetail);
                const bool accepted = separated && (!rejected || ((demo || live) && geometricPass(ranked[0])));
                const bool strongOrb = accepted && (demo || live || !scoreRejection(ranked[0], true));
                if (accepted)
                    status = "candidate";
                const double matchingMs = evaluationTiming ? elapsedMilliseconds(matchingStarted) : 0.0;
                std::cout << "{\"status\":\"" << status << "\",\"trackId\":" << detection.trackId
                          << ",\"personTrackId\":" << detection.personTrackId << ",\"person\":";
                boxJson(detection.person);
                std::cout << ",\"shirt\":";
                boxJson(detection.shirt);
                std::cout << ",\"candidate\":";
                if (accepted) {
                    const auto& top = ranked.front();
                    std::cout << "{\"garment\":\"" << top.reference->garment
                              << "\",\"photo\":\"" << top.reference->photo << "\"";
                    if (!offlineProducts) std::cout << ",\"strongOrb\":" << (strongOrb ? "true" : "false");
                    std::cout << '}';
                } else {
                    std::cout << "null";
                }
                std::cout << ",\"ranked\":[";
                for (std::size_t i = 0; i < ranked.size(); ++i) {
                    const auto& score = ranked[i];
                    if (i)
                        std::cout << ',';
                    std::cout << "{\"garment\":\"" << score.reference->garment
                              << "\",\"photo\":\"" << score.reference->photo
                              << "\",\"score\":" << score.value << ",\"color\":" << score.color << ",\"textureDifference\":" << score.textureDifference
                              << ",\"detailMatches\":" << score.detailMatches;
                    if (live) std::cout << ",\"consistent\":" << score.consistent;
                    std::cout << '}';
                }
                std::cout << ']';
                if (demo) {
                    std::cout << ",\"demoScores\":{\"baseline\":";
                    demoScoreJson(baseline);
                    std::cout << ",\"alternate\":";
                    demoScoreJson(alternate);
                    std::cout << ",\"perspective\":";
                    demoScoreJson(perspective, true);
                    std::cout << '}';
                } else if (scoped) {
                    const bool appearance = accepted && !requireDetail
                        && ranked[0].color >= 0.90 && ranked[0].textureDifference <= 1.0;
                    const char* evidence = accepted ? (appearance ? "appearance" : "orb") : rejected;
                    std::cout << ",\"productDecision\":{\"evidence\":\"" << evidence << "\",\"margin\":";
                    if (ranked.size() > 1) std::cout << ranked[0].value - ranked[1].value;
                    else std::cout << "null";
                    std::cout << '}';
                }
                if (!continuityColor.empty()) {
                    std::cout << ",\"continuityColor\":";
                    continuityColorJson(continuityColor);
                }
                if (evaluationTiming) std::cout << ",\"timing\":{\"detection_ms\":" << detectionMs
                                                << ",\"matching_ms\":" << matchingMs << '}';
                std::cout << '}' << std::endl;
            } catch (const std::exception& error) {
                std::cerr << error.what() << '\n';
                std::cout << "{\"error\":\"analysis_failed\"}" << std::endl;
            }
        }
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
