import type { SlideMark, SlideMarksFile } from "./slideShow";

/**
 * 页段：第 `index` 页从 `startSec` 演到 `endSec`。
 *
 * 一条录屏到底，页与页之间只是时间线上的分界，所以页段由页标记相邻的距离算出来——
 * 没有「剪辑点」，也不动 document：切页不切素材，老师随时可以把页标记挪一下。
 */
export interface SlidePage {
	index: number;
	total: number;
	startSec: number;
	endSec: number;
	title?: string;
	notes?: string;
	/** 手动补的页（COM 没接上时按的），列表里标一下，免得以为是软件认错了。 */
	manual: boolean;
}

function sortMarks(marks: readonly SlideMark[]): SlideMark[] {
	return [...marks].sort((a, b) => a.atMs - b.atMs || a.index - b.index);
}

/**
 * Build the page list for a recording. Duplicate consecutive marks for the same page
 * (a re-poll after a WPS refresh) collapse into the first one: they'd otherwise produce
 * zero-length segments nobody can click.
 */
export function slidePages(
	file: SlideMarksFile | null | undefined,
	durationSec: number,
): SlidePage[] {
	if (!file?.marks?.length) return [];
	const end = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
	const marks = sortMarks(file.marks).filter((mark) => mark.atMs / 1000 <= Math.max(end, 0));
	const kept: SlideMark[] = [];
	for (const mark of marks) {
		// Same page twice in a row: keep the FIRST time it appeared on screen.
		if (kept.length > 0 && kept[kept.length - 1].index === mark.index) continue;
		if (kept.length > 0 && mark.atMs <= kept[kept.length - 1].atMs) continue;
		kept.push(mark);
	}
	return kept.map((mark, i) => {
		const startSec = Math.max(0, mark.atMs / 1000);
		const next = kept[i + 1];
		return {
			index: mark.index,
			total: mark.total,
			startSec,
			endSec: next ? Math.max(startSec, next.atMs / 1000) : Math.max(startSec, end),
			manual: mark.source === "manual",
			...(mark.title ? { title: mark.title } : {}),
			...(mark.notes ? { notes: mark.notes } : {}),
		};
	});
}

/** Which page is on screen at `sec`. `null` before the first mark (still the title/intro). */
export function slidePageAt(pages: readonly SlidePage[], sec: number): SlidePage | null {
	if (pages.length === 0) return null;
	let found: SlidePage | null = null;
	for (const page of pages) {
		if (page.startSec <= sec + 0.001) found = page;
		else break;
	}
	return found;
}

/** The next page number a manual mark should get: after every page already known. */
export function nextPageIndex(file: SlideMarksFile | null | undefined): number {
	const marks = file?.marks ?? [];
	return marks.reduce((max, mark) => Math.max(max, mark.index), 0) + 1;
}
