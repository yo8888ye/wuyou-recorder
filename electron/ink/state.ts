// 录制中画笔的状态：屏幕覆盖层要多大、笔是什么样的、鼠标要不要穿过去。
//
// # 为什么画笔能直接进录屏
//
// 画笔是一扇**不做内容保护**的全屏透明窗口。HUD 和笔记窗都设了内容保护（WGC 的
// SetWindowDisplayAffinity），所以它们不会被录进去；这一扇反过来，画在上面的线
// 就是屏幕的一部分，WGC 的显示器捕获自然会把它拍进去。代价是它不能事后编辑——
// 这是「讲题时随手圈一下」的正确取舍：圈完就在画面里，不需要再对齐时间线。
//
// 唯一的例外是**只录单个窗口**：WGC 的窗口捕获只拿那扇窗自己的表面，盖在它上面
// 的任何东西都不在里面。界面上要按这个说清楚。
//
// # 鼠标
//
// 不画的时候（off）必须穿透，否则老师点不动 PPT；画笔打开时不穿透，笔才能落下。
// 这跟 HUD 的「可点区域才接鼠标」是同一个原则，只是这里整屏都要接。

/** 当前这一下鼠标是笔、是橡皮，还是根本没有画笔层。 */
export type InkMode = "off" | "pen" | "eraser";

export type InkStyle = {
	/** #rrggbb，深色/浅色背景都能看清的暖橙是默认。 */
	color: string;
	/** 笔宽，单位是 DIP 像素。 */
	width: number;
	/** 一笔画完之后多久开始淡出；0 = 一直留到下次清空。 */
	fadeMs: number;
};

export const INK_MODES: readonly InkMode[] = ["off", "pen", "eraser"];

/** 默认暖橙（「正在用」的颜色）、4 px、画完 6 秒淡出。 */
export const DEFAULT_INK_STYLE: InkStyle = { color: "#ff5a1f", width: 4, fadeMs: 6_000 };

export const INK_WIDTH_RANGE = { min: 1, max: 24 } as const;
export const INK_FADE_MAX_MS = 15_000;

export function normalizeInkMode(value: unknown): InkMode {
	return value === "pen" || value === "eraser" ? value : "off";
}

function normalizeColor(value: unknown, fallback: string): string {
	return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : fallback;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
	const numeric = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(numeric)) return fallback;
	return Math.min(max, Math.max(min, numeric));
}

/** 把界面上传来的样式收进合法范围：越界的笔宽/淡出时间不报错，夹回边界。 */
export function normalizeInkStyle(value: unknown): InkStyle {
	const source = (value ?? {}) as Partial<Record<keyof InkStyle, unknown>>;
	return {
		color: normalizeColor(source.color, DEFAULT_INK_STYLE.color),
		width: clampNumber(source.width, INK_WIDTH_RANGE.min, INK_WIDTH_RANGE.max, DEFAULT_INK_STYLE.width),
		fadeMs: Math.round(
			clampNumber(source.fadeMs, 0, INK_FADE_MAX_MS, DEFAULT_INK_STYLE.fadeMs),
		),
	};
}

export type InkRect = { x: number; y: number; width: number; height: number };

/**
 * 所有显示器合起来的那一块。
 *
 * 单独取主显示器会把副屏上的板书画到屏幕外：老师的 PPT 常常投在副屏上，
 * 而这扇窗要能覆盖「他要圈的那个位置」。取并集是唯一正确的取法。
 */
export function inkOverlayBounds(displays: readonly InkRect[]): InkRect {
	const first = displays[0];
	if (!first) return { x: 0, y: 0, width: 0, height: 0 };
	let minX = first.x;
	let minY = first.y;
	let maxX = first.x + first.width;
	let maxY = first.y + first.height;
	for (const display of displays.slice(1)) {
		minX = Math.min(minX, display.x);
		minY = Math.min(minY, display.y);
		maxX = Math.max(maxX, display.x + display.width);
		maxY = Math.max(maxY, display.y + display.height);
	}
	return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** 只有真正的笔/橡皮才接鼠标；关掉时必须穿透，否则整块屏幕点不动。 */
export function inkIgnoresMouse(mode: InkMode): boolean {
	return mode === "off";
}
