import path from "node:path";
import { BrowserWindow, type IpcMain } from "electron";
import type { SlideMark, SlideShowEvent } from "../../src/lib/slides/slideShow";
import { addPauseSpan, addRetake } from "./marksFile";
import {
	probeSlides,
	type SlideWatchSession,
	saveSlideMarks,
	startSlidesWatch,
} from "./slideShowWatcher";

const CHANNEL_PROBE = "slides:probe";
const CHANNEL_START = "slides:start";
const CHANNEL_STOP = "slides:stop";
const CHANNEL_MARK = "slides:mark";
/** 「重来这一页」/ 暂停记档：录制中只记时间，落地在剪辑里。 */
const CHANNEL_RETAKE = "slides:retake";
const CHANNEL_PAUSE = "slides:pause";
/** Main → every window: live page number while a take runs. */
const CHANNEL_EVENT = "slides:event";

let watch: SlideWatchSession | null = null;
let currentRecordingId: number | null = null;
/** Wall clock the watch started, so a manual mark lands on the take's clock too. */
let watchStartedAt = 0;

function broadcast(event: SlideShowEvent) {
	for (const window of BrowserWindow.getAllWindows()) {
		if (!window.isDestroyed()) window.webContents.send(CHANNEL_EVENT, event);
	}
}

/**
 * Called from the one place every take goes through (`setAppRecording` in
 * handlers.ts), so the watcher's lifetime is the take's — the browser path and
 * the three native paths all reach it without each remembering to.
 */
export function beginSlidesForTake(recordingId: number | undefined) {
	void watch?.stop();
	currentRecordingId = typeof recordingId === "number" ? recordingId : null;
	watchStartedAt = Date.now();
	watch = startSlidesWatch(broadcast, watchStartedAt);
}

export async function endSlidesForTake(recordingsDir: string): Promise<void> {
	const active = watch;
	watch = null;
	if (!active) return;
	const marks = await active.stop();
	if (currentRecordingId !== null && marks.length > 0) {
		try {
			await saveSlideMarks(recordingsDir, currentRecordingId, marks);
		} catch (error) {
			console.warn("[slides] failed to write the page marks:", error);
		}
	}
	currentRecordingId = null;
}

/** Recordings dir, injected by handlers.ts so this module never reaches into main.ts. */
let RECORDINGS_DIR = "";

export function registerSlidesIpc(ipc: IpcMain, recordingsDir: string) {
	RECORDINGS_DIR = recordingsDir;
	ipc.handle(CHANNEL_PROBE, () => probeSlides());

	/**
	 * Start following the slideshow. `recordingId` is the take's id (the same one in
	 * `recording-<id>.webm`), so the marks land in `<recording>.slides.json` at stop.
	 */
	ipc.handle(CHANNEL_START, (_event, payload?: { recordingId?: number }) => {
		void watch?.stop();
		currentRecordingId = typeof payload?.recordingId === "number" ? payload.recordingId : null;
		watchStartedAt = Date.now();
		watch = startSlidesWatch(broadcast, watchStartedAt);
		return { watching: true };
	});

	/** Manual page switch, for machines where COM automation is blocked. */
	ipc.handle(CHANNEL_MARK, (_event, payload?: { index?: number; total?: number }) => {
		if (!watch) return { marks: [] };
		const state = payload ?? {};
		const previous = watch.marks[watch.marks.length - 1];
		const index =
			typeof state.index === "number" && state.index > 0
				? Math.floor(state.index)
				: (previous?.index ?? 0) + 1;
		const total = Math.max(state.total ?? previous?.total ?? 0, index);
		watch.marks.push({
			index,
			total,
			atMs: Math.max(0, Date.now() - watchStartedAt),
			source: "manual",
		});
		return { marks: watch.marks };
	});

	/**
	 * 「重来这一页」：把从当前页开头到此刻整段标成作废。
	 *
	 * 页面起点取同页最后一条标记——老师可能在本页反复按，第二下以后就该从第一下的位置算起，
	 * 否则作废范围永远是「本页开头」，剪一次等于把第一遍也带走了。
	 */
	ipc.handle(CHANNEL_RETAKE, async () => {
		if (currentRecordingId === null) return { ok: false, retakes: [] };
		const atMs = Math.max(0, Date.now() - watchStartedAt);
		const marks = watch?.marks ?? [];
		const last = marks[marks.length - 1];
		const pageIndex = last?.index ?? 1;
		let fromMs = last ? last.atMs : 0;
		for (const mark of marks) {
			if (mark.index === pageIndex) {
				fromMs = mark.atMs;
				break;
			}
		}
		// 已经记过本页的重来段：接着往后延，而不是再记一条从页首开始的。
		const existing = watch?.retakes ?? [];
		const samePage = existing.filter((span) => span.pageIndex === pageIndex);
		if (samePage.length > 0) fromMs = Math.max(fromMs, samePage[samePage.length - 1].atMs);
		if (atMs - fromMs < 500) return { ok: false, retakes: existing };
		const span = { pageIndex, fromMs, atMs };
		if (watch) {
			watch.retakes = watch.retakes ? [...watch.retakes, span] : [span];
		}
		try {
			const file = await addRetake(
				path.join(RECORDINGS_DIR, `recording-${currentRecordingId}.webm`),
				span,
			);
			return { ok: true, retakes: file.retakes ?? [], count: (file.retakes ?? []).length };
		} catch (error) {
			console.warn("[slides] failed to record the retake:", error);
			return { ok: false, retakes: watch?.retakes ?? [] };
		}
	});

	/** 暂停了一段：只记区间，不剪。后期「收紧长停顿」用它。 */
	ipc.handle(CHANNEL_PAUSE, async (_event, payload?: { durationMs?: number }) => {
		if (currentRecordingId === null) return { ok: false, pauses: [] };
		const durationMs = Math.max(0, Math.round(Number(payload?.durationMs) || 0));
		if (durationMs < 200) return { ok: false, pauses: watch?.pauses ?? [] };
		const atMs = Math.max(0, Date.now() - watchStartedAt);
		const span = { fromMs: Math.max(0, atMs - durationMs), atMs };
		if (watch) {
			watch.pauses = watch.pauses ? [...watch.pauses, span] : [span];
		}
		try {
			const file = await addPauseSpan(
				path.join(RECORDINGS_DIR, `recording-${currentRecordingId}.webm`),
				span,
			);
			return { ok: true, pauses: file.pauses ?? [] };
		} catch (error) {
			console.warn("[slides] failed to record the pause:", error);
			return { ok: false, pauses: watch?.pauses ?? [] };
		}
	});

	ipc.handle(CHANNEL_STOP, async () => {
		const active = watch;
		watch = null;
		if (!active) return { marks: [], path: null };
		const marks = await active.stop();
		let writtenPath: string | null = null;
		if (currentRecordingId !== null && marks.length > 0) {
			try {
				writtenPath = await saveSlideMarks(RECORDINGS_DIR, currentRecordingId, marks);
			} catch (error) {
				console.warn("[slides] failed to write the page marks:", error);
			}
		}
		currentRecordingId = null;
		return { marks, path: writtenPath } satisfies { marks: SlideMark[]; path: string | null };
	});
}

export function stopSlidesWatchOnQuit() {
	void watch?.stop();
	watch = null;
}
