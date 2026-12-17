#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

// 麦克风的降噪（「智能降噪」开关落到这里）。
//
// 三段，全部是确定性 DSP，逐块跑得起、不依赖任何模型下载：
//   1. 二阶 Butterworth 高通（默认 90 Hz）。空调低频哼声、桌面震动、键盘低频
//      闷响都在这一层被拿掉，同时不碰人声的基频区。
//   2. 谱减：STFT 逐频点跟踪噪声谱 + 决策导向先验 SNR 的 Wiener 增益。
//      风扇、空调这类宽频稳态噪声主要靠这一层——噪声谱「快降慢升」逐 bin 跟踪，
//      说话频点增益接近 1，噪声频点按过减因子往下压、留 spectralFloorDb 的底。
//      512 点 FFT / 128 跳（48 kHz 下 10.7 ms 一块），重叠相加，固定延迟 10.7 ms。
//      对「跟人声同频段而且非稳态」的噪声（隔壁说话、键盘敲击）仍然无能为力。
//   3. 软膝噪声闸（向下扩张器）。谱减剩下那点细碎残留由它收尾：低于开口阈值按
//      比例往下压（最低压到 floorGain），增益做时间平滑，不会「啪一下切断」。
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

        // ── 谱减这一段的参数 ──
        bool spectralEnabled = true;
        // 过减因子：噪声谱乘这个系数后再比。越大越干净，也越容易挖出「水声」。
        double spectralOverSubtraction = 1.8;
        // 增益下限（dB）：再像噪声的频点也只压到这里，避免整块被抹平。
        double spectralFloorDb = -18.0;
        // 噪声谱跟踪时间常数（秒）：噪声变小（往下）快，噪声变大（往上）慢。
        double spectralNoiseDownSeconds = 0.05;
        double spectralNoiseUpSeconds = 1.50;
        // 估出来的噪声谱比平滑功率还低 8 dB 以上时，说明底下真变吵了，这一档用快跟随。
        double spectralNoiseCatchUpSeconds = 0.15;
        // 开头学习噪声用的时长（秒）
        double spectralPrimeSeconds = 0.30;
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
    static constexpr int kFftSize = 512;
    static constexpr int kHopSize = 128;
    static constexpr int kBins = kFftSize / 2 + 1;  // 257

    // 每条声道一份谱减状态：滑窗、噪声谱、上一帧的干净功率与增益、重叠相加缓冲。
    struct SpectralChannel {
        std::vector<double> window;     // 最近 kFftSize 个输入样本（时间顺序）
        std::vector<double> smooth;     // 逐 bin 的时间平滑功率（噪声跟踪看它，不看瞬时值）
        std::vector<double> noise;      // 逐 bin 噪声功率
        std::vector<double> cleanPrev;  // 上一帧估计的干净功率
        std::vector<double> gainPrev;   // 上一帧增益
        std::vector<double> overlap;    // kFftSize 长度的重叠相加缓冲
        int writePos = 0;               // 环形输入缓冲的写指针（写完后指向最老样本）
        int outRead = 0;                // 重叠相加缓冲的读指针
        size_t sinceLastHop = 0;
        // 开头 0.3 秒只学噪声、原样放行：噪声谱从「均值」起步，而不是从一个偏低
        // 的瞬时值慢慢爬上来（爬升要 1.5 秒的话，录第一句话时等于没开）。
        int primeBlocks = 0;
        bool primed = false;
    };

    void applyHighPass(double* channelSamples);
    void applyGate(double* channelSamples);
    void spectralFeed(SpectralChannel& channel, double sample, double& output);
    void spectralRunBlock(SpectralChannel& channel);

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

    // 谱减：汉宁窗（周期性）+ FFT 蝶形旋转因子，一次算好复用。
    std::vector<double> fftWindow_;
    std::vector<double> fftCos_;
    std::vector<double> fftSin_;
    std::vector<SpectralChannel> spectral_;
    double noiseDownCoef_ = 1.0;
    double noiseUpCoef_ = 1.0;
    double noiseCatchUpCoef_ = 1.0;
    int primeBlockCount_ = 108;
    double spectralFloorGain_ = 1.0;

    double envelope_ = 0.0;
    double gain_ = 1.0;
    double attackCoef_ = 0.0;
    double releaseCoef_ = 0.0;
    double gainCoef_ = 0.0;
};
