import { Eye, EyeOff } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { hasAnyClipWithCamera } from "@/lib/ai-edition/timeline/camera";
import {
	cameraFxAt,
	cameraVisibilitySegments,
	cameraVisibleAt,
	DEFAULT_CAMERA_FX,
	setCameraFxAt,
	setCameraVisibleAt,
	snapCameraMarkSec,
} from "@/lib/ai-edition/timeline/cameraVisibility";
import { formatSec } from "@/lib/ai-edition/timeline/format";
import {
	CAMERA_FX_EASINGS,
	CAMERA_FX_EFFECTS,
	type CameraFx,
	type CameraFxEasing,
	type CameraFxEffect,
} from "@/lib/layoutTypes";
import styles from "./CameraVisibilityStrip.module.css";

/**
 * The camera marks, in the transcript pane, in time order, plus the transition they play for.
 *
 * Two ways in, because two kinds of user: the `显示` / `隐藏` buttons stamp a change at the
 * playhead (what you reach for after reading a sentence that should not have your face over
 * it), and every existing change is listed with its time so it can be found again by reading
 * rather than by dragging a timeline bar.
 *
 * The transition controls edit the mark under the playhead (or the one just clicked): effect,
 * easing, duration and, for `pop`, the bump amplitude. All four travel to the native compositor
 * inside the layout region, and the native compositor is the only renderer — so the preview
 * here and the exported file share one animation, by construction.
 */
export function CameraVisibilityStrip() {
	const t = useScopedT("timeline");
	const document = useProjectStore((s) => s.document);
	const currentTimeSec = useProjectStore((s) => s.currentTimeSec);
	const setCurrentTime = useProjectStore((s) => s.setCurrentTime);
	const saveDocument = useProjectStore((s) => s.saveDocument);

	const hasCamera = useMemo(
		() => (document ? hasAnyClipWithCamera(document.assets, document.timeline.clips) : false),
		[document],
	);
	const segments = useMemo(() => cameraVisibilitySegments(document), [document]);

	// What a NEW mark is created with. Persisted so a teacher who likes slow dissolves does not
	// re-pick it every mark; the same controls retime/re-style an existing mark.
	const storageKey = "wuyou-camera-fx";
	const [fx, setFx] = useState<CameraFx>(() => {
		try {
			const raw = globalThis.localStorage?.getItem(storageKey);
			if (!raw) return DEFAULT_CAMERA_FX;
			const parsed = JSON.parse(raw) as Partial<CameraFx>;
			return {
				...DEFAULT_CAMERA_FX,
				...parsed,
				durationSec: Number.isFinite(parsed.durationSec)
					? Math.min(2, Math.max(0.05, Number(parsed.durationSec)))
					: DEFAULT_CAMERA_FX.durationSec,
			};
		} catch {
			return DEFAULT_CAMERA_FX;
		}
	});
	// Which mark the controls are editing. `null` = follow the playhead, which is what the user
	// expects right after pressing 显示/隐藏 there; clicking a listed mark pins it so a 10.0 s
	// mark is never edited through the 9.998 s run that precedes it.
	const [selectedSec, setSelectedSec] = useState<number | null>(null);
	const targetSec = snapCameraMarkSec(document, selectedSec ?? currentTimeSec);
	useEffect(() => {
		if (document) setFx(cameraFxAt(document, targetSec));
	}, [document, targetSec]);

	if (!document || !hasCamera) return null;

	const visibleNow = cameraVisibleAt(document, currentTimeSec);
	const marks = segments
		.filter((segment, index) => {
			// A run that starts later than the timeline is always a change the user made. The
			// opening run is only worth listing when it is HIDDEN: hiding the whole timeline
			// collapses into the project's own preset, and a list that then showed nothing
			// would hide the one edit that was made.
			if (segment.startSec > 0.001) return true;
			return index === 0 && !segment.visible;
		})
		.map((segment) => ({ timeSec: segment.startSec, visible: segment.visible }));

	const applyFx = (next: CameraFx) => {
		const clamped: CameraFx = {
			...next,
			durationSec: Math.min(2, Math.max(0.05, next.durationSec)),
		};
		setFx(clamped);
		try {
			globalThis.localStorage?.setItem(storageKey, JSON.stringify(clamped));
		} catch {
			// storage full/unavailable: the value still applies to this session.
		}
		const nextDoc = setCameraFxAt(document, targetSec, clamped);
		if (nextDoc === document) return;
		void saveDocument(nextDoc, { history: true });
	};

	const toggle = (visible: boolean, timeSec: number) => {
		const next = setCameraVisibleAt(document, timeSec, visible, fx);
		if (next === document) return;
		// The new mark is what the controls should now edit — snapped, so a follow-up tweak
		// edits THIS mark rather than the run before it.
		setSelectedSec(snapCameraMarkSec(next, timeSec));
		void saveDocument(next, { history: true });
	};

	const effectLabel = (effect: CameraFxEffect) => t(`cameraMark.effects.${effect}`);
	const easingLabel = (easing: CameraFxEasing) => t(`cameraMark.easings.${easing}`);

	return (
		<div className={styles.strip} data-testid="camera-visibility-strip">
			<div className={styles.head}>
				<span className={styles.title}>{t("cameraMark.title")}</span>
				<span className={`${styles.now}${visibleNow ? "" : ` ${styles.nowHidden}`}`}>
					{visibleNow ? t("cameraMark.nowShown") : t("cameraMark.nowHidden")}
				</span>
				<div className={styles.actions}>
					<button
						type="button"
						className={styles.action}
						title={t("cameraMark.addShow")}
						aria-label={t("cameraMark.addShow")}
						onClick={() => toggle(true, currentTimeSec)}
					>
						<Eye size={13} aria-hidden />
						<span>{t("cameraMark.show")}</span>
					</button>
					<button
						type="button"
						className={`${styles.action} ${styles.actionHide}`}
						title={t("cameraMark.addHide")}
						aria-label={t("cameraMark.addHide")}
						onClick={() => toggle(false, currentTimeSec)}
					>
						<EyeOff size={13} aria-hidden />
						<span>{t("cameraMark.hide")}</span>
					</button>
				</div>
			</div>

			<div className={styles.effects}>
				<span className={styles.durationLabel}>{t("cameraMark.effect")}</span>
				<div className={styles.chips}>
					{CAMERA_FX_EFFECTS.map((effect) => (
						<button
							key={effect}
							type="button"
							className={`${styles.chip}${fx.effect === effect ? ` ${styles.chipOn}` : ""}`}
							aria-pressed={fx.effect === effect}
							title={t(`cameraMark.effectHints.${effect}`)}
							onClick={() => applyFx({ ...fx, effect })}
						>
							{effectLabel(effect)}
						</button>
					))}
				</div>
			</div>

			<div className={styles.effects}>
				<span className={styles.durationLabel}>{t("cameraMark.easing")}</span>
				<div className={styles.chips}>
					{CAMERA_FX_EASINGS.map((easing) => (
						<button
							key={easing}
							type="button"
							className={`${styles.chip}${fx.easing === easing ? ` ${styles.chipOn}` : ""}`}
							aria-pressed={fx.easing === easing}
							onClick={() => applyFx({ ...fx, easing })}
						>
							{easingLabel(easing)}
						</button>
					))}
				</div>
			</div>

			<div className={styles.duration}>
				<span className={styles.durationLabel}>{t("cameraMark.transition")}</span>
				<input
					className={styles.slider}
					type="range"
					min={0.05}
					max={2}
					step={0.05}
					value={fx.durationSec}
					aria-label={t("cameraMark.transition")}
					onChange={(e) => applyFx({ ...fx, durationSec: Number(e.target.value) })}
				/>
				<span className={styles.durationValue}>{fx.durationSec.toFixed(2)}s</span>
				<div className={styles.presets}>
					{[0.15, 0.35, 0.6, 1.2].map((sec) => (
						<button
							key={sec}
							type="button"
							className={`${styles.preset}${Math.abs(fx.durationSec - sec) < 0.001 ? ` ${styles.presetOn}` : ""}`}
							onClick={() => applyFx({ ...fx, durationSec: sec })}
						>
							{sec.toFixed(2)}s
						</button>
					))}
				</div>
			</div>

			{fx.effect === "pop" ? (
				<div className={styles.duration}>
					<span className={styles.durationLabel}>{t("cameraMark.amount")}</span>
					<input
						className={styles.slider}
						type="range"
						min={0}
						max={1}
						step={0.05}
						value={fx.amount}
						aria-label={t("cameraMark.amount")}
						onChange={(e) => applyFx({ ...fx, amount: Number(e.target.value) })}
					/>
					<span className={styles.durationValue}>{Math.round(fx.amount * 100)}%</span>
				</div>
			) : null}

			{marks.length > 0 ? (
				<div className={styles.marks}>
					{marks.map((mark) => {
						const isSel = selectedSec !== null && Math.abs(selectedSec - mark.timeSec) < 0.001;
						return (
							<button
								key={`${mark.timeSec}-${mark.visible ? "on" : "off"}`}
								type="button"
								className={`${styles.mark}${mark.visible ? "" : ` ${styles.markHidden}`}`}
								aria-pressed={isSel}
								style={isSel ? { outline: "2px solid var(--accent)", outlineOffset: 1 } : undefined}
								onClick={() => {
									setSelectedSec(mark.timeSec);
									setCurrentTime(mark.timeSec);
								}}
								title={t("cameraMark.jump", { time: formatSec(mark.timeSec) })}
							>
								{mark.visible ? <Eye size={12} aria-hidden /> : <EyeOff size={12} aria-hidden />}
								<span>{formatSec(mark.timeSec)}</span>
								<span>{mark.visible ? t("cameraMark.shown") : t("cameraMark.hidden")}</span>
							</button>
						);
					})}
				</div>
			) : (
				<div className={styles.empty}>{t("cameraMark.empty")}</div>
			)}
		</div>
	);
}
