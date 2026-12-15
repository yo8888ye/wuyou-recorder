import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SlideMark, SlideMarksFile } from "../../src/lib/slides/slideShow";

/**
 * `<video>.mp4` → `<video>.slides.json`。
 *
 * 页标记是「这条录制的元数据」，跟摄像头 sidecar 同一套摆法：躺在视频旁边，名字只换扩展名，
 * 编辑器拿到视频路径就能凭约定找到它，不需要再维护一份登记表。
 */
export function slideMarksPathFor(videoPath: string): string {
	const dir = path.dirname(videoPath);
	const base = path.basename(videoPath, path.extname(videoPath));
	return path.join(dir, `${base}.slides.json`);
}

function finitePositive(value: unknown): number | null {
	const num = Number(value);
	return Number.isFinite(num) && num > 0 ? num : null;
}

/**
 * 把磁盘上的 JSON 收成可信的页标记。
 *
 * 手改过的、写了一半的文件都会进来（崩溃、断电），所以一条坏的标记只丢它自己，
 * 不把整份分页丢掉——宁可少一页，也不要录制看起来「没有 PPT」。
 */
export function parseSlideMarksFile(raw: unknown): SlideMarksFile | null {
	if (!raw || typeof raw !== "object") return null;
	const data = raw as Record<string, unknown>;
	if (!Array.isArray(data.marks)) return null;
	const marks: SlideMark[] = [];
	for (const entry of data.marks) {
		if (!entry || typeof entry !== "object") continue;
		const mark = entry as Record<string, unknown>;
		const index = finitePositive(mark.index);
		const atMs = Number(mark.atMs);
		if (index === null || !Number.isFinite(atMs) || atMs < 0) continue;
		const total = finitePositive(mark.total) ?? index;
		marks.push({
			index: Math.floor(index),
			total: Math.floor(Math.max(total, index)),
			atMs: Math.round(atMs),
			source: mark.source === "manual" ? "manual" : "auto",
			...(typeof mark.title === "string" && mark.title.trim() ? { title: mark.title.trim() } : {}),
			...(typeof mark.notes === "string" && mark.notes.trim()
				? { notes: mark.notes.trim().slice(0, 2000) }
				: {}),
		});
	}
	marks.sort((a, b) => a.atMs - b.atMs);
	if (marks.length === 0) return null;
	return {
		version: 1,
		total: marks.reduce((max, mark) => Math.max(max, mark.total), 0),
		marks,
	};
}

/** Read the pages beside a take. `null` when the recording has no slideshow attached. */
export async function readSlideMarks(videoPath: string): Promise<SlideMarksFile | null> {
	try {
		const raw = JSON.parse(await readFile(slideMarksPathFor(videoPath), "utf8"));
		return parseSlideMarksFile(raw);
	} catch {
		return null;
	}
}

/**
 * Append one manual page mark and rewrite the sidecar.
 *
 * Manual marks exist for the machines where COM is locked down: the teacher presses the key
 * on the beat of their own click, so the entry is as good as the automatic one, just later.
 * No index given → the next page after whatever the file already knows.
 */
export async function addSlideMark(
	videoPath: string,
	input: { atMs: number; index?: number; total?: number; title?: string },
): Promise<SlideMarksFile> {
	const current = await readSlideMarks(videoPath);
	const marks = current?.marks.slice() ?? [];
	const total = Math.max(1, Math.floor(finitePositive(input.total) ?? current?.total ?? 1));
	const lastIndex = marks.reduce((max, mark) => Math.max(max, mark.index), 0);
	const index = Math.max(1, Math.floor(finitePositive(input.index) ?? lastIndex + 1));
	marks.push({
		index,
		total: Math.max(total, index),
		atMs: Math.max(0, Math.round(input.atMs)),
		source: "manual",
		...(input.title ? { title: input.title } : {}),
	});
	marks.sort((a, b) => a.atMs - b.atMs);
	const file: SlideMarksFile = {
		version: 1,
		total: marks.reduce((max, mark) => Math.max(max, mark.total), 0),
		marks,
	};
	await writeFile(slideMarksPathFor(videoPath), `${JSON.stringify(file, null, "\t")}\n`, "utf8");
	return file;
}
