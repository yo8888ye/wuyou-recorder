#include "mic_denoise.h"

#include <algorithm>
#include <array>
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

// 基 2 原地 FFT（长度固定 512）。旋转因子的 cos/sin 表在 configure 里算好，
// 蝶形里只查表，不调用三角函数。
template <int N>
void fftTransform(double* re, double* im, const double* cosTable, const double* sinTable, bool inverse) {
    for (int i = 1, j = 0; i < N; ++i) {
        int bit = N >> 1;
        for (; j & bit; bit >>= 1) {
            j ^= bit;
        }
        j ^= bit;
        if (i < j) {
            std::swap(re[i], re[j]);
            std::swap(im[i], im[j]);
        }
    }
    for (int len = 2; len <= N; len <<= 1) {
        const int step = N / len;
        for (int i = 0; i < N; i += len) {
            for (int k = 0; k < len / 2; ++k) {
                const double wr = cosTable[k * step];
                const double wi = inverse ? sinTable[k * step] : -sinTable[k * step];
                const double xr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi;
                const double xi = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
                re[i + k + len / 2] = re[i + k] - xr;
                im[i + k + len / 2] = im[i + k] - xi;
                re[i + k] += xr;
                im[i + k] += xi;
            }
        }
    }
    if (inverse) {
        for (int i = 0; i < N; ++i) {
            re[i] /= N;
            im[i] /= N;
        }
    }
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

    // 谱减：汉宁窗（周期性）+ 旋转因子表 + 每声道状态
    fftWindow_.assign(kFftSize, 0.0);
    for (int i = 0; i < kFftSize; ++i) {
        fftWindow_[i] = 0.5 - 0.5 * std::cos(2.0 * kPi * static_cast<double>(i) / kFftSize);
    }
    fftCos_.assign(kFftSize / 2, 0.0);
    fftSin_.assign(kFftSize / 2, 0.0);
    for (int i = 0; i < kFftSize / 2; ++i) {
        fftCos_[i] = std::cos(2.0 * kPi * static_cast<double>(i) / kFftSize);
        fftSin_[i] = std::sin(2.0 * kPi * static_cast<double>(i) / kFftSize);
    }
    spectral_.assign(channels_, SpectralChannel{});
    for (auto& channel : spectral_) {
        channel.window.assign(kFftSize, 0.0);
        channel.overlap.assign(kFftSize, 0.0);
        channel.smooth.assign(kBins, 0.0);
        channel.noise.assign(kBins, 0.0);
        channel.cleanPrev.assign(kBins, 0.0);
        channel.gainPrev.assign(kBins, 1.0);
        channel.writePos = 0;
        channel.outRead = 0;
        channel.sinceLastHop = 0;
        channel.primeBlocks = 0;
        channel.primed = false;
    }
    const double hopSeconds = static_cast<double>(kHopSize) / sampleRate_;
    noiseDownCoef_ = 1.0 - std::exp(-hopSeconds / std::max(params_.spectralNoiseDownSeconds, 1e-3));
    noiseUpCoef_ = 1.0 - std::exp(-hopSeconds / std::max(params_.spectralNoiseUpSeconds, 1e-3));
    noiseCatchUpCoef_ = 1.0 - std::exp(-hopSeconds / std::max(params_.spectralNoiseCatchUpSeconds, 1e-3));
    primeBlockCount_ = std::max(
        1, static_cast<int>(std::lround(params_.spectralPrimeSeconds / std::max(hopSeconds, 1e-6))));
    spectralFloorGain_ = std::pow(10.0, params_.spectralFloorDb / 20.0);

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
    for (auto& channel : spectral_) {
        std::fill(channel.window.begin(), channel.window.end(), 0.0);
        std::fill(channel.overlap.begin(), channel.overlap.end(), 0.0);
        std::fill(channel.smooth.begin(), channel.smooth.end(), 0.0);
        std::fill(channel.noise.begin(), channel.noise.end(), 0.0);
        std::fill(channel.cleanPrev.begin(), channel.cleanPrev.end(), 0.0);
        std::fill(channel.gainPrev.begin(), channel.gainPrev.end(), 1.0);
        channel.writePos = 0;
        channel.outRead = 0;
        channel.sinceLastHop = 0;
        channel.primed = false;
    }
    envelope_ = 0.0;
    gain_ = 1.0;
}

void MicrophoneDenoise::applyHighPass(double* channelSamples) {
    for (uint32_t channel = 0; channel < channels_; ++channel) {
        const double input = channelSamples[channel];
        const double out = hpB0_ * input + hpZ1_[channel];
        hpZ1_[channel] = hpB1_ * input - hpA1_ * out + hpZ2_[channel];
        hpZ2_[channel] = hpB2_ * input - hpA2_ * out;
        channelSamples[channel] = out;
    }
}

void MicrophoneDenoise::applyGate(double* channelSamples) {
    double peak = 0.0;
    for (uint32_t channel = 0; channel < channels_; ++channel) {
        peak = std::max(peak, std::fabs(channelSamples[channel]));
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

void MicrophoneDenoise::spectralRunBlock(SpectralChannel& channel) {
    std::array<double, kFftSize> re{};
    std::array<double, kFftSize> im{};

    // 环形缓冲里 writePos 指向最老那一个样本；按时间顺序乘窗再进 FFT。
    for (int i = 0; i < kFftSize; ++i) {
        const int index = (channel.writePos + i) % kFftSize;
        re[i] = channel.window[index] * fftWindow_[i];
    }
    fftTransform<kFftSize>(re.data(), im.data(), fftCos_.data(), fftSin_.data(), false);

    const double over = std::max(params_.spectralOverSubtraction, 1.0);
    for (int k = 0; k < kBins; ++k) {
        const double power = re[k] * re[k] + im[k] * im[k];
        // 噪声跟踪看「时间平滑后的功率」而不是瞬时功率：白噪声瞬时值抖动大，
        // 直接跟瞬时值会把噪声谱拉到分布的低尾，估计偏低、压不下去。
        channel.smooth[k] += (power - channel.smooth[k]) * 0.3;

        if (!channel.primed) {
            // 开头这一段：累加均值当噪声谱，本帧原样放行（增益 1）。
            channel.noise[k] += power / static_cast<double>(primeBlockCount_);
            continue;
        }

        // 噪声谱跟踪：变小了跟得快，变大了跟得慢。
        // 功率高出噪声 6 dB 以上时判为「这里有人在说话」，暂停向上跟踪——
        // 否则一个持续的长元音会被当成噪声吸进噪声谱，越讲越被削。
        const bool speechPresent = power > channel.noise[k] * 4.0;
        double coef;
        if (channel.smooth[k] < channel.noise[k]) {
            coef = noiseDownCoef_;
        } else if (speechPresent) {
            coef = 0.0;
        } else {
            // 底噪整体变吵（比如风扇提速）：差距大就快跟，差距小就慢跟
            coef = channel.smooth[k] > channel.noise[k] * 2.5 ? noiseCatchUpCoef_ : noiseUpCoef_;
        }
        channel.noise[k] += (channel.smooth[k] - channel.noise[k]) * coef;

        const double noise = std::max(channel.noise[k] * over, 1e-14);
        const double gamma = power / noise;
        // 决策导向先验 SNR：把上一帧的干净功率折进来，避免逐帧跳变
        double xi = 0.98 * (channel.gainPrev[k] * channel.gainPrev[k] * channel.cleanPrev[k] / noise)
                    + 0.02 * std::max(gamma - 1.0, 0.0);
        xi = std::max(xi, 1e-6);
        const double g = std::max(xi / (1.0 + xi), spectralFloorGain_);  // Wiener 增益 + 下限
        channel.cleanPrev[k] = g * g * power;
        channel.gainPrev[k] = g;
    }
    if (!channel.primed) {
        // 学完噪声的那一帧：增益仍是 1（已经 continue 过了），下一帧才开始压
        ++channel.primeBlocks;
        if (channel.primeBlocks >= primeBlockCount_) {
            channel.primed = true;
            for (int k = 0; k < kBins; ++k) {
                channel.cleanPrev[k] = channel.noise[k];
                channel.gainPrev[k] = 1.0;
            }
        }
    }

    // 频点方向 3 点平滑：把孤立的尖刺（音乐噪声）抹掉，再兜一次底。
    // 注意共轭对称的镜像频点必须用同一个增益，否则逆变换出来会带虚部。
    std::array<double, kBins> smoothed{};
    for (int k = 0; k < kBins; ++k) {
        const double previous = channel.gainPrev[k > 0 ? k - 1 : 0];
        const double next = channel.gainPrev[k + 1 < kBins ? k + 1 : kBins - 1];
        smoothed[k] = std::max(0.25 * previous + 0.5 * channel.gainPrev[k] + 0.25 * next, spectralFloorGain_);
    }
    for (int k = 0; k < kFftSize; ++k) {
        const int bin = k <= kFftSize / 2 ? k : kFftSize - k;
        re[k] *= smoothed[bin];
        im[k] *= smoothed[bin];
    }

    fftTransform<kFftSize>(re.data(), im.data(), fftCos_.data(), fftSin_.data(), true);

    // 重叠相加：4 倍重叠的汉宁窗权重和为 1.5；写入位置跟输出读指针同一套索引。
    for (int i = 0; i < kFftSize; ++i) {
        const int index = (channel.outRead + i) % kFftSize;
        channel.overlap[index] += re[i] * fftWindow_[i] / 1.5;
    }
    for (int k = 0; k < kBins; ++k) {
        channel.gainPrev[k] = smoothed[k];
    }
}

void MicrophoneDenoise::spectralFeed(SpectralChannel& channel, double sample, double& output) {
    channel.window[channel.writePos] = sample;
    channel.writePos = (channel.writePos + 1) % kFftSize;  // 写完之后指向最老样本
    ++channel.sinceLastHop;
    if (channel.sinceLastHop >= static_cast<size_t>(kHopSize)) {
        channel.sinceLastHop = 0;
        spectralRunBlock(channel);
    }
    output = channel.overlap[channel.outRead];
    channel.overlap[channel.outRead] = 0.0;
    channel.outRead = (channel.outRead + 1) % kFftSize;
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

        applyHighPass(frame.data());

        if (params_.spectralEnabled) {
            for (uint32_t channel = 0; channel < channels_; ++channel) {
                double out = 0.0;
                spectralFeed(spectral_[channel], frame[channel], out);
                frame[channel] = out;
            }
        }

        applyGate(frame.data());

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
