#pragma once
#include <opencv2/core.hpp>
#include <memory>
#include <string>

struct Detection {
    cv::Rect person, shirt;
    cv::Mat mask;
    int trackId = 0;
    int personTrackId = 0;
    bool crowded = false;
};

class Detector {
public:
    Detector(const std::string& personModel, const std::string& clothesModel);
    ~Detector();
    Detection locate(const cv::Mat& frame);
    Detection track(const cv::Mat& frame);
    void reset();
private:
    struct State;
    std::unique_ptr<State> state;
};
