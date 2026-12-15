import { BrowserWindow, type IpcMain } from "electron";
import type { SlideMark, SlideShowEvent } from "../../src/lib/slides/slideShow";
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
