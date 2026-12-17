// 降噪的真实行为在这里钉住：稳态底噪必须真的掉下去，正常音量的说话不能被动，
// 关掉开关时必须逐字节原样通过（否则开关就是假开关）。
#include "mic_denoise.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <random>
#include <vector>

namespace {

int failures = 0;

void expect(bool condition, const char* what) {
    if (!condition) {
        std::printf("FAIL: %s\n", what);
        ++failures;
    }
}

double rmsDb(const std::vector<float>& samples, size_t from, size_t to) {
    double energy = 0.0;
    for (size_t i = from; i < to; ++i) {
        energy += static_cast<double>(samples[i]) * samples[i];
    }
    const size_t count = to > from ? to - from : 1;
    return 10.0 * std::log10(std::max(energy / count, 1e-20));
}

std::vector<float> makeSignal(double noiseAmplitude, double voiceAmplitude, uint32_t sampleRate, size_t frames) {
    std::vector<float> samples(frames);
    std::mt19937 rng(7);
    std::normal_distribution<double> gaussian(0.0, 1.0);
    for (size_t i = 0; i < frames; ++i) {
        const double t = static_cast<double>(i) / sampleRate;
        double value = noiseAmplitude * gaussian(rng);
        if (t >= 1.0) {
            value += voiceAmplitude * std::sin(2.0 * 3.14159265358979323846 * 300.0 * t);
        }
        samples[i] = static_cast<float>(value);
    }
    return samples;
}

void testFloorComesDown() {
    const uint32_t rate = 48000;
    const size_t frames = rate * 2;
    auto samples = makeSignal(0.0018, 0.25, rate, frames);  // 底噪约 -55 dBFS，之后是 -12 dBFS 的说话
    const double noiseBefore = rmsDb(samples, 0, rate * 95 / 100);

    MicrophoneDenoise denoise;
    denoise.configure(rate, 1, 4, true, true);
    denoise.processBytes(reinterpret_cast<uint8_t*>(samples.data()), samples.size() * sizeof(float));

    const double noiseAfter = rmsDb(samples, 0, rate * 95 / 100);
    expect(noiseAfter <= noiseBefore - 8.0, "steady noise floor drops by at least 8 dB");

    // 说话段不能被吃掉：-12 dBFS 远高于 -38 dBFS 的开口阈值。
    const double voiceAfter = rmsDb(samples, rate * 110 / 100, rate * 190 / 100);
    expect(voiceAfter > -18.0, "speech stays above -18 dBFS");
    for (float value : samples) {
        expect(std::isfinite(value), "no NaN or Inf in output");
    }
}

void testLoudSteadyNoiseIsSuppressed() {
    const uint32_t rate = 48000;
    const size_t frames = rate * 2;
    auto samples = makeSignal(0.018, 0.0, rate, frames);  // 响底噪（-35 dBFS），稳态、宽频
    // 前 0.3 秒是「学噪声」的放行段，量稳态就看后半段
    const size_t from = frames * 4 / 10;
    const double before = rmsDb(samples, from, frames);

    MicrophoneDenoise denoise;
    denoise.configure(rate, 1, 4, true, true);
    denoise.processBytes(reinterpret_cast<uint8_t*>(samples.data()), samples.size() * sizeof(float));

    // 有了谱减，-35 dBFS 的稳态宽频噪声本来就该被压下去（以前只有闸，压不动）。
    // 但不能压成 0：留着 -18 dB 的增益底，听感上是「变轻」而不是「切断」。
    const double after = rmsDb(samples, from, frames);
    expect(after <= before - 8.0, "loud steady noise drops at least 8 dB");
    expect(after >= before - 32.0, "loud steady noise keeps a floor, not zeroed");
}

void testDisabledIsPassThrough() {
    const uint32_t rate = 48000;
    const size_t frames = 480;
    auto samples = makeSignal(0.0018, 0.2, rate, frames);
    auto expected = samples;

    MicrophoneDenoise denoise;
    denoise.configure(rate, 1, 4, true, false);
    denoise.processBytes(reinterpret_cast<uint8_t*>(samples.data()), samples.size() * sizeof(float));

    expect(std::memcmp(samples.data(), expected.data(), samples.size() * sizeof(float)) == 0,
           "disabled denoise returns the block untouched");
}

void testPcm16RoundTrip() {
    const uint32_t rate = 48000;
    const size_t frames = 960;
    std::vector<int16_t> pcm(frames);
    for (size_t i = 0; i < frames; ++i) {
        pcm[i] = (i % 2 == 0) ? 0 : 200;  // 极低电平方波：闸要把它压下去
    }
    MicrophoneDenoise denoise;
    denoise.configure(rate, 1, 2, false, true);
    denoise.processBytes(reinterpret_cast<uint8_t*>(pcm.data()), pcm.size() * sizeof(int16_t));

    double energy = 0.0;
    size_t tail = 0;
    for (size_t i = frames / 2; i < frames; ++i) {
        energy += static_cast<double>(pcm[i]) * pcm[i];
        ++tail;
    }
    const double rms = std::sqrt(energy / tail);
    expect(rms < 120.0, "int16 path attenuates a quiet signal");
}

}  // namespace

int main() {
    testFloorComesDown();
    testLoudSteadyNoiseIsSuppressed();
    testDisabledIsPassThrough();
    testPcm16RoundTrip();
    if (failures == 0) {
        std::printf("mic_denoise_test: all checks passed\n");
        return 0;
    }
    std::printf("mic_denoise_test: %d failure(s)\n", failures);
    return 1;
}
