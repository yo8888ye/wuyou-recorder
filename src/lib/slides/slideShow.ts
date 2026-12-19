// 讲课时 PPT 的分页状态。不是把 PPT 搬进编辑器，而是「问一下现在第几页」——
// 画面仍然是屏幕录制抓来的，这里只提供页码、总页数和每页备注，用来给时间线打页标记。
//
// 数据来自正在运行的 PowerPoint / WPS 演示（COM 自动化），所以零导入、零还原损失。
// 拿不到 COM 时（企业策略禁用自动化、精简版放映器）退化成手动打页，见 SlideMarkSource。

/** One poll of the running slideshow. `present:false` means "no slideshow on screen". */
export interface SlideShowState {
	present: boolean;
	/** Where the slideshow runs. Both speak the same COM surface. */
	app?: "powerpoint" | "wps";
	/** Full path of the .pptx/.ppt being shown, for pairing a re-record later. */
	file?: string;
	total?: number;
	/** 1-based, as COM counts it. */
	index?: number;
	/** Speaker notes of the current slide, as plain text. */
	notes?: string;
	/** Why there is no state: `unsupported` off Windows, `no-office`, `com-blocked`. */
	reason?: "unsupported" | "no-office" | "com-blocked";
}

/**
 * A page boundary in the recording's own clock: page `index` was on screen from
 * `atMs` until the next mark. Written to `<recording>.slides.json` next to the video.
 */
export interface SlideMark {
	index: number;
	total: number;
	title?: string;
	notes?: string;
	atMs: number;
	/** `auto` — read from COM; `manual` — the teacher pressed the page key. */
	source: "auto" | "manual";
}

/**
 * 一段「作废」：老师录到一半发现讲错了，按「重来这一页」，从本页起点 `fromMs`
 * 到按下那一刻 `atMs` 就整段不要了。录完在分页面板一键剪掉，留下的是最后一遍。
 *
 * 录制中改不了已经编进去的画面，所以这里只记时间；落地由剪辑来办。
 */
export interface RetakeMark {
	pageIndex: number;
	fromMs: number;
	atMs: number;
}

/** 录制中暂停过的一段。后期「收紧长停顿」按它把停在那儿的时间剪到一小段呼吸。 */
export interface PauseSpan {
	fromMs: number;
	atMs: number;
}

export interface SlideMarksFile {
	version: 1;
	file?: string;
	app?: "powerpoint" | "wps";
	total: number;
	marks: SlideMark[];
	/** 重来段：按顺序记，剪的时候一段一段来。 */
	retakes?: RetakeMark[];
	/** 暂停区间：只记「停住」的那几段，不含录制本身的时长。 */
	pauses?: PauseSpan[];
}

/** Live state pushed to the HUD while watching. */
export interface SlideShowEvent {
	type: "state" | "exit";
	state: SlideShowState;
}

/** Parse one line of the watcher's JSON-lines output. Returns null for junk. */
export function parseSlideStateLine(line: string): SlideShowState | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith("{")) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object") return null;
	const raw = parsed as Record<string, unknown>;
	if (raw.present !== true) {
		return { present: false, reason: (raw.reason as SlideShowState["reason"]) ?? "no-office" };
	}
	const total = Number(raw.total);
	const index = Number(raw.index);
	if (!Number.isFinite(total) || total <= 0) return { present: false, reason: "no-office" };
	return {
		present: true,
		app: raw.app === "wps" ? "wps" : "powerpoint",
		file: typeof raw.file === "string" && raw.file ? raw.file : undefined,
		total: Math.floor(total),
		index:
			Number.isFinite(index) && index >= 1 ? Math.min(Math.floor(index), Math.floor(total)) : 1,
		notes: typeof raw.notes === "string" && raw.notes.trim() ? raw.notes.trim() : undefined,
	};
}

/** Slide title from a path, for the page list when notes are empty. */
export function slideLabel(marks: SlideMark[], index: number, fallbackBase?: string): string {
	const mark = marks.find((candidate) => candidate.index === index);
	if (mark?.title) return mark.title;
	if (fallbackBase) return `${fallbackBase} · 第 ${index} 页`;
	return `第 ${index} 页`;
}

/** Base file name without extension, from a full path or a bare name. */
export function baseNameOf(filePath: string): string {
	const afterSlash = filePath.split(/[\\/]/).pop() ?? filePath;
	const dot = afterSlash.lastIndexOf(".");
	return dot > 0 ? afterSlash.slice(0, dot) : afterSlash;
}
