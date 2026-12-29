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

const STEP = 5; // 采样网格边长（CSS px）
const KEEP = 0.92; // 网格点保留比例：擦除要靠这些点铺满，太稀会漏出网格纹
const SWEEP_FROM = 0.015; // 扫掠起止占整段动画的比例
const SWEEP_TO = 0.66;
const MIN_ALPHA = 0.12; // 起始就极淡的点直接丢
const ASH_TINT = "rgb(196,204,216)"; // 刚离位、还带着一点原色的过渡灰
const ASH_GREY = "rgb(174,182,196)"; // 被风吹远后的灰（浅底上也看得见）
const LIFT_ACC = 64; // 上飘加速度 px/s²

export function playAshDissolve(
	canvas: HTMLCanvasElement,
	image: CanvasImageSource,
	cssWidth: number,
	cssHeight: number,
	opts: AshOptions = {},
): AshHandle {
	const pad = Math.max(0, Math.round(opts.pad ?? 0));
	const mode: AshMode = opts.mode ?? "burn";
	const duration = Math.max(200, opts.duration ?? (mode === "burn" ? 1000 : 820));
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
	const frame = (now: number) => {
		if (finished) return;
		const elapsed = now - startedAt;

		ctx.clearRect(0, 0, w, h);

		// 1) 先原样贴上这一帧的卡片 —— 粒子不是用来「画出」内容的，而是用来把内容一点点抠掉的
		ctx.save();
		if (radius > 0) {
			ctx.beginPath();
			ctx.roundRect(pad, pad, cssWidth, cssHeight, radius);
			ctx.clip();
		}
		ctx.drawImage(image, pad, pad, cssWidth, cssHeight);
		ctx.restore();

		// burn：已经扫过的点前后两段的分界；gather 反过来，抹去还没落位的那部分
		const cut = upperBound(hits, elapsed);
		const from = mode === "burn" ? 0 : cut;
		const to = mode === "burn" ? cut : grains.length;

		// 2) 扫过的位置抠掉：扫掠线推进到哪里，哪里的卡片就缺一块
		ctx.globalCompositeOperation = "destination-out";
		ctx.globalAlpha = 1;
		for (let i = from; i < to; i++) {
			const g = grains[i];
			ctx.fillRect(g.sx - g.erase / 2, g.sy - g.erase / 2, g.erase, g.erase);
		}

		// 3) 抠掉的地方化成灰屑：带一点原色 → 灰 → 更淡的灰，被风斜着卷向右上
		ctx.globalCompositeOperation = "source-over";
		// 收尾的 200ms 里整体一起淡下去，否则最后扫到的那批灰还在半空中，画面会「啪」地一下清空
		const tail = clamp01((duration - elapsed) / 200);
		for (let i = from; i < to; i++) {
			const g = grains[i];
			const fly = Math.abs(elapsed - g.hit) / 1000;
			if (fly >= g.fade) continue;
			const fade = 1 - Math.pow(fly / g.fade, 1.35);
			const wob = Math.sin(g.wobPhase + fly * g.wobFreq) * g.wobAmp * Math.min(1, fly / 0.18);
			const px = g.sx + g.drift * fly + wob;
			const py = g.sy - (g.lift * fly + 0.5 * LIFT_ACC * fly * fly) + wob * 0.38;
			if (px < -24 || px > w + 24 || py < -24 || py > h + 24) continue;

			ctx.globalAlpha = g.alpha * fade * tail;
			ctx.fillStyle = fly < 0.06 ? g.rgb0 : fly < 0.2 ? ASH_TINT : ASH_GREY;
			const size = g.size * (1 - 0.4 * Math.min(1, fly / 0.8));
			ctx.fillRect(px - size / 2, py - size / 2, size, size);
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
			const skewed = clamp01(phase + (Math.random() - 0.5) * 0.05);
			const order = mode === "burn" ? skewed : 1 - skewed;
			const hit = SWEEP_FROM * duration + order * hitSpan + Math.random() * duration * 0.035;

			grains.push({
				sx: pad + jx,
				sy: pad + jy,
				rgb0: `rgb(${data[idx]},${data[idx + 1]},${data[idx + 2]})`,
				alpha: Math.min(0.3, Math.max(MIN_ALPHA, a / 255)),
				size: 0.9 + Math.random() * 1.2,
				erase: STEP * 1.5,
				hit,
				lift: 92 + Math.random() * 210,
				drift: 88 + Math.random() * 300,
				wobPhase: Math.random() * Math.PI * 2,
				wobFreq: 5 + Math.random() * 9,
				wobAmp: 3 + Math.random() * 7,
				fade: 0.2 + Math.random() * 0.26,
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
