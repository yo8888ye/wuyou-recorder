import { Pause, Play } from "lucide-react";
import { memo, useMemo } from "react";
import { Tooltip } from "@/components/ui/tooltip";
import { useScopedT } from "@/contexts/I18nContext";
import { useShortcuts } from "@/contexts/ShortcutsContext";
import type { AxcutClip } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { resolvePlaybackSegments } from "@/lib/ai-edition/document/timeline";
import { formatSec } from "@/lib/ai-edition/timeline/format";
import { formatBinding } from "@/lib/shortcuts";
import styles from "./NewEditorShell.module.css";

interface TransportBarProps {
	playing: boolean;
	/** Live scrub position while a timeline drag is in flight; null = follow the store. */
	overrideTimeSec: number | null;
	clips: AxcutClip[];
	onTogglePlay: () => void;
}

// ponytail: lives in the timeline header now (not under the preview canvas)
// so the header row covers both timeline tools and playback in one line.
// No seek bar of its own: the ruler right below seeks, and ←/→ step a frame.
export const TransportBar = memo(function TransportBar({
	playing,
	overrideTimeSec,
	clips,
	onTogglePlay,
}: TransportBarProps) {
	const te = useScopedT("editor");
	const { shortcuts, isMac } = useShortcuts();
	// Same reason as PlayheadOverlay (see V4Timeline.tsx): the timecode is animated
	// during playback, so it subscribes to the playhead directly instead of forcing
	// V4Timeline — and the whole editor shell above it — to re-render once per frame
	// to hand it down as a prop.
	const storeTimeSec = useProjectStore((s) => s.currentTimeSec);
	const currentTimeSec = overrideTimeSec ?? storeTimeSec;
	const virtualDurationSec = clips.reduce(
		(acc, c) => acc + (c.timelineEndSec - c.timelineStartSec),
		0,
	);
	// ponytail: 标尺长度是原始几何——剪掉的区间以红色药丸留在原地，所以「总时长」在剪完之后
	// 看起来一点没变，用户会以为没剪。真正会变的是播放/导出的成片长度，这里把它顺手算出来
	// 显示在旁边：剪了几段、成片还剩多久，一眼可核对。
	const trimRanges = useProjectStore((s) => s.document?.timeline.trimRanges);
	const cutCount = trimRanges?.length ?? 0;
	const effectiveSec = useMemo(
		() =>
			resolvePlaybackSegments(clips, trimRanges ?? []).reduce(
				(acc, segment) => acc + (segment.timelineEndSec - segment.timelineStartSec),
				0,
			),
		[clips, trimRanges],
	);

	// The icon swaps, so the name swaps with it: an action button, not a toggle (no aria-pressed).
	const playLabel = playing ? te("transport.pause") : te("transport.play");

	return (
		<div className={styles.transport} role="toolbar" aria-label={te("transport.playbackControls")}>
			<Tooltip content={playLabel} shortcut={formatBinding(shortcuts.playPause, isMac)}>
				<button
					type="button"
					className={`${styles.tbtn} ${styles.play}`}
					aria-label={playLabel}
					data-playing={playing}
					onClick={onTogglePlay}
				>
					{playing ? (
						<Pause size={16} fill="currentColor" />
					) : (
						<Play size={16} fill="currentColor" />
					)}
				</button>
			</Tooltip>
			<span className={styles.time}>
				<span>{formatSec(currentTimeSec)}</span>
				<span className={styles.sep}>/</span>
				<span className={styles.total}>{formatSec(virtualDurationSec)}</span>
			</span>
			{cutCount > 0 ? (
				<span className={styles.cuts} data-testid="transport-cuts">
					已剪 {cutCount} 段 · 有效 {formatSec(effectiveSec)}
				</span>
			) : null}
		</div>
	);
});
