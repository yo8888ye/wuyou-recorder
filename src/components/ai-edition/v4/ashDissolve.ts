/* 弹窗「灰飞烟灭」。
   把弹窗当下一帧的像素按网格采样成细屑，一条略微倾斜的扫掠线从左侧推过：
   线还没扫到的位置保持原样，被扫过的地方碎屑先亮一下、随即褪成灰白细尘，
   被风带着斜向右上飘走、越飘越淡直到看不见。

   同一套公式反过来放就是「聚拢」：灰屑从右上方的风里被吹回来，一块块落位还原成窗口。
   burn / gather 用同一个解析时间轴，只有进度方向相反，所以两侧观感、节奏完全对称。 */

export type AshMode = "burn" | "gather";

export type AshOptions = {
	/** 整段动画时长（毫秒） */
	duration?: number;
	/** 四周留白（CSS px）。碎屑会飘出弹窗矩形，留白内才看得见远去的部分 */
	pad?: number;
	/** 扫掠线相对水平线的倾角（度） */
	sweepAngle?: number;
	/** 弹窗圆角（CSS px）：圆角外的遮罩像素不采样，否则四角会留下方形碎屑 */
	cornerRadius?: number;
	mode?: AshMode;
};

export type AshHandle = {
	/** 整段动画播完时 resolve */
	done: Promise<void>;
	/** 立刻停掉（组件卸载、用户又点了别处） */
	abort: (immediate?: boolean) => void;
};

type Grain = {
	sx: number;
	sy: number;
	rgb0: string;
	/** 原像素亮度，用来判断「原色」在白底上还看不看得见 */
	lum: number;
	/** 原像素饱和度 0~1：彩色区域（按钮、图表）要留住原色，像参考图那样碎成彩色屑 */
	sat: number;
	alpha: number;
	size: number;
	/** 在原位抠掉时用的边长（略大于网格步长，避免留下网格缝） */
	erase: number;
	/** 被扫到的时刻（相对动画起点的毫秒数） */
	hit: number;
	/** 上飘初速 px/s */
	lift: number;
	/** 顺风横移速度 px/s */
	drift: number;
	wobPhase: number;
	wobFreq: number;
	wobAmp: number;
	/** 飘散总时长（秒），各碎屑不同 → 参差淡出 */
	fade: number;
};

const STEP = 4; // 采样网格边长（CSS px）
const KEEP = 0.9; // 网格点保留比例：擦除要靠这些点铺满，太稀会漏出网格纹
const SWEEP_FROM = 0.02; // 扫掠起止占整段动画的比例（扫完还要留一大段时间让灰在风里飘）
const SWEEP_TO = 0.62;
const MIN_ALPHA = 0.26; // 起始就极淡的点直接丢
const ASH_TINT = "rgb(128,138,160)"; // 刚离位、还带着一点原色的过渡灰
const ASH_GREY = "rgb(88,96,114)"; // 被风吹远后的灰（浅底上也看得见）
const LIFT_ACC = 190; // 上飘加速度 px/s²：风把整团灰往上卷
const WIND_ACC = 95; // 顺风横向加速度 px/s²：灰越飘越被拉长、拉开

export function playAshDissolve(
	canvas: HTMLCanvasElement,
	image: CanvasImageSource,
	cssWidth: number,
	cssHeight: number,
	opts: AshOptions = {},
): AshHandle {
	const pad = Math.max(0, Math.round(opts.pad ?? 0));
	const mode: AshMode = opts.mode ?? "burn";
	const duration = Math.max(200, opts.duration ?? (mode === "burn" ? 1900 : 1250));
	const radius = Math.max(0, opts.cornerRadius ?? 0);
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	const w = cssWidth + pad * 2;
	const h = cssHeight + pad * 2;

	canvas.width = Math.max(1, Math.round(w * dpr));
	canvas.height = Math.max(1, Math.round(h * dpr));
	canvas.style.width = `${w}px`;
	canvas.style.height = `${h}px`;

	let finished = false;
	let raf = 0;
	// Promise executor 在下面同步执行，先占位再被真正的 release 覆盖
	let release: () => void = () => {
		/* 占位，见下方 new Promise */
	};
	const done = new Promise<void>((resolve) => {
		release = () => {
			if (finished) return;
			finished = true;
			resolve();
		};
	});

	const ctx = canvas.getContext("2d");
	if (!ctx) {
		release();
		return { done, abort: release };
	}
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

	const grains = sampleGrains(
		image,
		cssWidth,
		cssHeight,
		pad,
		opts.sweepAngle ?? 7,
		duration,
		mode,
		radius,
	);
	if (!grains.length) {
		release();
		return { done, abort: release };
	}
	// 按「被扫到的先后」排好，每帧只需求出「已经过了多少个」这一个分界点
	const hits = grains.map((g) => g.hit);

	const startedAt = performance.now();

	// 卡片单独放一层：被扫过的位置只擦一次就留在这层上，每帧只擦「这一帧新扫到的几百个点」，
	// 而不是每帧把上万个点重新擦一遍
	const layer = document.createElement("canvas");
	layer.width = canvas.width;
	layer.height = canvas.height;
	const lctx = layer.getContext("2d");
	if (lctx) {
		lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		lctx.save();
		if (radius > 0) {
			lctx.beginPath();
			lctx.roundRect(pad, pad, cssWidth, cssHeight, radius);
			lctx.clip();
		}
		lctx.drawImage(image, pad, pad, cssWidth, cssHeight);
		lctx.restore();
		lctx.globalCompositeOperation = "destination-out";
	}

	// 灰屑分桶：同色的粒子只设一次 fillStyle，省掉每颗一次字符串解析
	const N = grains.length;
	const bx = [new Float32Array(N), new Float32Array(N)];
	const by = [new Float32Array(N), new Float32Array(N)];
	const bs = [new Float32Array(N), new Float32Array(N)];
	const ba = [new Float32Array(N), new Float32Array(N)];
	const bn = [0, 0];
	// 原色屑按颜色分组（彩色区域颜色多，但每组通常只有几十颗）
	const origGroups = new Map<string, number[]>();
	let painted = 0;

	const frame = (now: number) => {
		if (finished) return;
		const elapsed = now - startedAt;
		ctx.clearRect(0, 0, w, h);

		const cut = upperBound(hits, elapsed);

		if (mode === "burn" && lctx) {
			for (let i = painted; i < cut; i++) {
				const g = grains[i];
				lctx.fillRect(g.sx - g.erase / 2, g.sy - g.erase / 2, g.erase, g.erase);
			}
			painted = cut;
			ctx.drawImage(layer, 0, 0, w, h);
		} else {
			ctx.save();
			if (radius > 0) {
				ctx.beginPath();
				ctx.roundRect(pad, pad, cssWidth, cssHeight, radius);
				ctx.clip();
			}
			ctx.drawImage(image, pad, pad, cssWidth, cssHeight);
			ctx.restore();
			ctx.globalCompositeOperation = "destination-out";
			ctx.globalAlpha = 1;
			for (let i = cut; i < grains.length; i++) {
				const g = grains[i];
				ctx.fillRect(g.sx - g.erase / 2, g.sy - g.erase / 2, g.erase, g.erase);
			}
			// 擦完必须切回来，否则下面画灰屑会变成「继续擦画布」
			ctx.globalCompositeOperation = "source-over";
		}

		// 化为灰屑：带一点原色 → 灰 → 更淡的灰，被风斜着卷向右上
		const from = mode === "burn" ? 0 : cut;
		const to = mode === "burn" ? cut : grains.length;
		// 收尾 380ms 整体淡下去，否则最后扫到的灰还在半空，画面会「啪」地清空
		const tail = clamp01((duration - elapsed) / 380);
		bn[0] = 0;
		bn[1] = 0;
		origGroups.clear();

		for (let i = from; i < to; i++) {
			const g = grains[i];
			const fly = Math.abs(elapsed - g.hit) / 1000;
			if (fly >= g.fade) continue;
			const fade = 1 - Math.pow(fly / g.fade, 1.32);
			// 相位按位置推（相邻粒子同相），整片像被搅动的尘云，而不是各抖各的撒沙
			const grow = Math.min(1, fly / 0.45);
			const curl = Math.sin(g.wobPhase + fly * 1.9) * g.wobAmp * grow;
			const swarm = Math.sin(g.wobPhase * 1.27 + fly * 1.35) * g.wobAmp * 0.6 * grow;
			const px = g.sx + g.drift * fly + 0.5 * WIND_ACC * fly * fly + curl;
			const py = g.sy - (g.lift * fly + 0.5 * LIFT_ACC * fly * fly) + swarm;
			if (px < -32 || px > w + 32 || py < -32 || py > h + 32) continue;
			const a = g.alpha * fade * tail;
			if (a < 0.04) continue;
			const size = g.size * (1 - 0.35 * Math.min(1, fly / 1.4));

			if (g.sat > 0.14 && fly < 0.72) {
				// 彩色像素长时间保留原色 —— 参考图里那种「彩色碎屑」的来源
				let group = origGroups.get(g.rgb0);
				if (!group) {
					group = [];
					origGroups.set(g.rgb0, group);
				}
				group.push(px, py, size, a);
			} else {
				const b = fly < 0.55 ? 0 : 1;
				const k = bn[b]++;
				bx[b][k] = px;
				by[b][k] = py;
				bs[b][k] = size;
				ba[b][k] = a;
			}
		}

		const tints = [ASH_TINT, ASH_GREY];
		for (let b = 0; b < 2; b++) {
			ctx.fillStyle = tints[b];
			for (let k = 0; k < bn[b]; k++) {
				ctx.globalAlpha = ba[b][k];
				const s = bs[b][k];
				ctx.fillRect(bx[b][k] - s / 2, by[b][k] - s / 2, s, s);
			}
		}
		for (const [color, group] of origGroups) {
			ctx.fillStyle = color;
			for (let k = 0; k < group.length; k += 4) {
				ctx.globalAlpha = group[k + 3];
				const s = group[k + 2];
				ctx.fillRect(group[k] - s / 2, group[k + 1] - s / 2, s, s);
			}
		}

		ctx.globalAlpha = 1;
		if (elapsed >= duration) {
			ctx.clearRect(0, 0, w, h);
			release();
			return;
		}
		raf = requestAnimationFrame(frame);
	};
	raf = requestAnimationFrame(frame);

	return {
		done,
		abort: (immediate?: boolean) => {
			if (finished) return;
			cancelAnimationFrame(raf);
			ctx.clearRect(0, 0, w, h);
			finished = true;
			if (immediate !== false) release();
		},
	};
}

/** 单调数组里第一个 > v 的下标（粒子按 hit 升序） */
function upperBound(list: number[], v: number): number {
	let lo = 0;
	let hi = list.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (list[mid] <= v) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function sampleGrains(
	image: CanvasImageSource,
	cssWidth: number,
	cssHeight: number,
	pad: number,
	sweepAngleDeg: number,
	duration: number,
	mode: AshMode,
	cornerRadius: number,
): Grain[] {
	const sw = Math.max(1, Math.round(cssWidth));
	const sh = Math.max(1, Math.round(cssHeight));
	const off = document.createElement("canvas");
	off.width = sw;
	off.height = sh;
	const octx = off.getContext("2d", { willReadFrequently: true });
	if (!octx) return [];
	octx.drawImage(image, 0, 0, sw, sh);
	let data: Uint8ClampedArray;
	try {
		data = octx.getImageData(0, 0, sw, sh).data;
	} catch {
		return [];
	}

	const rad = (sweepAngleDeg * Math.PI) / 180;
	const dx = Math.cos(rad);
	const dy = Math.sin(rad);
	const span = sw * dx + sh * dy || 1;
	const hitSpan = (SWEEP_TO - SWEEP_FROM) * duration;
	// gather 时从右往左收回：把扫掠进度反过来
	const grains: Grain[] = [];

	for (let y = 0; y < sh; y += STEP) {
		for (let x = 0; x < sw; x += STEP) {
			const idx = (y * sw + x) * 4;
			const a = data[idx + 3];
			if (a < 12) continue;
			if (cornerRadius > 0 && outsideRounded(x, y, sw, sh, cornerRadius)) continue;
			if (Math.random() > KEEP) continue;
			const jx = x + (Math.random() - 0.5) * STEP * 0.85;
			const jy = y + (Math.random() - 0.5) * STEP * 0.85;
			const phase = clamp01((jx * dx + jy * dy) / span);
			const skewed = clamp01(phase + (Math.random() - 0.5) * 0.085);
			const order = mode === "burn" ? skewed : 1 - skewed;
			// 每颗粒子受力不同：同一阵风里有的先被卷走、有的黏一会，飘散才有层次
			const wind = 0.62 + Math.random() * 1.05;
			const hit = SWEEP_FROM * duration + order * hitSpan + Math.random() * duration * 0.06;

			grains.push({
				sx: pad + jx,
				sy: pad + jy,
				rgb0: `rgb(${data[idx]},${data[idx + 1]},${data[idx + 2]})`,
				lum: 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2],
				sat:
					(Math.max(data[idx], data[idx + 1], data[idx + 2]) -
						Math.min(data[idx], data[idx + 1], data[idx + 2])) /
					255,
				alpha: Math.min(0.86, Math.max(MIN_ALPHA, (a / 255) * 2.3)),
				// 大小双峰：大量微尘里混几颗大颗粒，才有参考图那种「能看出形状的碎屑」而不是均匀噪点
				size: 0.9 + Math.pow(Math.random(), 3) * 2.2,
				erase: STEP * 1.5,
				hit,
				// 每颗粒子受力不同：同一阵风里有的先被卷走，有的黏着不动一会，飘散才有层次
				// 风向固定斜向右上（横 ≈ 纵 1.55 倍），随机只在受力大小上，
				// 这样整团灰是被同一阵风斜着拉长，而不是四面发散成雾
				lift: (105 + Math.random() * 150) * wind,
				drift: (165 + Math.random() * 230) * wind,
				wobPhase: Math.random() * Math.PI * 2,
				wobFreq: 2.4 + Math.random() * 4.6,
				wobAmp: 3 + Math.random() * 10,
				fade: 0.6 + Math.random() * 1.0,
			});
		}
	}
	// 擦除是按「扫到先后」一段一段推进的，顺序必须和 hit 一致
	grains.sort((a, b) => a.hit - b.hit);
	return grains;
}

function clamp01(v: number): number {
	return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** 采样点是否落在圆角之外（四角那几个像素其实是遮罩，不该当成弹窗内容） */
function outsideRounded(x: number, y: number, w: number, h: number, radius: number): boolean {
	const r = Math.min(radius, w / 2, h / 2);
	const cx = x < r ? r : x > w - r ? w - r : x;
	const cy = y < r ? r : y > h - r ? h - r : y;
	if (cx === x || cy === y) return false;
	return Math.hypot(x - cx, y - cy) > r;
}
