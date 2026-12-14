/** Shared duration for the ruler hitboxes and native layout animation. */
export const LAYOUT_TRANSITION_SECONDS = 0.2;

/** Stored preset names are shared by document authoring, the UI and the native scene. */
export const LAYOUT_PRESETS = [
	"picture-in-picture",
	"dual-frame",
	"vertical-stack",
	"camera-only",
	"no-webcam",
] as const;

export type LayoutPreset = (typeof LAYOUT_PRESETS)[number];

/** How a camera mark comes in / goes out. */
export const CAMERA_FX_EFFECTS = ["fade", "pop", "blur", "shrink", "cut"] as const;
export type CameraFxEffect = (typeof CAMERA_FX_EFFECTS)[number];

export const CAMERA_FX_EASINGS = ["smooth", "linear", "in", "out", "spring"] as const;
export type CameraFxEasing = (typeof CAMERA_FX_EASINGS)[number];

/** The transition a camera show/hide mark plays for.
 *
 *  `effect` and `easing` are read by the native compositor (`scene.rs::CameraFx`), which is the
 *  ONLY renderer the preview and the export share — so what the editor shows is what the file
 *  contains. `shrink` and `cut` leave the alpha at 1 and rely on the layout morph alone. */
export interface CameraFx {
	durationSec: number;
	effect: CameraFxEffect;
	easing: CameraFxEasing;
	/** 0..1 amplitude of the `pop` scale bump. */
	amount: number;
}

export function isCameraFxEffect(value: string): value is CameraFxEffect {
	return CAMERA_FX_EFFECTS.some((e) => e === value);
}

export function isCameraFxEasing(value: string): value is CameraFxEasing {
	return CAMERA_FX_EASINGS.some((e) => e === value);
}

export interface LayoutRegion {
	id: string;
	startMs: number;
	endMs: number;
	clipId?: string;
	sourceStartSec?: number;
	sourceEndSec?: number;
	preset: LayoutPreset;
	/**
	 * How long the change at this region's start takes to play out.
	 *
	 * Only camera show/hide writes it. The transition itself is the layout morph the compositor
	 * already animates (screen and camera rects cross-fading between presets over
	 * `transitionSec`), so this field is the ONLY knob: the duration the user picks for a
	 * camera mark is the duration the preview and the exported file both use. Absent = the
	 * original 0.2 s, so documents made before this existed keep their timing.
	 */
	cameraFx?: CameraFx;
	/** Migration-only envelopes in the owning clip's SOURCE time. New edits discard them. */
	legacyCamera?: {
		basePreset: LayoutPreset;
		envelopes: Array<{ sourceStartSec: number; sourceEndSec: number }>;
	};
}

export function isLayoutPreset(value: unknown): value is LayoutPreset {
	return LAYOUT_PRESETS.some((preset) => preset === value);
}
