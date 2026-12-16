#include "mic_denoise.h"

#include <algorithm>
#include <cmath>

// MSVC 不开 _USE_MATH_DEFINES 就没有 M_PI，自带一份。
static const double kPi = 3.14159265358979323846;

namespace {

double timeCoefficient(double seconds, double sampleRate) {
    if (seconds <= 0.0 || sampleRate <= 0.0) {
        return 1.0;
    }
    return 1.0 - std::exp(-1.0 / (seconds * sampleRate));
}

}  // namespace

void MicrophoneDenoise::configure(uint32_t sampleRate,
                                  uint32_t channels,
                                  uint32_t bytesPerSample,
                                  bool isFloat,
                                  bool enabled,
                                  const Parameters* parameters) {
    sampleRate_ = sampleRate > 0 ? sampleRate : 48000;
    channels_ = channels > 0 ? channels : 1;
    bytesPerSample_ = bytesPerSample == 4 ? 4 : 2;
    isFloat_ = isFloat;
    params_ = parameters ? *parameters : Parameters{};
    enabled_ = enabled;

    // Butterworth 二阶高通（RBJ cookbook），Q = 0.70710678。
    const double omega = 2.0 * kPi * std::min(params_.highPassHz, sampleRate_ * 0.45) / sampleRate_;
    const double cosOmega = std::cos(omega);
    const double alpha = std::sin(omega) / (2.0 * 0.7071067811865476);
    const double a0 = 1.0 + alpha;
    hpB0_ = (1.0 + cosOmega) / 2.0 / a0;
    hpB1_ = -(1.0 + cosOmega) / a0;
    hpB2_ = hpB0_;
    hpA1_ = -2.0 * cosOmega / a0;
    hpA2_ = (1.0 - alpha) / a0;

    hpZ1_.assign(channels_, 0.0);
    hpZ2_.assign(channels_, 0.0);

    attackCoef_ = timeCoefficient(params_.attackSeconds, static_cast<double>(sampleRate_));
    releaseCoef_ = timeCoefficient(params_.releaseSeconds, static_cast<double>(sampleRate_));
    gainCoef_ = timeCoefficient(params_.gainSmoothingSeconds, static_cast<double>(sampleRate_));

    configured_ = true;
    envelope_ = 0.0;
    gain_ = 1.0;
}

void MicrophoneDenoise::setEnabled(bool enabled) {
    enabled_ = enabled;
}

void MicrophoneDenoise::reset() {
    std::fill(hpZ1_.begin(), hpZ1_.end(), 0.0);
    std::fill(hpZ2_.begin(), hpZ2_.end(), 0.0);
    envelope_ = 0.0;
    gain_ = 1.0;
}

void MicrophoneDenoise::processFrame(double* channelSamples) {
    double peak = 0.0;
    for (uint32_t channel = 0; channel < channels_; ++channel) {
        const double input = channelSamples[channel];
        const double out = hpB0_ * input + hpZ1_[channel];
        hpZ1_[channel] = hpB1_ * input - hpA1_ * out + hpZ2_[channel];
        hpZ2_[channel] = hpB2_ * input - hpA2_ * out;
        channelSamples[channel] = out;
        peak = std::max(peak, std::fabs(out));
    }

    // 包络：抬起快（人声不能被吞掉开头），落下慢（字尾不能被切成一块一块）。
    envelope_ += (peak - envelope_) * (peak > envelope_ ? attackCoef_ : releaseCoef_);

    // 软膝：低于开口阈值按比例往下走，到 floorGain 封顶；阈值以上原样。
    double target = 1.0;
    if (envelope_ < params_.openThreshold) {
        // 指数 1.5 而不是线性：越靠近无声，压得越快，稳态底噪才真能掉下去；
        // 线性时噪声只掉 5 dB 左右，等于没开。
        const double ratio = params_.openThreshold > 0.0 ? envelope_ / params_.openThreshold : 0.0;
        target = params_.floorGain + (1.0 - params_.floorGain) * std::pow(ratio, 1.5);
    }
    gain_ += (target - gain_) * gainCoef_;

    for (uint32_t channel = 0; channel < channels_; ++channel) {
        channelSamples[channel] *= gain_;
    }
}

void MicrophoneDenoise::processBytes(uint8_t* data, size_t byteCount) {
    if (!configured_ || !enabled_ || !data) {
        return;
    }

    const size_t blockAlign = static_cast<size_t>(bytesPerSample_) * channels_;
    const size_t frames = byteCount / blockAlign;
    if (frames == 0) {
        return;
    }

    std::vector<double> frame(channels_, 0.0);
    for (size_t index = 0; index < frames; ++index) {
        uint8_t* base = data + index * blockAlign;
        for (uint32_t channel = 0; channel < channels_; ++channel) {
            uint8_t* sample = base + channel * bytesPerSample_;
            if (isFloat_) {
                frame[channel] = static_cast<double>(*reinterpret_cast<const float*>(sample));
            } else if (bytesPerSample_ == 4) {
                frame[channel] = static_cast<double>(*reinterpret_cast<const int32_t*>(sample)) / 2147483648.0;
            } else {
                frame[channel] = static_cast<double>(*reinterpret_cast<const int16_t*>(sample)) / 32768.0;
            }
        }

        processFrame(frame.data());

        for (uint32_t channel = 0; channel < channels_; ++channel) {
            uint8_t* sample = base + channel * bytesPerSample_;
            if (isFloat_) {
                *reinterpret_cast<float*>(sample) = static_cast<float>(frame[channel]);
            } else if (bytesPerSample_ == 4) {
                const double scaled = frame[channel] * 2147483648.0;
                *reinterpret_cast<int32_t*>(sample) = static_cast<int32_t>(
                    std::clamp(scaled, -2147483648.0, 2147483647.0));
            } else {
                const double scaled = frame[channel] * 32768.0;
                *reinterpret_cast<int16_t*>(sample) = static_cast<int16_t>(
                    std::clamp(scaled, -32768.0, 32767.0));
            }
        }
    }
}
