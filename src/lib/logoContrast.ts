// 站点 LOGO 的亮度探针。
//
// 顶栏是设计稿里的「深蓝骨架」#17254C，而内置标是深蓝光阑（平均亮度 0.16），
// 压上去几乎看不见。这里把图缩到 24×24 采样，按不透明像素的平均亮度判断：
// 暗标 → 顶栏给它反白（brightness(0) invert(1) 得到纯白剪影，保留 alpha 边缘）。
// 只判「暗不暗」，不去改图本身：后台换掉 LOGO 后下一次启动自动重新判断。

const cache = new Map<string, boolean>();
const PROBE_SIZE = 24;
/** 亮度低于它的标压在深蓝上会糊成一块，需要反白。 */
const DARK_THRESHOLD = 0.62;

export function cachedLogoInvert(src: string): boolean | undefined {
	return cache.get(src);
}

export function measureLogoInvert(src: string): Promise<boolean> {
	const hit = cache.get(src);
	if (hit !== undefined) return Promise.resolve(hit);

	return new Promise<boolean>((resolve) => {
		const finish = (v: boolean) => {
			cache.set(src, v);
			resolve(v);
		};
		const img = new Image();
		// 后台 LOGO 是 https://117.72.113.2 上的图；带 anonymous 才能读像素。
		img.crossOrigin = "anonymous";
		img.onload = () => {
			try {
				const canvas = document.createElement("canvas");
				canvas.width = PROBE_SIZE;
				canvas.height = PROBE_SIZE;
				const ctx = canvas.getContext("2d");
				if (!ctx) return finish(false);
				ctx.drawImage(img, 0, 0, PROBE_SIZE, PROBE_SIZE);
				const data = ctx.getImageData(0, 0, PROBE_SIZE, PROBE_SIZE).data;
				let sum = 0;
				let n = 0;
				for (let i = 0; i < data.length; i += 4) {
					// 只要真正画出来的像素：透明边距不算亮度。
					if (data[i + 3] / 255 < 0.35) continue;
					sum +=
						(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
					n++;
				}
				// 全透明（读不出内容）按「看不见」处理：反白至少能留个形状。
				if (n === 0) return finish(true);
				finish(sum / n < DARK_THRESHOLD);
			} catch {
				// 跨域污染的画布读不了像素：顶上就是深蓝，按暗标处理。
				finish(true);
			}
		};
		img.onerror = () => finish(true);
		img.src = src;
	});
}
