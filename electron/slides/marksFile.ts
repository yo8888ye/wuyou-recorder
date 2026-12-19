import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PauseSpan, RetakeMark, SlideMark, SlideMarksFile } from "../../src/lib/slides/slideShow";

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

	// 重来段与暂停区间：坏一条只丢它自己，跟页标记同一套容忍度。
	const retakes: RetakeMark[] = [];
	if (Array.isArray(data.retakes)) {
		for (const entry of data.retakes) {
			if (!entry || typeof entry !== "object") continue;
			const raw = entry as Record<string, unknown>;
			const fromMs = Number(raw.fromMs);
			const atMs = Number(raw.atMs);
			if (!Number.isFinite(fromMs) || !Number.isFinite(atMs)) continue;
			if (atMs <= fromMs) continue;
			retakes.push({
				pageIndex: Math.max(1, Math.floor(finitePositive(raw.pageIndex) ?? 1)),
				fromMs: Math.round(Math.max(0, fromMs)),
				atMs: Math.round(Math.max(0, atMs)),
			});
		}
	}
	retakes.sort((a, b) => a.fromMs - b.fromMs);
	const pauses: PauseSpan[] = [];
	if (Array.isArray(data.pauses)) {
		for (const entry of data.pauses) {
			if (!entry || typeof entry !== "object") continue;
			const raw = entry as Record<string, unknown>;
			const fromMs = Number(raw.fromMs);
			const atMs = Number(raw.atMs);
			if (!Number.isFinite(fromMs) || !Number.isFinite(atMs)) continue;
			if (atMs <= fromMs) continue;
			pauses.push({ fromMs: Math.round(Math.max(0, fromMs)), atMs: Math.round(Math.max(0, atMs)) });
		}
	}
	pauses.sort((a, b) => a.fromMs - b.fromMs);

	// 只有重来段、没有页标记（放映没连上 COM 就重来了一次）也是有效文件。
	if (marks.length === 0 && retakes.length === 0) return null;
	return {
		version: 1,
		total: marks.reduce((max, mark) => Math.max(max, mark.total), 0),
		// 记着「是哪份 pptx、哪个放映器」：重录一页要拿它配对，删页也要把它留给下一次。
		...(typeof data.file === "string" && data.file ? { file: data.file } : {}),
		...(data.app === "wps" || data.app === "powerpoint" ? { app: data.app } : {}),
		marks,
		...(retakes.length > 0 ? { retakes } : {}),
		...(pauses.length > 0 ? { pauses } : {}),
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
		// 补一页不该把已经记下的重来段/暂停段冲掉。
		...(current?.retakes?.length ? { retakes: current.retakes } : {}),
		...(current?.pauses?.length ? { pauses: current.pauses } : {}),
	};
	await writeFile(slideMarksPathFor(videoPath), `${JSON.stringify(file, null, "\t")}\n`, "utf8");
	return file;
}

/**
 * 删掉一条页标记（老师在页目录里点「删掉这一页」）。
 *
 * 页段是由相邻标记算出来的，所以删掉一条就等于「这一页不存在了，前一页一直演到下一处」——
 * 不动素材、不切剪辑，和补一页是同一种反操作。删空之后仍然留一个空文件：
 * 文件在、只是没有页，比整个删掉更能说明「这里本来是这本书的分页」。
 */
export async function removeSlideMark(
	videoPath: string,
	input: { atMs: number },
): Promise<SlideMarksFile | null> {
	const current = await readSlideMarks(videoPath);
	if (!current) return null;
	const atMs = Math.max(0, Math.round(Number(input?.atMs) || 0));
	const marks = current.marks.filter((mark) => mark.atMs !== atMs);
	if (marks.length === current.marks.length) return current;
	const file: SlideMarksFile = {
		version: 1,
		total: marks.reduce((max, mark) => Math.max(max, mark.total), 0),
		// 书本身没变，只是少了几页：把「是哪份 pptx」留着，重录那一页还得靠它配对。
		...(current.file ? { file: current.file } : {}),
		...(current.app ? { app: current.app } : {}),
		marks,
		...(current.retakes?.length ? { retakes: current.retakes } : {}),
		...(current.pauses?.length ? { pauses: current.pauses } : {}),
	};
	await writeFile(slideMarksPathFor(videoPath), `${JSON.stringify(file, null, "\t")}\n`, "utf8");
	return marks.length > 0 ? file : null;
}

/**
 * 记一段「重来」：从本页起点到按下的这一刻，这段讲废了。
 *
 * 连按两次就把两段接成一段——老师在原地又想了一遍，两段之间并没有留下要留的话，
 * 拆成两条只会让后面「剪掉重录段」的列表看着碎。
 */
export async function addRetake(
	videoPath: string,
	input: { pageIndex?: number; fromMs: number; atMs: number },
): Promise<SlideMarksFile> {
	const current = await readSlideMarks(videoPath);
	const retakes = current?.retakes?.slice() ?? [];
	const fromMs = Math.max(0, Math.round(Number(input?.fromMs) || 0));
	const atMs = Math.max(fromMs, Math.round(Number(input?.atMs) || 0));
	const pageIndex = Math.max(1, Math.floor(finitePositive(input?.pageIndex) ?? 1));
	const previous = retakes[retakes.length - 1];
	if (previous && Math.abs(previous.atMs - fromMs) <= 500) {
		previous.atMs = atMs;
	} else {
		retakes.push({ pageIndex, fromMs, atMs });
	}
	const file: SlideMarksFile = {
		version: 1,
		total: current?.total ?? 0,
		...(current?.file ? { file: current.file } : {}),
		...(current?.app ? { app: current.app } : {}),
		marks: current?.marks ?? [],
		retakes,
		...(current?.pauses?.length ? { pauses: current.pauses } : {}),
	};
	await writeFile(slideMarksPathFor(videoPath), `${JSON.stringify(file, null, "\t")}\n`, "utf8");
	return file;
}

/** 记一段暂停（从按下暂停到按回继续）。录制中不剪，后期「收紧长停顿」再谈。 */
export async function addPauseSpan(
	videoPath: string,
	input: { fromMs: number; atMs: number },
): Promise<SlideMarksFile> {
	const current = await readSlideMarks(videoPath);
	const pauses = current?.pauses?.slice() ?? [];
	const fromMs = Math.max(0, Math.round(Number(input?.fromMs) || 0));
	const atMs = Math.max(fromMs, Math.round(Number(input?.atMs) || 0));
	if (atMs - fromMs < 200) return current ?? { version: 1, total: 0, marks: [], pauses };
	pauses.push({ fromMs, atMs });
	const file: SlideMarksFile = {
		version: 1,
		total: current?.total ?? 0,
		...(current?.file ? { file: current.file } : {}),
		...(current?.app ? { app: current.app } : {}),
		marks: current?.marks ?? [],
		...(current?.retakes?.length ? { retakes: current.retakes } : {}),
		pauses,
	};
	await writeFile(slideMarksPathFor(videoPath), `${JSON.stringify(file, null, "\t")}\n`, "utf8");
	return file;
}
