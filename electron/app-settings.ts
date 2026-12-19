import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
	DEFAULT_WEBCAM_QUALITY,
	WEBCAM_QUALITY_IDS,
	type WebcamQualityId,
	webcamQualityFrom,
} from "../src/hooks/webcamCaptureTarget";
import type { CursorCaptureMode } from "../src/lib/recordingSession";
import { renameSyncWithFallback } from "./atomic-rename";

export type RecordingVideoTarget = "native" | "hd";

export interface RecordingPreferences {
	micEnabled: boolean;
	micDeviceId: string | null;
	micDeviceName: string | null;
	camEnabled: boolean;
	camDeviceId: string | null;
	camDeviceName: string | null;
	/** Capture resolution for the camera. See WEBCAM_QUALITY_PRESETS. */
	camQuality: WebcamQualityId;
	systemAudioEnabled: boolean;
	cursorCaptureMode: CursorCaptureMode;
	/** Display captures on macOS and Windows. Opt-in: on Windows the icons also leave the real desktop while recording. */
	hideDesktopIcons: boolean;
	/**
	 * Whether the editor decorates a fresh take with automatic zooms when it imports it.
	 *
	 * Absent from a settings file written before this preference existed, which is why
	 * `parseRecording` reads a missing key as the default rather than as "off": the
	 * behaviour it gates has been on for every such installation.
	 */
	autoZoomEnabled: boolean;
	/**
	 * 麦克风的智能降噪（Chromium/Windows 自带的那套谱减）。
	 *
	 * 缺省 on：这一项一直是这样跑的，只是以前写死在 getUserMedia 里、没有开关。
	 * 关掉它录的是原声，底噪更诚实但更吵——老师自己判断。
	 */
	micDenoise: boolean;
	/** 自动增益。关掉是刻意的：它会把我压下去的底噪重新抬回来。 */
	micAutoGain: boolean;
	/**
	 * 开录前的倒数秒数：0（立刻开始）、3、5。
	 *
	 * 3 秒够把手从触摸板挪开、切到要讲的 PPT；站到手机机位前面讲课的人需要更长，
	 * 而连着录好几个短片段的人恨不得一秒都不要。
	 */
	countdownSeconds: number;
	/**
	 * 录课的成片尺寸。`"native"` 跟屏幕走（16:10 的屏就出 16:10）；
	 * `"hd"` 一律出 16:9 1080p，比例不同时由录制 helper 从源头裁边。
	 */
	videoTarget: RecordingVideoTarget;
}

export const DEFAULT_RECORDING_PREFERENCES: RecordingPreferences = {
	micEnabled: false,
	micDeviceId: null,
	micDeviceName: null,
	camEnabled: false,
	camDeviceId: null,
	camDeviceName: null,
	camQuality: DEFAULT_WEBCAM_QUALITY,
	systemAudioEnabled: false,
	cursorCaptureMode: "editable-overlay",
	hideDesktopIcons: false,
	autoZoomEnabled: true,
	micDenoise: true,
	micAutoGain: false,
	countdownSeconds: 3,
	videoTarget: "native",
};

export interface RecordingSourceDescriptor {
	platform: NodeJS.Platform;
	kind: "screen" | "window";
	id: string;
	name: string;
	displayId: string | null;
}

/** How far the one-time "star the repo" ask has got on this installation. Local only: nothing
 *  here is reported anywhere, it exists so the ask can happen once and then never again. */
export interface StarPromptPreferences {
	successfulExports: number;
	dismissed: boolean;
}

export const DEFAULT_STAR_PROMPT: StarPromptPreferences = {
	successfulExports: 0,
	dismissed: false,
};

export interface AppSettingsSnapshot {
	recording: RecordingPreferences;
	lastSource: RecordingSourceDescriptor | null;
	starPrompt: StarPromptPreferences;
}

type RawSettings = Record<string, unknown>;

function readRaw(userData: string): RawSettings {
	try {
		const value: unknown = JSON.parse(
			readFileSync(path.join(userData, "recording-settings.json"), "utf8"),
		);
		return value !== null && typeof value === "object" && !Array.isArray(value)
			? (value as RawSettings)
			: {};
	} catch {
		return {};
	}
}

function atomicWrite(userData: string, value: RawSettings): void {
	const destination = path.join(userData, "recording-settings.json");
	const temporary = `${destination}.${process.pid}.${Date.now()}.tmp`;
	try {
		writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
		renameSyncWithFallback(temporary, destination);
	} finally {
		rmSync(temporary, { force: true });
	}
}

const bool = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
const nullableString = (value: unknown, fallback: string | null) =>
	value === null || typeof value === "string" ? value : fallback;

/** 0/3/5 之外的数一律回到默认 3：这一项进的是录制开始的时间线，别留半秒。 */
function countdownFrom(value: unknown): number {
	const allowed = [0, 3, 5];
	const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 3;
	return allowed.includes(n) ? n : 3;
}

function parseRecording(raw: RawSettings): RecordingPreferences {
	return {
		micEnabled: bool(raw.micEnabled, DEFAULT_RECORDING_PREFERENCES.micEnabled),
		micDeviceId: nullableString(raw.micDeviceId, DEFAULT_RECORDING_PREFERENCES.micDeviceId),
		micDeviceName: nullableString(raw.micDeviceName, DEFAULT_RECORDING_PREFERENCES.micDeviceName),
		camEnabled: bool(raw.camEnabled, DEFAULT_RECORDING_PREFERENCES.camEnabled),
		camDeviceId: nullableString(raw.camDeviceId, DEFAULT_RECORDING_PREFERENCES.camDeviceId),
		camDeviceName: nullableString(raw.camDeviceName, DEFAULT_RECORDING_PREFERENCES.camDeviceName),
		// Unset in every settings file written before the camera had a quality
		// setting, and `webcamQualityFrom` answers those with the default.
		camQuality: webcamQualityFrom(raw.camQuality),
		systemAudioEnabled: bool(
			raw.systemAudioEnabled,
			DEFAULT_RECORDING_PREFERENCES.systemAudioEnabled,
		),
		cursorCaptureMode:
			raw.cursorCaptureMode === "system" || raw.cursorCaptureMode === "editable-overlay"
				? raw.cursorCaptureMode
				: DEFAULT_RECORDING_PREFERENCES.cursorCaptureMode,
		hideDesktopIcons: bool(raw.hideDesktopIcons, DEFAULT_RECORDING_PREFERENCES.hideDesktopIcons),
		autoZoomEnabled: bool(raw.autoZoomEnabled, DEFAULT_RECORDING_PREFERENCES.autoZoomEnabled),
		micDenoise: bool(raw.micDenoise, DEFAULT_RECORDING_PREFERENCES.micDenoise),
		micAutoGain: bool(raw.micAutoGain, DEFAULT_RECORDING_PREFERENCES.micAutoGain),
		countdownSeconds: countdownFrom(raw.countdownSeconds),
		videoTarget: raw.videoTarget === "hd" ? "hd" : "native",
	};
}

function parseSource(value: unknown): RecordingSourceDescriptor | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const candidate = value as Record<string, unknown>;
	if (
		(candidate.platform !== "win32" &&
			candidate.platform !== "darwin" &&
			candidate.platform !== "linux") ||
		(candidate.kind !== "screen" && candidate.kind !== "window") ||
		typeof candidate.id !== "string" ||
		candidate.id.length === 0 ||
		typeof candidate.name !== "string" ||
		candidate.name.length === 0 ||
		!(candidate.displayId === null || typeof candidate.displayId === "string")
	) {
		return null;
	}
	return candidate as unknown as RecordingSourceDescriptor;
}

/** A hand-edited or truncated settings file must not make the prompt reappear forever, so a
 *  count that is not a finite, non-negative integer reads as 0 rather than as "keep asking".
 *  `dismissed` is sticky the same way: anything unparseable leaves it false, and the single
 *  offer point in `offersStarPrompt` caps the damage at one ask. */
function parseStarPrompt(value: unknown): StarPromptPreferences {
	if (!value || typeof value !== "object" || Array.isArray(value)) return DEFAULT_STAR_PROMPT;
	const candidate = value as Record<string, unknown>;
	const count = candidate.successfulExports;
	return {
		successfulExports:
			typeof count === "number" && Number.isInteger(count) && count >= 0
				? count
				: DEFAULT_STAR_PROMPT.successfulExports,
		dismissed: bool(candidate.dismissed, DEFAULT_STAR_PROMPT.dismissed),
	};
}

function validateRecordingPatch(patch: Partial<RecordingPreferences>): void {
	const allowed = new Set(Object.keys(DEFAULT_RECORDING_PREFERENCES));
	for (const [key, value] of Object.entries(patch)) {
		if (!allowed.has(key)) throw new TypeError(`unknown recording preference: ${key}`);
		if (value === undefined) continue;
		if ((key.endsWith("Enabled") || key === "hideDesktopIcons") && typeof value !== "boolean") {
			throw new TypeError(`${key} must be a boolean`);
		}
		if (
			(key.endsWith("DeviceId") || key.endsWith("DeviceName")) &&
			value !== null &&
			typeof value !== "string"
		) {
			throw new TypeError(`${key} must be a string or null`);
		}
		if (key === "videoTarget" && value !== "hd" && value !== "native") {
			throw new TypeError("videoTarget is invalid");
		}
		if (key === "cursorCaptureMode" && value !== "system" && value !== "editable-overlay") {
			throw new TypeError("cursorCaptureMode is invalid");
		}
		// Rejected here rather than coerced on read, so a bad write is a visible
		// error at its source instead of a resolution that silently is not the
		// one the caller asked for.
		if (key === "camQuality" && !WEBCAM_QUALITY_IDS.includes(value as WebcamQualityId)) {
			throw new TypeError("camQuality is invalid");
		}
	}
}

export class AppSettingsStore {
	constructor(private readonly userData: string) {}

	getSnapshot(): AppSettingsSnapshot {
		const raw = readRaw(this.userData);
		return {
			recording: parseRecording(raw),
			lastSource: parseSource(raw.lastSource),
			starPrompt: parseStarPrompt(raw.starPrompt),
		};
	}

	setRecordingPreferences(patch: Partial<RecordingPreferences>): AppSettingsSnapshot {
		validateRecordingPatch(patch);
		const raw = readRaw(this.userData);
		const current = parseRecording(raw);
		const next = Object.fromEntries(
			Object.entries(patch).filter(([, value]) => value !== undefined),
		) as Partial<RecordingPreferences>;
		atomicWrite(this.userData, { ...raw, ...current, ...next });
		return this.getSnapshot();
	}

	setLastSource(source: RecordingSourceDescriptor | null): AppSettingsSnapshot {
		if (source !== null && !parseSource(source)) throw new TypeError("last source is invalid");
		const raw = readRaw(this.userData);
		atomicWrite(this.userData, { ...raw, lastSource: source });
		return this.getSnapshot();
	}

	/** Counts one finished export. Stops counting once the user has answered: past the single
	 *  offer point the number cannot change any decision, and a counter that keeps climbing for
	 *  the life of the install is a usage statistic nobody asked for. */
	recordSuccessfulExport(): StarPromptPreferences {
		const raw = readRaw(this.userData);
		const current = parseStarPrompt(raw.starPrompt);
		if (current.dismissed) return current;
		const next: StarPromptPreferences = {
			...current,
			successfulExports: current.successfulExports + 1,
		};
		atomicWrite(this.userData, { ...raw, starPrompt: next });
		return next;
	}

	/** Both answers land here — starring and declining are the same thing to this file. */
	dismissStarPrompt(): StarPromptPreferences {
		const raw = readRaw(this.userData);
		const next: StarPromptPreferences = { ...parseStarPrompt(raw.starPrompt), dismissed: true };
		atomicWrite(this.userData, { ...raw, starPrompt: next });
		return next;
	}
}
