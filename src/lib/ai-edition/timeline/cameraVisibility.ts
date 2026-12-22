// Camera visibility on the timeline: when the recorded camera frame shows and when
// it does not.
//
// WHY THIS RIDES THE LAYOUT PARTITION: the camera is hidden by choosing the
// `no-webcam` layout preset over a stretch of time. That preset is already the
// native compositor's "no camera" case (frame_geometry.rs sends the webcam quad to
// zero size and gives the screen the whole frame), and the preview samples the same
// regions — so one edit is honoured by the preview AND the exported file, with no
// second source of truth that could drift. A dedicated `cameraVisibility` array
// would have to be taught to the compositor separately, and silently disagree the
// day one side changed.

import type { CameraFx, LayoutPreset } from "../../layoutTypes";
import { addLayoutChange, defaultLayoutPreset, layoutRuns, setCameraFx } from "../document/layout";
import type { AxcutDocument } from "../schema";

/** The preset that means "no camera frame" everywhere, native included. */
export const CAMERA_HIDDEN_PRESET: LayoutPreset = "no-webcam";

/** The preset a camera comes back on with: the project's own layout choice. */
export function cameraRestorePreset(document: AxcutDocument): LayoutPreset {
	const preset = defaultLayoutPreset(document);
	return preset === CAMERA_HIDDEN_PRESET ? "picture-in-picture" : preset;
}

export interface CameraVisibilitySegment {
	startSec: number;
	endSec: number;
	visible: boolean;
	/** Ids of the layout regions this run covers, for selection. */
	ids: string[];
}

/**
 * Camera state over the whole ruler, one entry per run, with touching runs of the
 * same state merged: a layout partition splits per clip, which would otherwise
 * draw one "visible" pill per clip and read as a dozen camera changes.
 */
export function cameraVisibilitySegments(
	document: AxcutDocument | null,
): CameraVisibilitySegment[] {
	if (!document) return [];
	const runs = layoutRuns(document);
	const segments: CameraVisibilitySegment[] = [];
	for (const run of runs) {
		const visible = run.member.preset !== CAMERA_HIDDEN_PRESET;
		const last = segments.at(-1);
		if (last && last.visible === visible && Math.abs(last.endSec - run.start) < 0.001) {
			last.endSec = run.end;
			last.ids.push(...run.ids);
			continue;
		}
		segments.push({ startSec: run.start, endSec: run.end, visible, ids: [...run.ids] });
	}
	return segments;
}

export function cameraVisibleAt(document: AxcutDocument | null, timeSec: number): boolean {
	const segment = cameraVisibilitySegments(document).find(
		(s) => timeSec >= s.startSec && timeSec < s.endSec,
	);
	return segment?.visible ?? true;
}

/**
 * Does this page carry a camera person at all?
 *
 * Two ways a page counts as "has a person":
 * - a camera-visible run overlaps its span (the recording itself showed the camera
 *   somewhere inside this page), or
 * - the page was switched off by the page toggle, which writes a `no-webcam` run that
 *   starts and ends on the page's own head and tail AND carries a transition config
 *   (`cameraFx`). Without that second case the icon would vanish the moment you switch
 *   the camera off, leaving no way to switch it back.
 *
 * A page inside a `no-webcam` stretch the recording produced (camera off while recording,
 * a screenshot-only segment, a hide-change that simply starts at a page boundary) has no
 * `cameraFx` on that run, so it draws no icon at all.
 *
 * With no layout partition there is nothing to judge: keep the icon, which is what a
 * document whose regions never got written has always done.
 */
export function showsCameraOnPage(
	document: AxcutDocument | null,
	startSec: number,
	endSec: number,
): boolean {
	if (!document?.timeline) return true;
	const runs = layoutRuns(document);
	if (runs.length === 0) return true;
	const edge = Math.min(0.05, Math.max(0.001, (endSec - startSec) / 4));
	for (const run of runs) {
		if (run.member.preset !== CAMERA_HIDDEN_PRESET) {
			if (run.start < endSec - edge && run.end > startSec + edge) return true;
			continue;
		}
		if (!run.member.cameraFx) continue;
		if (Math.abs(run.start - startSec) <= edge && Math.abs(run.end - endSec) <= edge) {
			return true;
		}
	}
	return false;
}

/**
 * Show or hide the camera from `timeSec` onwards (until the next change). Hiding
 * and showing are both one layout change, so they undo like any other timeline edit.
 */
/**
 * Default length of a camera show/hide transition, in seconds. Slow enough to read as a
 * dissolve (the screen slides open while the camera shrinks away), fast enough that a mark
 * dropped mid-sentence does not lag behind the words.
 */
export const DEFAULT_CAMERA_TRANSITION_SEC = 0.35;

/** What a fresh mark plays for: a smooth dissolve, the safe default. */
export const DEFAULT_CAMERA_FX: CameraFx = {
	durationSec: DEFAULT_CAMERA_TRANSITION_SEC,
	effect: "fade",
	easing: "smooth",
	amount: 0.3,
};

export function setCameraVisibleAt(
	document: AxcutDocument,
	timeSec: number,
	visible: boolean,
	fx: CameraFx | number = DEFAULT_CAMERA_FX,
): AxcutDocument {
	if (!Number.isFinite(timeSec)) return document;
	const preset = visible ? cameraRestorePreset(document) : CAMERA_HIDDEN_PRESET;
	const resolved: CameraFx =
		typeof fx === "number"
			? { ...DEFAULT_CAMERA_FX, durationSec: Math.min(2, Math.max(0, fx)) }
			: { ...fx, durationSec: Math.min(2, Math.max(0, fx.durationSec)) };
	return addLayoutChange(document, timeSec, preset, resolved);
}

/** The full transition config of the change that opens the run at `timeSec`. */
export function cameraFxAt(document: AxcutDocument | null, timeSec: number): CameraFx {
	if (!document) return DEFAULT_CAMERA_FX;
	const run = layoutRuns(document).find((r) => timeSec >= r.start && timeSec < r.end);
	return run?.member.cameraFx ?? DEFAULT_CAMERA_FX;
}

/** The retime-able duration of the change that opens the run at `timeSec`. */
export function cameraTransitionAt(document: AxcutDocument | null, timeSec: number): number {
	if (!document) return DEFAULT_CAMERA_TRANSITION_SEC;
	const run = layoutRuns(document).find((r) => timeSec >= r.start && timeSec < r.end);
	return run?.member.cameraFx?.durationSec ?? DEFAULT_CAMERA_TRANSITION_SEC;
}

/**
 * Snap a time to the start of the change it belongs to, within `tolerance` seconds.
 *
 * The playhead after a seek is rarely exactly on the mark (a click lands at 9.987 s for a
 * mark stored at 10.000 s, because region bounds are rounded to whole milliseconds). Without
 * this, "retime the change at the playhead" retimes the PREVIOUS change and the user watches
 * the duration slider edit a mark they are not looking at.
 */
export function snapCameraMarkSec(
	document: AxcutDocument | null,
	timeSec: number,
	tolerance = 0.6,
): number {
	if (!document) return timeSec;
	let best = timeSec;
	let bestDist = tolerance;
	for (const run of layoutRuns(document)) {
		const dist = Math.abs(run.start - timeSec);
		if (dist <= bestDist) {
			bestDist = dist;
			best = run.start;
		}
	}
	return best;
}

/** Re-style the mark at `timeSec` (duration, effect, easing, amount) in one write. */
export function setCameraFxAt(
	document: AxcutDocument,
	timeSec: number,
	fx: CameraFx,
): AxcutDocument {
	return setCameraFx(document, timeSec, fx);
}
