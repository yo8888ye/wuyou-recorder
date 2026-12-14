import { Eye, EyeOff } from "lucide-react";
import { useScopedT } from "@/contexts/I18nContext";
import { formatSec } from "@/lib/ai-edition/timeline/format";
import styles from "./CameraVisibility.module.css";

type CameraLaneProps = {
	tl: {
		cameraVisibilitySegments: Array<{
			startSec: number;
			endSec: number;
			visible: boolean;
			ids: string[];
		}>;
		setCameraVisibleAt: (visible: boolean, timeSec?: number) => Promise<void>;
		setCurrentTime: (sec: number) => void;
	};
	total: number;
	pxPerSec: number;
};

/**
 * One row that marks where the recorded camera frame shows and where it is hidden.
 * Clicking a mark flips it at its start, which is how "hide from here" is authored
 * from the timeline without a dialog — the transcript strip has the explicit
 * show/hide buttons for people who think in words rather than in bars.
 */
export function CameraVisibilityLane({ tl, total, pxPerSec }: CameraLaneProps) {
	const t = useScopedT("timeline");
	const segments = tl.cameraVisibilitySegments;
	if (segments.length === 0) return null;
	return (
		<div
			className={styles.lane}
			role="group"
			aria-label={t("cameraLane.title")}
			data-testid="camera-visibility-lane"
		>
			{segments.map((segment) => {
				const widthPct = total > 0 ? ((segment.endSec - segment.startSec) / total) * 100 : 0;
				const label = segment.visible ? t("cameraLane.show") : t("cameraLane.hide");
				return (
					<button
						key={`${segment.startSec}-${segment.ids[0]}`}
						type="button"
						className={`${styles.segment}${segment.visible ? "" : ` ${styles.hidden}`}`}
						style={{ left: `${(segment.startSec / total) * 100}%`, width: `${widthPct}%` }}
						aria-label={`${label} · ${formatSec(segment.startSec)} – ${formatSec(segment.endSec)}`}
						title={`${label} · ${formatSec(segment.startSec)} – ${formatSec(segment.endSec)}（点一下切换）`}
						onPointerDown={(e) => e.stopPropagation()}
						onClick={(e) => {
							e.stopPropagation();
							tl.setCurrentTime(segment.startSec);
							void tl.setCameraVisibleAt(!segment.visible, segment.startSec);
						}}
					>
						{segment.visible ? <Eye size={12} aria-hidden /> : <EyeOff size={12} aria-hidden />}
						{(segment.endSec - segment.startSec) * pxPerSec > 92 ? <span>{label}</span> : null}
					</button>
				);
			})}
		</div>
	);
}
