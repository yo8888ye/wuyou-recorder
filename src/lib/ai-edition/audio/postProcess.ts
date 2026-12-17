// 后期降噪 + 人声美化（离线，跑在渲染进程里）
//
// 与录制端的 `MicrophoneDenoise` 不同，这一层是**事后**做的：文件已经落地，
// 可以把整段看一遍再定噪声谱，因此比实时那套更稳。链路是
//   低切 → 谱减（过减因子 / 增益底 / 底噪跟随速度可调）→ 温暖 → 清晰 → 空气感
//   → 去齿音 → 压缩 → 响度归一
// 全部是确定性 DSP：不下载模型、不需要联网。

export interface AudioPostParams {
	/** 过减因子：噪声谱乘多少再减。越大压得越狠，也越容易出“水声”。 */
	alpha: number;
	/** 增益底（dB）：最狠也就压到这里，留一点底噪比压成死寂更自然。 */
	floorDb: number;
	/** 底噪跟随速度倍数：环境越不稳就调越大。 */
	follow: number;
	warmthDb: number;
	clarityDb: number;
	airDb: number;
	deEss: number;
	comp: number;
	highpassHz: number;
	targetDb: number;
}

export const DEFAULT_AUDIO_POST: AudioPostParams = {
	alpha: 1.8,
	floorDb: -20,
	follow: 1,
	warmthDb: 1.5,
	clarityDb: 1,
	airDb: 1.5,
	deEss: 0.35,
	comp: 0.35,
	highpassHz: 85,
	targetDb: -18,
};

export interface AudioPostProgress {
	/** 0..1 */
	value: number;
	stage: "analyze" | "denoise" | "beautify" | "done";
}

const FFT_SIZE = 1024;
const HOP = 256;
const BINS = FFT_SIZE / 2 + 1;

function makeFft(n: number) {
	const cos = new Float64Array(n / 2);
	const sin = new Float64Array(n / 2);
	for (let i = 0; i < n / 2; i++) {
		cos[i] = Math.cos((2 * Math.PI * i) / n);
		sin[i] = Math.sin((2 * Math.PI * i) / n);
	}
	const bits = Math.round(Math.log2(n));
	const rev = new Uint32Array(n);
	for (let i = 0; i < n; i++) {
		let r = 0;
		for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
		rev[i] = r;
	}
	return (re: Float64Array, im: Float64Array, inverse: boolean) => {
		for (let i = 0; i < n; i++) {
			const j = rev[i];
			if (j > i) {
				let t = re[i];
				re[i] = re[j];
				re[j] = t;
				t = im[i];
				im[i] = im[j];
				im[j] = t;
			}
		}
		for (let len = 2; len <= n; len <<= 1) {
			const half = len >> 1;
			const step = n / len;
			for (let i = 0; i < n; i += len) {
				for (let k = 0; k < half; k++) {
					const wr = cos[k * step];
					const wi = inverse ? sin[k * step] : -sin[k * step];
					const a = i + k;
					const b = a + half;
					const xr = re[b] * wr - im[b] * wi;
					const xi = re[b] * wi + im[b] * wr;
					re[b] = re[a] - xr;
					im[b] = im[a] - xi;
					re[a] += xr;
					im[a] += xi;
				}
			}
		}
		if (inverse) {
			for (let i = 0; i < n; i++) {
				re[i] /= n;
				im[i] /= n;
			}
		}
	};
}

interface Biquad {
	b0: number;
	b1: number;
	b2: number;
	a1: number;
	a2: number;
	z1: number;
	z2: number;
}

function biquad(kind: "peak" | "lowshelf" | "highshelf" | "hp", f0: number, q: number, gainDb: number, sr: number): Biquad {
	const A = 10 ** (gainDb / 40);
	const w = (2 * Math.PI * f0) / sr;
	const cs = Math.cos(w);
	const sn = Math.sin(w);
	const al = sn / (2 * q);
	let b0: number;
	let b1: number;
	let b2: number;
	let a0: number;
	let a1: number;
	let a2: number;
	if (kind === "peak") {
		b0 = 1 + al * A;
		b1 = -2 * cs;
		b2 = 1 - al * A;
		a0 = 1 + al / A;
		a1 = -2 * cs;
		a2 = 1 - al / A;
	} else if (kind === "lowshelf") {
		const s = 2 * Math.sqrt(A) * al;
		b0 = A * (A + 1 - (A - 1) * cs + s);
		b1 = 2 * A * ((A - 1) - (A + 1) * cs);
		b2 = A * (A + 1 - (A - 1) * cs - s);
		a0 = A + 1 + (A - 1) * cs + s;
		a1 = -2 * ((A - 1) + (A + 1) * cs);
		a2 = A + 1 + (A - 1) * cs - s;
	} else if (kind === "highshelf") {
		const s = 2 * Math.sqrt(A) * al;
		b0 = A * (A + 1 + (A - 1) * cs + s);
		b1 = -2 * A * ((A - 1) + (A + 1) * cs);
		b2 = A * (A + 1 + (A - 1) * cs - s);
		a0 = A + 1 - (A - 1) * cs + s;
		a1 = 2 * ((A - 1) - (A + 1) * cs);
		a2 = A + 1 - (A - 1) * cs - s;
	} else {
		b0 = (1 + cs) / 2;
		b1 = -(1 + cs);
		b2 = (1 + cs) / 2;
		a0 = 1 + al;
		a1 = -2 * cs;
		a2 = 1 - al;
	}
	return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0, z1: 0, z2: 0 };
}

function runBiquads(data: Float32Array, stages: Biquad[]) {
	for (const s of stages) {
		for (let i = 0; i < data.length; i++) {
			const y = s.b0 * data[i] + s.z1;
			s.z1 = s.b1 * data[i] - s.a1 * y + s.z2;
			s.z2 = s.b2 * data[i] - s.a2 * y;
			data[i] = y;
		}
	}
}

/** 让出主线程一帧：整段处理是几秒级的循环，不喘气界面会假死。 */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function processAudioPost(
	input: Float32Array,
	sampleRate: number,
	params: AudioPostParams,
	onProgress?: (p: AudioPostProgress) => void,
): Promise<Float32Array> {
	const p = { ...DEFAULT_AUDIO_POST, ...params };
	const fft = makeFft(FFT_SIZE);
	const win = new Float64Array(FFT_SIZE);
	for (let i = 0; i < FFT_SIZE; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE);

	const n = input.length;
	const frames = Math.max(1, Math.ceil((n + FFT_SIZE) / HOP));
	const re = new Float64Array(FFT_SIZE);
	const im = new Float64Array(FFT_SIZE);

	const hopSec = HOP / sampleRate;
	const downK = 1 - Math.exp(-hopSec / 0.05);
	const upK = 1 - Math.exp(-hopSec / 1.5);
	const fastK = 1 - Math.exp(-hopSec / 0.15);
	const floor = 10 ** (p.floorDb / 20);
	const alpha = Math.max(1, p.alpha);
	const followScale = Math.max(0.1, p.follow);

	const smooth = new Float64Array(BINS);
	const noise = new Float64Array(BINS);
	const cleanPrev = new Float64Array(BINS);
	const gainPrev = new Float64Array(BINS).fill(1);
	const smoothed = new Float64Array(BINS);
	const out = new Float32Array(n);

	const primeFrames = Math.max(1, Math.round(0.3 / hopSec));
	let primed = 0;

	for (let f = 0; f < frames; f++) {
		const off = f * HOP - FFT_SIZE;
		for (let i = 0; i < FFT_SIZE; i++) {
			const j = off + i;
			re[i] = (j >= 0 && j < n ? input[j] : 0) * win[i];
			im[i] = 0;
		}
		fft(re, im, false);

		if (primed < primeFrames) {
			// 开头 0.3 秒只在学噪声：原样放行，噪声谱从均值起步。
			for (let k = 0; k < BINS; k++) {
				const pw = re[k] * re[k] + im[k] * im[k];
				noise[k] += pw / primeFrames;
				smooth[k] += (pw - smooth[k]) * 0.3;
			}
			smoothed.fill(1);
			primed++;
			if (primed === primeFrames) {
				for (let k = 0; k < BINS; k++) {
					cleanPrev[k] = Math.max(noise[k], 1e-14);
					gainPrev[k] = 1;
				}
			}
		} else {
			for (let k = 0; k < BINS; k++) {
				const pw = re[k] * re[k] + im[k] * im[k];
				smooth[k] += (pw - smooth[k]) * 0.3;
				const speech = pw > noise[k] * 4;
				let coef: number;
				if (smooth[k] < noise[k]) coef = downK;
				else if (speech) coef = 0;
				else coef = smooth[k] > noise[k] * 2.5 ? fastK : upK;
				noise[k] += (smooth[k] - noise[k]) * coef * followScale;

				const nz = Math.max(noise[k] * alpha, 1e-14);
				const gamma = pw / nz;
				let xi = 0.94 * ((gainPrev[k] * gainPrev[k] * cleanPrev[k]) / nz) + 0.06 * Math.max(gamma - 1, 0);
				if (xi < 1e-6) xi = 1e-6;
				const g = Math.max(xi / (1 + xi), floor);
				gainPrev[k] = g;
				cleanPrev[k] = g * g * pw;
			}
			for (let k = 0; k < BINS; k++) {
				const prev = gainPrev[k > 0 ? k - 1 : 0];
				const next = gainPrev[k + 1 < BINS ? k + 1 : BINS - 1];
				smoothed[k] = Math.max(0.25 * prev + 0.5 * gainPrev[k] + 0.25 * next, floor);
			}
		}

		for (let k = 0; k < FFT_SIZE; k++) {
			const b = k <= FFT_SIZE / 2 ? k : FFT_SIZE - k;
			re[k] *= smoothed[b];
			im[k] *= smoothed[b];
		}
		fft(re, im, true);
		for (let i = 0; i < FFT_SIZE; i++) {
			const j = off + i;
			if (j >= 0 && j < n) out[j] += (re[i] * win[i]) / 1.5;
		}

		if ((f & 511) === 0) {
			onProgress?.({ value: 0.85 * (f / frames), stage: "denoise" });
			await tick();
		}
	}

	let y = out;
	onProgress?.({ value: 0.88, stage: "beautify" });

	const stages: Biquad[] = [];
	if (p.highpassHz > 20) stages.push(biquad("hp", p.highpassHz, 0.707, 0, sampleRate));
	if (p.warmthDb) stages.push(biquad("lowshelf", 170, 0.7, p.warmthDb, sampleRate));
	if (p.clarityDb) stages.push(biquad("peak", 2600, 1.0, p.clarityDb, sampleRate));
	if (p.airDb) stages.push(biquad("highshelf", 9000, 0.7, p.airDb, sampleRate));
	if (stages.length) {
		runBiquads(y, stages);
		await tick();
	}

	// 去齿音：5 kHz 以上单独算包络，齿音尖的时候只压这一段
	if (p.deEss > 0.001) {
		const hp = biquad("hp", 5200, 0.707, 0, sampleRate);
		const hi = new Float32Array(n);
		for (let i = 0; i < n; i++) {
			const v = y[i];
			hi[i] = hp.b0 * v + hp.z1;
			hp.z1 = hp.b1 * v - hp.a1 * hi[i] + hp.z2;
			hp.z2 = hp.b2 * v - hp.a2 * hi[i];
		}
		const aA = Math.exp(-1 / (0.001 * sampleRate));
		const aR = Math.exp(-1 / (0.06 * sampleRate));
		const thr = 10 ** (-30 / 20);
		let env = 0;
		for (let i = 0; i < n; i++) {
			const a = Math.abs(hi[i]);
			env = a > env ? aA * env + (1 - aA) * a : aR * env + (1 - aR) * a;
			const over = env / thr;
			const g = over > 1 ? (1 / over) ** p.deEss : 1;
			y[i] -= hi[i] * (1 - g);
		}
		await tick();
	}

	// 压缩：把弱的地方抬起来，声音更“实”
	if (p.comp > 0.001) {
		const thr = 10 ** (-24 / 20);
		const ratio = 1 + p.comp * 5;
		const aA = Math.exp(-1 / (0.008 * sampleRate));
		const aR = Math.exp(-1 / (0.15 * sampleRate));
		let env = 0;
		let gr = 1;
		for (let i = 0; i < n; i++) {
			const a = Math.abs(y[i]);
			env = a > env ? aA * env + (1 - aA) * a : aR * env + (1 - aR) * a;
			const target = env > thr ? (thr / env) ** (1 - 1 / ratio) : 1;
			gr += (target - gr) * (target < gr ? 0.3 : 0.02);
			y[i] *= gr;
		}
	}

	// 响度归一 + 软限幅
	let sum = 0;
	for (let i = 0; i < n; i++) sum += y[i] * y[i];
	const rms = Math.sqrt(sum / Math.max(1, n));
	const want = 10 ** (p.targetDb / 20);
	let gain = rms > 1e-7 ? want / rms : 1;
	const lim = 10 ** (-1 / 20);
	let peak = 0;
	for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(y[i] * gain));
	if (peak > lim) gain *= lim / peak;
	for (let i = 0; i < n; i++) {
		let v = y[i] * gain;
		if (v > lim) v = lim + (1 - lim) * Math.tanh((v - lim) / (1 - lim));
		else if (v < -lim) v = -lim - (1 - lim) * Math.tanh((-v - lim) / (1 - lim));
		y[i] = v;
	}

	onProgress?.({ value: 1, stage: "done" });
	return y;
}

/** 16 bit PCM / 单声道 WAV，交给主进程用 ffmpeg 合回视频。 */
export function encodeWav16(samples: Float32Array, sampleRate: number): ArrayBuffer {
	const n = samples.length;
	const buffer = new ArrayBuffer(44 + n * 2);
	const view = new DataView(buffer);
	const writeTag = (offset: number, tag: string) => {
		for (let i = 0; i < tag.length; i++) view.setUint8(offset + i, tag.charCodeAt(i));
	};
	writeTag(0, "RIFF");
	view.setUint32(4, 36 + n * 2, true);
	writeTag(8, "WAVEfmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	writeTag(36, "data");
	view.setUint32(40, n * 2, true);
	let offset = 44;
	for (let i = 0; i < n; i++) {
		const s = Math.max(-1, Math.min(1, samples[i]));
		view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
		offset += 2;
	}
	return buffer;
}
