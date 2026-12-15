import { useEffect, useState } from "react";
import type { SlideShowState } from "@/lib/slides/slideShow";
import styles from "./SlideShowBadge.module.css";

/**
 * 录制时显示正在放映的 PPT 页码。数据来自主进程的 COM 监视（见 electron/slides）：
 * 只要 PowerPoint / WPS 在放映就会亮起，退出放映就消失。
 *
 * 只显示，不占地方也不打断翻页：老师不用为了「告诉我第几页」多点一下。
 * 手动打页的入口放在时间线上（下一版），因为那才是能看到页段的地方。
 */
export function SlideShowBadge() {
	const [state, setState] = useState<SlideShowState | null>(null);

	useEffect(() => {
		let alive = true;
		void window.electronAPI
			?.slidesProbe?.()
			.then((probe) => {
				if (alive) setState(probe);
			})
			.catch(() => undefined);
		const unsubscribe = window.electronAPI?.onSlidesEvent?.((event) => {
			if (alive) setState(event.state);
		});
		return () => {
			alive = false;
			unsubscribe?.();
		};
	}, []);

	if (!state?.present || !state.total) return null;
	const page = state.index ?? 1;
	const wording = `${state.app === "wps" ? "WPS" : "PPT"} ${page}/${state.total}`;

	return (
		<div className={styles.badge} title={state.notes ? `${wording} · ${state.notes}` : wording}>
			<span className={styles.dot} aria-hidden="true" />
			<span className={styles.text}>{wording}</span>
		</div>
	);
}
