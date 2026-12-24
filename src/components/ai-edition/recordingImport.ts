// Hand-off from the recorder to the editor.
//
// The HUD parks the recording it just finished in ONE main-process slot
// (`set/getCurrentRecordingSession`) and opens the editor, which imports it into
// a fresh project on mount. The slot has to be emptied once that project owns
// the file, because opening the editor destroys and recreates its window
// (`createEditorWindowWrapper` in electron/main.ts) — so a session left in place
// is imported AGAIN on the next open: a second project on the same recording,
// back at the default padding / roundness / wallpaper, while everything the user
// set and saved stays behind in the first project, which is no longer the one on
// screen. That reads exactly like "the editor forgot my settings" (#364).
//
// `setCurrentRecordingSession(null)` is the existing clear (it also drops the
// derived `currentVideoPath`); the only renderer that still needs the session
// after this point is the CLI runner, which lives in its own process.

import type { CursorTelemetryPoint } from "@/components/video-editor/types";
import { createId } from "@/lib/ai-edition/document/ids";
import {
	carrySentenceWords,
	sourceRangeOnTimeline,
	spliceSentenceWithTake,
} from "@/lib/ai-edition/document/sentenceRetake";
import { replacePageWithTake } from "@/lib/ai-edition/document/slideRetake";
import { clipAwaitsProbedDuration } from "@/lib/ai-edition/document/timeline";
import { defaultProjectTitle } from "@/lib/ai-edition/projectTitle";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import {
	DOCUMENT_SAVES_WAIT_TIMEOUT_MS,
	saveWithDeadline,
	useProjectStore,
	waitForDocumentSaves,
} from "@/lib/ai-edition/store/projectStore";
import {
	appendAutoZoomSuggestions,
	collectAutoZoomSuggestionsForLatestDocument,
} from "@/lib/ai-edition/timeline/apply-auto-zooms";
import type { RecordingSession } from "@/lib/recordingSession";
import { nativeBridgeClient } from "@/native/client";

// Fresh recordings used to get cursor-dwell zooms on load (legacy editor
// `autoZoomEnabled`, default on). The ai-edition import only seeded a clip, so
// the wand still worked but a new take landed un-zoomed. This flag is the
// one-shot hand-off: set as soon as the asset is on the document, then taken on
// the first pass that can give a real answer -- zooms written, no click in the
// sidecar, or the toggle is off. What keeps it set is only ever "not enough of
// the document yet" (no clips, still the placeholder duration), and the
// `loadedmetadata` write is what comes back when that resolves.
//
// The recording path is what scopes it: `importPendingRecording` always has one,
// and it is what stops a flag left over from a take with nothing to zoom from
// decorating the next document loaded in the same window. A successful save
// records the project id so a later undo or delete cannot silently re-seed it.
let pendingFreshRecordingAutoZoom = false;
let pendingFreshRecordingAutoZoomPath: string | null = null;
let appliedFreshRecordingAutoZoomProjectId: string | null = null;
let freshRecordingAutoZoomSaveChain: Promise<void> = Promise.resolve();

// Kept only for the HUD hand-off, never for ordinary media imports or reopened
// projects. Metadata may arrive after importPendingRecording has returned.
let pendingCompletion: { session: RecordingSession; projectId: string | null } | null = null;

async function reportReadyRecording(): Promise<void> {
	const pending = pendingCompletion;
	const api = window.electronAPI;
	if (!pending || !api?.reportRecordingOutcome) return;
	if ((await waitForDocumentSaves()) === "timeout") return;
	const state = useProjectStore.getState();
	const document = state.document;
	if (!document || state.dirty || document.project.id !== pending.projectId) return;
	const asset = document.assets.find(
		(asset) => asset.originalPath === pending.session.screenVideoPath,
	);
	if (
		!asset?.durationSec ||
		!document.timeline.clips.some((clip) => clip.assetId === asset.id) ||
		document.timeline.clips.some((clip) => clipAwaitsProbedDuration(clip, asset.id)) ||
		pendingFreshRecordingAutoZoom
	)
		return;
	try {
		await api.reportRecordingOutcome({
			recordingId: pending.session.createdAt,
			status: "ready",
			projectId: document.project.id,
		});
		if (pendingCompletion === pending) pendingCompletion = null;
	} catch (error) {
		console.warn("[recording] could not report saved project:", error);
	}
}

export function markFreshRecordingAutoZoomPending(assetPath: string): void {
	pendingFreshRecordingAutoZoom = true;
	pendingFreshRecordingAutoZoomPath = assetPath;
	appliedFreshRecordingAutoZoomProjectId = null;
}

function clearFreshRecordingAutoZoomPending(): void {
	pendingFreshRecordingAutoZoom = false;
	pendingFreshRecordingAutoZoomPath = null;
}

export function consumeFreshRecordingAutoZoomPending(): boolean {
	const was = pendingFreshRecordingAutoZoom;
	clearFreshRecordingAutoZoomPending();
	appliedFreshRecordingAutoZoomProjectId = null;
	freshRecordingAutoZoomSaveChain = Promise.resolve();
	return was;
}

export type ApplyFreshRecordingAutoZoomsDeps = {
	enabled?: boolean;
	getTelemetry?: (videoPath: string) => Promise<CursorTelemetryPoint[] | null | undefined>;
	createId?: (prefix: string) => string;
	/** Deadline for this path's own write. Tests use a short one. */
	saveTimeoutMs?: number;
	/** Deadline for waiting on writes somebody else started. Tests shorten it. */
	waitTimeoutMs?: number;
	/** Deadline for the auto-zoom preference read. Tests shorten it. */
	prefsTimeoutMs?: number;
};

/**
 * The user's standing answer, read fresh rather than cached: the toggle lives in the
 * editor's rec panel and the HUD publishes prefs changes across windows, so the value
 * can change between one take and the next within a single renderer.
 *
 * An unreachable or throwing bridge reads as ON, which is what every installation did
 * before the preference existed — a failed IPC call must not silently turn a feature off.
 *
 * Bounded for the same reason the write below is: this runs inside
 * `freshRecordingAutoZoomSaveChain`, which `runLoadedMetadataWrite` awaits, so a main
 * process that accepts the invoke and never answers would hold that queue slot — and
 * every metadata write behind it — for the life of the renderer. `invoke` rejects on a
 * throwing handler but never on a silent one, so the `catch` above cannot cover this.
 * A deadline that expires says only "no answer yet", which reads as ON like every other
 * unreadable answer.
 */
async function readAutoZoomPref(timeoutMs = DOCUMENT_SAVES_WAIT_TIMEOUT_MS): Promise<boolean> {
	try {
		const read = (async () => {
			const prefs = await window.electronAPI?.getRecordingPrefs?.();
			return prefs?.autoZoomEnabled !== false;
		})();
		const settled = await saveWithDeadline(read, timeoutMs);
		return settled === "timeout" ? true : settled;
	} catch {
		return true;
	}
}

function isPendingFreshRecordingAsset(asset: { originalPath?: string | null }): boolean {
	return asset.originalPath === pendingFreshRecordingAutoZoomPath;
}

function pendingFreshRecordingAsset(document: AxcutDocument) {
	return document.assets.find(isPendingFreshRecordingAsset);
}

/**
 * Whether the pending take's real length has landed yet.
 *
 * Not just `asset.durationSec != null`. A recording whose container reports no
 * duration (MediaRecorder WebM, until the EBML fix) still gets the placeholder
 * written to that field, because the timeline layer clamps every interval it
 * builds against `primaryAssetDuration` and would otherwise drop every clip. So
 * the asset says "60" for a take nothing has measured, and the clips are what
 * distinguish the two: one still sitting at the placeholder length is waiting.
 *
 * The cost is a take of exactly 60.000 s never being auto-zoomed. That is the
 * same ambiguity `applyProbedDuration` already lives with, and it is a far
 * smaller price than suggesting zooms against a length nothing measured.
 */
function hasProbedDurationForPendingAsset(document: AxcutDocument): boolean {
	const asset = pendingFreshRecordingAsset(document);
	if (
		asset == null ||
		asset.durationSec == null ||
		!Number.isFinite(asset.durationSec) ||
		asset.durationSec <= 0
	) {
		return false;
	}
	return !document.timeline.clips.some((clip) => clipAwaitsProbedDuration(clip, asset.id));
}

function canApplyFreshRecordingAutoZooms(document: AxcutDocument): boolean {
	if (!pendingFreshRecordingAutoZoom) return false;
	if (appliedFreshRecordingAutoZoomProjectId === document.project.id) return false;
	if ((document.zoomRanges?.length ?? 0) > 0) return false;
	if ((document.timeline?.clips?.length ?? 0) === 0) return false;
	if (!hasProbedDurationForPendingAsset(document)) return false;
	return document.assets.some(isPendingFreshRecordingAsset);
}

/** Zooms are on the document already -- the wand ran, or a redo brought them back.
 *  The take is decorated, so the hand-off is spent for this project. */
function markDecoratedIfZoomed(document: AxcutDocument): boolean {
	if ((document.zoomRanges?.length ?? 0) === 0) return false;
	clearFreshRecordingAutoZoomPending();
	appliedFreshRecordingAutoZoomProjectId = document.project.id;
	return true;
}

function liveDocument(fallback: AxcutDocument): AxcutDocument {
	return useProjectStore.getState().document ?? fallback;
}

export async function applyPendingFreshRecordingAutoZooms(
	document: AxcutDocument,
	deps: ApplyFreshRecordingAutoZoomsDeps = {},
): Promise<AxcutDocument> {
	if (!pendingFreshRecordingAutoZoom) return document;
	if (appliedFreshRecordingAutoZoomProjectId === document.project.id) {
		clearFreshRecordingAutoZoomPending();
		return document;
	}
	const enabled = deps.enabled ?? (await readAutoZoomPref(deps.prefsTimeoutMs));
	const start = liveDocument(document);
	// The read yields. A project opened meanwhile is not this take's to decorate, and
	// not the place to spend its hand-off either: the pass that comes back with it will.
	if (start.project.id !== document.project.id) return start;
	if (!enabled) {
		clearFreshRecordingAutoZoomPending();
		return start;
	}
	if (markDecoratedIfZoomed(start)) return start;
	if (!canApplyFreshRecordingAutoZooms(start)) return start;

	const inner =
		deps.getTelemetry ?? ((videoPath: string) => nativeBridgeClient.cursor.getTelemetry(videoPath));
	let telemetryFailed = false;
	const getTelemetry = async (videoPath: string) => {
		try {
			return await inner(videoPath);
		} catch {
			// An unreadable sidecar is NOT the same answer as an empty one: it says
			// nothing about whether this take has a click, so pending survives it and a
			// later `loadedmetadata` for the same take gets another go.
			telemetryFailed = true;
			return [];
		}
	};
	// The wand's own collect path, scoped to the take this hand-off is about: read the
	// document, collect, and collect again if the clips moved while the telemetry was
	// being read. Sharing it is the point -- the suggestions carry TIMELINE spans and
	// `appendAutoZoomSuggestions` anchors them against whatever the store holds at write
	// time, so the two callers must agree on when a collected set has gone stale.
	//
	// The reader re-runs every guard, so a project switch, a wand run or a delete
	// landing during the wait ends the pass exactly where the retry would have started.
	const collected = await collectAutoZoomSuggestionsForLatestDocument(
		() => {
			const live = liveDocument(start);
			if (live.project.id !== start.project.id) return null;
			if (markDecoratedIfZoomed(live)) return null;
			return canApplyFreshRecordingAutoZooms(live) ? live : null;
		},
		getTelemetry,
		isPendingFreshRecordingAsset,
	);
	if (!collected) return liveDocument(start);
	if (collected.suggestions.length === 0) {
		// A real answer, not a race: the stop handler awaits `writePendingCursorTelemetry`
		// BEFORE it publishes the session, so by the time the editor can import the take
		// its sidecar is on disk. An empty read therefore means this take has no click to
		// zoom, and no amount of retrying changes that -- consume the hand-off rather than
		// leaving it armed for the next document loaded in this window.
		if (!telemetryFailed) clearFreshRecordingAutoZoomPending();
		return collected.document;
	}
	return appendAutoZoomSuggestions(
		collected.document,
		collected.suggestions,
		deps.createId ?? createId,
	);
}

export async function maybeSaveFreshRecordingAutoZooms(
	document: AxcutDocument,
	deps: ApplyFreshRecordingAutoZoomsDeps = {},
): Promise<boolean> {
	/** `"contended"`: a user write landed on the snapshot this attempt built from, so
	 *  it decided nothing and is worth repeating against the settled document. */
	const writeFreshRecordingAutoZooms = async (): Promise<boolean | "contended"> => {
		try {
			// A wait that times out has told us nothing about what is on disk, so the
			// only safe move is to abandon this attempt with pending still set, and let
			// a later `loadedmetadata` for this take rebase onto whatever the stuck save
			// eventually leaves.
			if ((await waitForDocumentSaves(deps.waitTimeoutMs)) === "timeout") return false;
			const latest = liveDocument(document);
			const next = await applyPendingFreshRecordingAutoZooms(latest, deps);
			if ((await waitForDocumentSaves(deps.waitTimeoutMs)) === "timeout") return false;
			const current = liveDocument(document);
			if (current.project.id !== latest.project.id) return false;
			if ((current.zoomRanges?.length ?? 0) > 0) {
				appliedFreshRecordingAutoZoomProjectId = current.project.id;
				clearFreshRecordingAutoZoomPending();
				return false;
			}
			// Contention means start over, not rebase. If the document moved while the
			// suggestion pass ran, this attempt is working from a snapshot that is
			// already history — writing `next` over the newer one would take the user's
			// edit with it. Drop it and let the repeat below re-collect from scratch,
			// after `waitForDocumentSaves` has seen that writer finish.
			if (current !== latest) return "contended";
			// Nothing to write: the pass returned the document it was given, because a
			// guard refused it or the take has no click.
			if (next === latest) return false;
			const saved = await saveWithDeadline(
				useProjectStore.getState().saveDocument(next, { history: true }),
				deps.saveTimeoutMs ?? DOCUMENT_SAVES_WAIT_TIMEOUT_MS,
			);
			// The write never answered. Keep pending and let go of the chain, so nothing
			// queues behind a promise that is not coming back.
			if (saved === "timeout") return false;
			// A trim (or any other edit) can start after this save was submitted and
			// still be in flight when it returns: `waitForDocumentSaves` before the
			// write only sees saves that have already begun. Wait again, then look at
			// the store — if that later write landed on the unzoomed snapshot, keep
			// pending. A timeout here says the same thing for a different reason: we
			// cannot tell what landed, so do not clear pending.
			if ((await waitForDocumentSaves(deps.waitTimeoutMs)) === "timeout") return saved;
			const stored = useProjectStore.getState().document;
			if (saved && stored && (stored.zoomRanges?.length ?? 0) > 0) {
				appliedFreshRecordingAutoZoomProjectId = stored.project.id;
				clearFreshRecordingAutoZoomPending();
			}
			return saved;
		} catch (error) {
			// `saveDocument` reports failure by returning false, so anything thrown
			// here came from the suggestion pass or a bridge call. Pending stays set and
			// the path goes quiet — log it, or it is invisible.
			console.warn("[recording] fresh-recording auto-zoom write failed:", error);
			return false;
		}
	};
	// One repeat, not a loop: a user who keeps editing through the telemetry wait keeps
	// invalidating the attempt, and the honest answer there is the wand, not spinning.
	const attemptFreshRecordingAutoZooms = async (): Promise<boolean> => {
		const first = await writeFreshRecordingAutoZooms();
		if (first !== "contended") return first;
		const second = await writeFreshRecordingAutoZooms();
		return second === "contended" ? false : second;
	};
	const done = freshRecordingAutoZoomSaveChain.then(
		attemptFreshRecordingAutoZooms,
		attemptFreshRecordingAutoZooms,
	);
	freshRecordingAutoZoomSaveChain = done.then(
		() => undefined,
		() => undefined,
	);
	return done.then(async (saved) => {
		await reportReadyRecording();
		return saved;
	});
}

/**
 * Imports the recording the HUD handed over into a new project, and consumes the
 * hand-off so it is imported exactly once.
 *
 * Returns false when there is nothing pending — the caller then falls back to
 * reopening the most recent project. Throws if the import itself fails, leaving
 * the session in place so a later mount can retry it.
 */
export async function importPendingRecording(
	/**
	 * Called once the import succeeded, with why the take ended before it was
	 * stopped when it did. The HUD that ran the stop closes as the editor opens, so
	 * the editor is the only window left to say it.
	 */
	onWarning?: (message: string) => void,
): Promise<boolean> {
	const api = window.electronAPI;
	if (!api) return false;

	const result = await api.getCurrentRecordingSession();
	const screenPath = result.success ? result.session?.screenVideoPath : undefined;
	if (!screenPath) return false;
	const pending: typeof pendingCompletion = result.session
		? { session: result.session, projectId: null }
		: null;
	pendingCompletion = pending;
	try {
		const cursorCaptureMode = result.success ? result.session?.cursorCaptureMode : undefined;
		const warning = result.success ? result.warning : undefined;

		const label = screenPath.split(/[\\/]/).pop() || "Recording";
		const created = await useProjectStore.getState().createProject(defaultProjectTitle());
		if (pending) pending.projectId = created.project.id;
		await useProjectStore.getState().addAsset(screenPath, label);
		// Mark before the video element can fire `loadedmetadata`. The asset path is
		// already on the document; waiting until the 60s seed finished let the first
		// metadata pass consume nothing and the second never arrive.
		//
		// Except for a system-cursor take, which writes no `.cursor.json` at all: the
		// toggle stays on in prefs (it is only disabled in the UI while that mode is
		// picked), so without this the flag is set for a recording that can never produce
		// a click. What governs is the mode THIS take was recorded in, not the current
		// preference.
		if (cursorCaptureMode !== "system") {
			markFreshRecordingAutoZoomPending(screenPath);
		}
		// Consumed: the recording now lives in a project. Cleared here rather than
		// after the timeline seed below so a failure down there can't hand the same
		// recording to the next editor window.
		await api.setCurrentRecordingSession(null);

		// ponytail: MediaRecorder WebMs ship with duration = NaN until
		// fix-webm-duration patches the EBML header; until that flows through the
		// asset, drop a default 60s clip into the timeline so the editor isn't stuck
		// on "No clips yet" the moment the user lands in the project. Real duration
		// overwrites this when handleLoadedMetadata fires with a finite value.
		const doc = useProjectStore.getState().document;
		if (doc && doc.timeline.clips.length === 0 && doc.assets.length > 0) {
			// `history: false`. Nothing here is an edit: the user finished a recording and the
			// editor built them a project around it, unattended, on mount. Recording it left a
			// brand-new project sitting at `past.length === 1` before the user had touched
			// anything, so their FIRST Ctrl+Z restored the state before the seed -- an empty
			// timeline -- and the persist that follows an undo wrote that empty timeline to disk.
			await useProjectStore
				.getState()
				.replaceTimeline([{ startSec: 0, endSec: 60 }], "Auto-imported recording", {
					history: false,
				});
		}
		const latest = useProjectStore.getState().document;
		if (latest) {
			await maybeSaveFreshRecordingAutoZooms(latest);
		}
		if (warning) {
			onWarning?.(warning);
		}
		return true;
	} catch (error) {
		if (pendingCompletion === pending) pendingCompletion = null;
		if (pending) {
			await api
				.reportRecordingOutcome?.({
					recordingId: pending.session.createdAt,
					status: "failed",
					message: `The recording's project could not be prepared: ${String(error)}`,
				})
				.catch(() => undefined);
		}
		throw error;
	}
}

/**
 * 「重录这一页」的回程：编辑器重新打开时，先看挂号处有没有待换的页。
 *
 * 有的话这条 take 不新建工程——那是「重录一页」和「重录一节课」的区别，
 * 换的是原来那一页的时长区间，片长不变，后面的剪辑、缩放、页标记全都不动。
 *
 * 无论成败都返回 true（消费掉了），因为放它继续走会拿这条 take 另开一个工程。
 */
export async function applyPendingPageRetake(
	onWarning?: (message: string) => void,
	onDone?: (message: string) => void,
): Promise<boolean> {
	const api = window.electronAPI;
	if (!api?.getPageRetake) return false;
	let retake: {
		projectId: string;
		pageIndex: number;
		startSec: number;
		endSec: number;
		kind?: "page" | "sentence";
		label?: string;
		takePath?: string;
	} | null = null;
	try {
		const answer = await api.getPageRetake();
		retake = answer.success && answer.retake ? answer.retake : null;
	} catch {
		return false;
	}
	if (!retake) return false;

	let videoPathHint: string | null = null;
	// 这一条录制是「重录第 N 页」，不是一节新课。失败时的正确姿态是：摘掉挂号、
	// 清掉会话槽，让调用方走「恢复上一个工程」那条路；绝不能让这份补录滚进
	// importPendingRecording 变成一个新工程，把用户原来的项目关掉。
	const abort = async (message: string): Promise<boolean> => {
		const reason = videoPathHint ? `${message}（补录文件：${videoPathHint}）` : message;
		onWarning?.(reason);
		await api.clearPageRetake?.().catch(() => undefined);
		// 会话槽也要清：留着这条 take，下次打开编辑器它又会被当成「新录制」开成新工程。
		await api.setCurrentRecordingSession?.(null).catch(() => undefined);
		// 返回 false 表示「这一条不再往下导」：调用方接着恢复上一个工程，原工程留在原处。
		return false;
	};

	let videoPath: string | undefined;
	try {
		const session = api.getCurrentRecordingSession
			? await api.getCurrentRecordingSession()
			: undefined;
		videoPath = session?.success ? session.session?.screenVideoPath : undefined;
	} catch {
		videoPath = undefined;
	}
	// 挂号上钉的是最可靠的一份：录制结束时主进程写进去，不随 session 槽被覆盖而丢。
	if (!videoPath && retake.takePath) videoPath = retake.takePath;
	// 再退一步：主进程按「当前录制 / 最新的屏幕视频」找（已认 mp4）。
	if (!videoPath && api.getRecordedVideoPath) {
		try {
			const fallback = await api.getRecordedVideoPath();
			if (fallback?.success && fallback.path) videoPath = fallback.path;
		} catch {
			// 拿不到就走下面那条提示。
		}
	}
	if (!videoPath) {
		return abort("重录这一页：没拿到这次的录制文件，原工程没动");
	}
	videoPathHint = videoPath;

	try {
		const store = useProjectStore.getState();
		// 已经在原工程里就别再 loadProject：重新加载会把当前文档丢掉，看起来像「项目被关了」。
		if (store.document?.project.id !== retake.projectId) {
			await store.loadProject(retake.projectId);
			// 编辑器刚打开时 bridge 可能还没连上：等一下再试两次，别把「没连上」当成「工程打不开」。
			for (let attempt = 0; attempt < 2 && !useProjectStore.getState().document; attempt += 1) {
				await new Promise((resolve) => setTimeout(resolve, 700));
				await store.loadProject(retake.projectId).catch(() => undefined);
			}
		}
		if (!useProjectStore.getState().document) {
			return abort("重录这一页：原来的工程没能打开，原片没动");
		}
		const asset = await store.addAsset(videoPath, `重录 第 ${retake.pageIndex} 页`);
		if (!asset?.durationSec) {
			return abort("重录这一页：读不到补录的时长，原片没动");
		}
		const document = useProjectStore.getState().document;
		if (!document) {
			return abort("重录这一页：原来的工程没能打开，原片没动");
		}
		if (retake.kind === "sentence") {
			// 句级重录：同一套挂号、同一个录制条，只是换的是这一句的秒数区间。
			// 先记下原句在**资产源秒**里的位置——等剪辑被切过之后就算不出来了。
			const sourceRange = sourceRangeOnTimeline(document, retake.startSec, retake.endSec);
			const spliced = spliceSentenceWithTake(document, {
				startSec: retake.startSec,
				endSec: retake.endSec,
				takeAssetId: asset.id,
				takeDurationSec: asset.durationSec,
			});
			if (spliced.status === "no-clip") {
				return abort("重录这一句：这句话的时间点找不到对应片段，原片没动");
			}
			if (spliced.status === "too-long" || spliced.status === "too-short") {
				const sentenceSec = Math.max(0.1, spliced.sentenceSec);
				return abort(
					`重录这一句：这句原话约 ${sentenceSec.toFixed(1)} 秒，补录 ${spliced.takeSec.toFixed(1)} 秒，差得太多，硬压会听出怪味。请照原来的语速再说一遍（长的就分两句说），原片没动`,
				);
			}
			const carried = sourceRange
				? carrySentenceWords(spliced.document, {
						sourceAssetId: sourceRange.assetId,
						sourceStartSec: sourceRange.sourceStartSec,
						sourceEndSec: sourceRange.sourceEndSec,
						takeAssetId: asset.id,
						takeDurationSec: asset.durationSec,
					})
				: spliced.document;
			await store.saveDocument(carried, { history: true });
			await api.clearPageRetake?.().catch(() => undefined);
			await api.setCurrentRecordingSession?.(null).catch(() => undefined);
			const label = retake.label ? `「${retake.label}」` : "这一句";
			onDone?.(`${label}已经换成刚才的补录（变速 ${spliced.speed.toFixed(2)}×，后面全部原地不动）`);
			return true;
		}
		const result = replacePageWithTake(document, {
			startSec: retake.startSec,
			endSec: retake.endSec,
			takeAssetId: asset.id,
			takeDurationSec: asset.durationSec,
		});
		if (result.usedSec <= 0) {
			return abort("重录这一页：这一页的时间点找不到对应片段（是不是这页刚被删过？），原片没动");
		}
		await store.saveDocument(result.document, { history: true });
		await api.clearPageRetake?.().catch(() => undefined);
		if (result.truncated) {
			onWarning?.(
				`重录比这一页长，多出的 ${Math.round(asset.durationSec - result.usedSec)} 秒已裁掉；想留长一点就在时间线上把这页拉长`,
			);
		}
		// 这条 take 已经被工程接走，清掉会话槽，免得编辑器下次再打开时又把它当新录制导入。
		await api.setCurrentRecordingSession?.(null).catch(() => undefined);
		onDone?.(`第 ${retake.pageIndex} 页已经换成刚才的补录`);
	} catch (error) {
		return abort(
			`重录这一页失败：${error instanceof Error ? error.message : String(error)}，原片没动`,
		);
	}
	return true;
}
