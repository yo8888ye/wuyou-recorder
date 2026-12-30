/* 弹窗「从灰里聚拢成形」。
   —— 打开侧不再截卡片那一帧。

   以前打开是靠截一张卡片快照再倒放，截图要等一帧合成，窗口会先亮一下再散开，
   就是那个闪屏。现在改成：卡片从第一帧就是隐形的，画一块常驻的灰屑层，
   碎屑从右上方的风里被吹回来 —— 先是零星几粒，涌得越来越密，
   在弹窗的位置绕转、堆叠成一块尘云，最后凝住、化开，真卡片顺势淡入。
   好处是打开瞬间零截图、零闪屏；代价是灰屑不再复刻卡片像素，
   但"从风里长出一扇窗口"这件事反而更像真的。 */

export type AshAssembleOptions = {
	/** 整段动画时长（毫秒） */
	duration?: number;
	/** 四周留白（CSS px）：碎屑从画面外飘进来，留白内才看得见 */
	pad?: number;
	/** 弹窗圆角（CSS px），尘云的边界按它收一点角 */
	cornerRadius?: number;
	/** 从这一刻（毫秒）起卡片开始显形，尘云同步淡出 */
	revealLead?: number;
	/** 卡片开始显形的通知（只发一次），调用方据此把真卡片放出来 */
	onReveal?: () => void;
};

export type AshAssembleHandle = {
	done: Promise<void>;
	abort: (immediate?: boolean) => void;
};

type Fleck = {
	/** 落点（已含 pad） */
	tx: number;
	ty: number;
	/** 起点：右上方的风里 */
	sx: number;
	sy: number;
	/** 弧线控制点 */
	cx: number;
	cy: number;
	/** 落位时刻（毫秒，相对动画起点） */
	arrive: number;
	size: number;
	/** 0 暖灰 1 品牌蓝 2 近白 */
	tone: number;
	alpha: number;
	/** 落定后的呼吸抖动 */
	phase: number;
	freq: number;
	amp: number;
	/** 这颗碎屑受风的大小：收尾散开时快慢不一，才不会整块同步平移 */
	wind: number;
};

const TONES = ["rgb(124,133,152)", "rgb(82,118,206)", "rgb(238,243,251)"];

export function playAshAssemble(
	canvas: HTMLCanvasElement,
	cssWidth: number,
	cssHeight: number,
	opts: AshAssembleOptions = {},
): AshAssembleHandle {
	const pad = Math.max(0, Math.round(opts.pad ?? 0));
	const duration = Math.max(400, opts.duration ?? 1350);
	const revealLead = Math.max(80, opts.revealLead ?? 260);
	const radius = Math.max(0, opts.cornerRadius ?? 0);
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	const w = cssWidth + pad * 2;
	const h = cssHeight + pad * 2;

	canvas.width = Math.max(1, Math.round(w * dpr));
	canvas.height = Math.max(1, Math.round(h * dpr));
	canvas.style.width = `${w}px`;
	canvas.style.height = `${h}px`;

	let finished = false;
	let revealed = false;
	let raf = 0;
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
		opts.onReveal?.();
		release();
		return { done, abort: release };
	}
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

	const cx0 = pad + cssWidth / 2;
	const cy0 = pad + cssHeight / 2;
	const diag = Math.hypot(cssWidth, cssHeight);
	// 密度跟着弹窗大小走：小卡片也不至于稀稀拉拉，大弹窗又不至于糊成一片
	const count = Math.round(Math.max(2200, Math.min(5200, (cssWidth * cssHeight) / 62)));

	// 团块权重：窗口划成疏密不一的格子，灰才会一簇一簇地积起来。
	// 均匀铺满就是一块方块，参考那种尘云是「有的地方厚、有的地方透」。
	const GRID_X = 9;
	const GRID_Y = 11;
	const lump = new Float32Array(GRID_X * GRID_Y);
	for (let i = 0; i < lump.length; i++) lump[i] = 0.35 + Math.random() * 1.15;
	// 两趟邻域平均：边界不生硬，变成缓慢起伏的浓淡
	for (let pass = 0; pass < 2; pass++) {
		const prev = lump.slice();
		for (let yy = 0; yy < GRID_Y; yy++) {
			for (let xx = 0; xx < GRID_X; xx++) {
				let acc = 0;
				let n = 0;
				for (let dy = -1; dy <= 1; dy++) {
					for (let dx = -1; dx <= 1; dx++) {
						const nx2 = xx + dx;
						const ny2 = yy + dy;
						if (nx2 < 0 || ny2 < 0 || nx2 >= GRID_X || ny2 >= GRID_Y) continue;
						acc += prev[ny2 * GRID_X + nx2];
						n++;
					}
				}
				lump[yy * GRID_X + xx] = acc / n;
			}
		}
	}
	const lumpAt = (fx: number, fy: number) => {
		const xx = Math.min(GRID_X - 1, Math.floor(fx * GRID_X));
		const yy = Math.min(GRID_Y - 1, Math.floor(fy * GRID_Y));
		return lump[yy * GRID_X + xx];
	};

	const flecks: Fleck[] = [];
	for (let i = 0; i < count; i++) {
		// 落点：先沿着窗口的四边积起来（像灰先落在窗框上），再往里面填 ——
		// 这样轮廓先浮现，最后才是一整块，看起来才像「一扇窗从灰里长出来」，而不是均匀噪点
		// 落点不是「铺满矩形」——铺满就是方块。风从右上来，灰被吹成一道斜向的帘：
		// 右上厚、左下薄到只剩往窗外拖的尾巴，形状才活。
		const cosA = Math.SQRT1_2;
		const sinA = -Math.SQRT1_2;
		let tx = 0;
		let ty = 0;
		for (let attempt = 0; attempt < 4; attempt++) {
			// 三成挂在「上风那两条边」上（右边/上边），像灰先搭在窗框上；
			// 下风的下边/左边基本不挂，免得四条边一齐出现，看着就是方框
			if (Math.random() < 0.22) {
				const over = (Math.random() - 0.42) * 30;
				const u2 = Math.random();
				if (Math.random() < 0.62) {
					tx = pad + cssWidth + over;
					ty = pad + u2 * cssHeight;
				} else {
					tx = pad + u2 * cssWidth;
					ty = pad - over;
				}
			} else {
				// 落点跑到窗外去：灰是一团盖在窗口上的云，边缘伸到窗外才看不见「方形边」
				tx = pad + (Math.random() * 1.5 - 0.25) * cssWidth;
				ty = pad + (Math.random() * 1.5 - 0.25) * cssHeight;
			}
			const fx = (tx - pad) / cssWidth;
			const fy = (ty - pad) / cssHeight;
			// 转到「帘」的坐标：v 是沿风向（负=上风右上），u 是帘的宽度方向
			const du = fx - 0.5;
			const dv = fy - 0.5;
			const uu = du * cosA + dv * sinA;
			const vv = -du * sinA + dv * cosA;
			const along = clamp01(0.58 - vv * 1.95);
			const across = Math.exp(-(uu * uu) / (2 * 0.235 * 0.235));
			let w = (0.1 + 1.0 * along) * across * lumpAt(fx, fy) * 1.5;
			// 窗外那一圈按离边距离羽化：越远越稀，边界才会参差、看不出直线
			const outX = fx < 0 ? -fx : fx > 1 ? fx - 1 : 0;
			const outY = fy < 0 ? -fy : fy > 1 ? fy - 1 : 0;
			const out = Math.hypot(outX, outY);
			w *= Math.exp(-out / 0.11);
			if (Math.random() > w) continue;
			// 下风侧残留的被吹到窗外去：尾巴拖在左下，不贴着卡片边线
			if (vv > 0.14 && Math.random() < 0.6) {
				const out = 26 + Math.random() * 74;
				tx -= out * 0.72;
				ty += out * 0.72;
			}
			break;
		}

		// 起点：就贴着窗口外围的风里，不从屏幕另一头起飞 —— 这样才看得出「灰是往窗口里聚的」，
		// 而不是满屏随机噪点。方向和距离都散一点，才有先后、有快慢
		const ang = (-158 + Math.random() * 136) * (Math.PI / 180);
		const dist = 28 + Math.random() * 168;
		const sx = cx0 + Math.cos(ang) * (cssWidth * 0.5 + dist);
		const sy = cy0 + Math.sin(ang) * (cssHeight * 0.5 + dist);

		// 弧线：控制点在连线中点偏一侧，粒子是绕着被吹回来的，不是直线撞上去
		const mx = (sx + tx) / 2;
		const my = (sy + ty) / 2;
		const bend = (Math.random() - 0.5) * diag * 0.42;
		const nx = -(ty - sy);
		const ny = tx - sx;
		const nlen = Math.hypot(nx, ny) || 1;

		// 越靠中间越晚到：灰是顺着四边先积起来、再往里面填满的
		const edgeGap = Math.min(tx - pad, ty - pad, pad + cssWidth - tx, pad + cssHeight - ty);
		const depth = 1 - clamp01(edgeGap / (Math.min(cssWidth, cssHeight) * 0.5));

		flecks.push({
			tx,
			ty,
			sx,
			sy,
			cx: mx + (nx / nlen) * bend,
			cy: my + (ny / nlen) * bend,
			// 到达时刻错开：先零星，再成片，末段才密到凝住 —— 这就是「慢慢积累」的节奏。
			// 前 20% 时间几乎是空的，让人先看见「有东西被风吹过来」，而不是一上来就铺满
			arrive: duration * (0.17 + Math.pow(Math.random(), 0.9) * 0.7) * (1 + depth * 0.3),
			// 大小双峰：大量微尘里混几颗能看清形状的碎屑，才不会糊成均匀噪点
			size: 1.3 + Math.pow(Math.random(), 2.6) * 4.8,
			// 近白偏多：尘埃落定那一刻偏白，跟随后淡入的白卡片接得上
			tone: Math.random() < 0.12 ? 1 : Math.random() < 0.5 ? 2 : 0,
			alpha: 0.4 + Math.random() * 0.5,
			phase: Math.random() * Math.PI * 2,
			freq: 2 + Math.random() * 4,
			amp: 1.6 + Math.random() * 4.2,
			wind: 0.55 + Math.random() * 0.95,
		});
	}

	// 三色分桶：同色的粒子只设一次 fillStyle
	const N = flecks.length;
	const bx: Float32Array[] = [];
	const by: Float32Array[] = [];
	const bs: Float32Array[] = [];
	const ba: Float32Array[] = [];
	// 容量 2N：每颗飞行中的碎屑还会补一个拖影
	const CAP = N * 2;
	for (let t = 0; t < TONES.length; t++) {
		bx.push(new Float32Array(CAP));
		by.push(new Float32Array(CAP));
		bs.push(new Float32Array(CAP));
		ba.push(new Float32Array(CAP));
	}
	const bn = [0, 0, 0];

	const startedAt = performance.now();

	const frame = (now: number) => {
		if (finished) return;
		const elapsed = now - startedAt;
		ctx.clearRect(0, 0, w, h);

		if (!revealed && elapsed >= duration - revealLead) {
			revealed = true;
			opts.onReveal?.();
		}

		// 收尾：尘云整体化开，让位给正在淡入的真卡片
		const dissolve = clamp01((duration - elapsed) / revealLead);
		bn[0] = 0;
		bn[1] = 0;
		bn[2] = 0;

		// 末段不是「啪」地清空，而是整片被风吹开、让出窗口 —— 收尾才飘逸
		const blow = 1 - dissolve;
		const blowX = blow * 46;
		const blowY = -blow * 62;

		for (let i = 0; i < N; i++) {
			const f = flecks[i];
			const t = elapsed / f.arrive;
			let px: number;
			let py: number;
			let alpha: number;
			let size: number;
			let flying = false;
			if (t < 1) {
				// 还在风里：沿弧线接近落点，路上被风翻着送进来，越近摆得越小、也越亮
				const e = 1 - Math.pow(1 - clamp01(t), 2.35);
				const u = 1 - e;
				const swirl =
					Math.sin(clamp01(t) * Math.PI * f.freq * 0.5 + f.phase) * f.amp * 2.2 * (1 - e);
				px = u * u * f.sx + 2 * u * e * f.cx + e * e * f.tx + swirl * 0.6;
				py = u * u * f.sy + 2 * u * e * f.cy + e * e * f.ty + swirl;
				alpha = f.alpha * (0.3 + 0.7 * e);
				// 刚起飞的碎屑先小后大，不会凭空冒出来
				size = f.size * Math.min(1, e * 3.4 + 0.25);
				flying = true;
			} else {
				// 落定不是定死：灰还浮在风里，慢慢游走、忽明忽暗 —— 定死的点阵一眼就看得出是「方块」
				const settled = elapsed - f.arrive;
				const settle = 1 / (1 + settled / 700);
				const ph = f.phase + (settled / 1000) * f.freq * 0.8;
				const drift = f.amp * (0.5 + 0.5 * settle);
				// 两个不同周期的正弦叠加：走的是慢悠悠的弧线，不是原地抖
				px = f.tx + Math.sin(ph) * drift * 1.5 + Math.sin(ph * 0.37 + f.phase) * drift * 0.9;
				py = f.ty + Math.cos(ph * 0.83 + f.phase * 0.6) * drift;
				alpha = (f.alpha + 0.2) * (0.86 + 0.14 * Math.sin(ph * 1.7));
				size = f.size;
			}
			px += blowX * f.wind;
			py += blowY * f.wind;
			alpha *= dissolve;
			if (alpha < 0.04) continue;
			const k = bn[f.tone]++;
			bx[f.tone][k] = px;
			by[f.tone][k] = py;
			bs[f.tone][k] = size * (0.72 + 0.28 * dissolve);
			ba[f.tone][k] = alpha;
			// 飞行中的碎屑带一颗淡拖影：看得出是被风带着走，而不是原地跳格
			if (flying && bn[f.tone] < CAP - 1) {
				const k2 = bn[f.tone]++;
				bx[f.tone][k2] = px - 1.1 * f.wind;
				by[f.tone][k2] = py + 1.9 * f.wind;
				bs[f.tone][k2] = size * 0.62;
				ba[f.tone][k2] = alpha * 0.42;
			}
		}

		for (let t = 0; t < TONES.length; t++) {
			ctx.fillStyle = TONES[t];
			for (let k = 0; k < bn[t]; k++) {
				ctx.globalAlpha = ba[t][k];
				const s = bs[t][k];
				ctx.fillRect(bx[t][k] - s / 2, by[t][k] - s / 2, s, s);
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
	void radius; // 圆角只影响尘云边界，这里靠外圈采样做了羽化，不再单独裁
	// 启动就画一帧：打开的那一刻画面里已经有几粒浮尘在飘，不会先空一帧
	frame(startedAt);
	raf = requestAnimationFrame(frame);

	return {
		done,
		abort: (immediate?: boolean) => {
			if (finished) return;
			cancelAnimationFrame(raf);
			ctx.clearRect(0, 0, w, h);
			finished = true;
			if (!revealed) {
				revealed = true;
				opts.onReveal?.();
			}
			if (immediate !== false) release();
		},
	};
}

function clamp01(v: number): number {
	return v < 0 ? 0 : v > 1 ? 1 : v;
}
