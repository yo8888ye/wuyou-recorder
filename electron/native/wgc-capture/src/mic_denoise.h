#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

// 麦克风的轻量降噪（「智能降噪」开关落到这里）。
//
// 两段，都是确定性的、逐帧跑得起的 DSP，不依赖任何模型下载：
//   1. 二阶 Butterworth 高通（默认 90 Hz）。空调低频哼声、桌面震动、键盘低频
//      闷响都在这一层被拿掉，同时不碰人声的基频区。
//   2. 软膝噪声闸（向下扩张器）。用包络估当前电平，低于开口阈值时按比例往下
//      压（最低压到 floorGain），GAIN 本身再做时间平滑，所以是「慢慢变小声」而
//      不是「啪一下切断」，不会有那种一段一段的空洞感。
//
// 这一层不是 AI 谱减（DeepFilterNet 之类留给后面的版本）：它压得住稳态底噪，
// 对风扇、空调、电流声有效，对同频段的人声噪声无能为力。文案上不许宣称更强。
//
// 纯 C++、不含 Windows 头，因此可以在 Linux/macOS 上直接编译单元测试
// （见 mic_denoise_test.cpp），Windows 侧只负责把 PCM 块喂进来。
class MicrophoneDenoise {
public:
    struct Parameters {
        // 低于这个电平开始往下压（线性幅度，约 -38 dBFS）。
        double openThreshold = 0.0126;
        // 完全无声时压到的最小增益（约 -16 dB）。
        double floorGain = 0.12;
        // 高通截止频率。
        double highPassHz = 90.0;
        // 包络上升 / 下降时间常数（秒）。
        double attackSeconds = 0.002;
        double releaseSeconds = 0.150;
        // 增益平滑时间常数（秒）：决定「变小声」有多快，太短会听出抖动。
        double gainSmoothingSeconds = 0.005;
    };

    // bytesPerSample 取 2 / 4；isFloat 说明这块数据是 IEEE float32 还是整数 PCM。
    // 采样率或声道数变化时重新调用即可（会重置状态）。
    void configure(uint32_t sampleRate,
                   uint32_t channels,
                   uint32_t bytesPerSample,
                   bool isFloat,
                   bool enabled,
                   const Parameters* parameters = nullptr);

    // 打开/关闭而不重建状态：关掉时后面的块原样通过。
    void setEnabled(bool enabled);
    bool enabled() const { return enabled_; }

    void reset();

    // 就地处理一个交错 PCM 块。byteCount 必须是 blockAlign 的整数倍
    // （不是的话尾部那几个字节原样留着，不做半帧处理）。
    void processBytes(uint8_t* data, size_t byteCount);

    // 给测试和日志用：最近一帧的包络与增益。
    double lastEnvelope() const { return envelope_; }
    double lastGain() const { return gain_; }

private:
    void processFrame(double* channels);

    bool configured_ = false;
    bool enabled_ = false;
    uint32_t sampleRate_ = 48000;
    uint32_t channels_ = 1;
    uint32_t bytesPerSample_ = 2;
    bool isFloat_ = false;
    Parameters params_{};

    // 高通：每声道两组状态（Direct Form II 转置）。
    double hpB0_ = 1.0, hpB1_ = 0.0, hpB2_ = 0.0, hpA1_ = 0.0, hpA2_ = 0.0;
    std::vector<double> hpZ1_;
    std::vector<double> hpZ2_;

    double envelope_ = 0.0;
    double gain_ = 1.0;
    double attackCoef_ = 0.0;
    double releaseCoef_ = 0.0;
    double gainCoef_ = 0.0;
};
