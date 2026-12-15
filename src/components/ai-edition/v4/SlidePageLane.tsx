import { useScopedT } from "@/contexts/I18nContext";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { formatSec } from "@/lib/ai-edition/timeline/format";
import { slidePageAt } from "@/lib/slides/slideMarks";
import { useSlideMarks } from "@/lib/slides/useSlideMarks";
import styles from "./SlidePages.module.css";

/**
 * 时间线上的一行「第几页」。
 *
 * 一条录屏到底，所以这里画的不是剪辑块，而是页段：第 3 页从 02:31 演到 03:05，点一下跳过去。
 * 页段只有宽度够的时候才写字，窄了就只剩一个小块——一节课几十页时挤成一排字反而读不出来。
 */
export function SlidePageLane({ total, pxPerSec }: { total: number; pxPerSec: number }) {
	const t = useScopedT("timeline");
	const currentTimeSec = useProjectStore((s) => s.currentTimeSec);
	const setCurrentTime = useProjectStore((s) => s.setCurrentTime);
	const { pages } = useSlideMarks();
	if (total <= 0 || pages.length === 0) return null;
	const active = slidePageAt(pages, currentTimeSec);

	return (
		<div
			className={styles.lane}
			role="group"
			aria-label={t("slidePage.lane")}
			data-testid="slide-page-lane"
		>
			{pages.map((page) => {
				const widthPct = Math.max(0, ((page.endSec - page.startSec) / total) * 100);
				const label = t("slidePage.page", { index: page.index });
				const span = `${formatSec(page.startSec)} – ${formatSec(page.endSec)}`;
				const wideEnough = (page.endSec - page.startSec) * pxPerSec > 56;
				return (
					<button
						key={`${page.index}-${page.startSec}`}
						type="button"
						className={[
							styles.segment,
							active && active.startSec === page.startSec ? styles.active : "",
							page.manual ? styles.manual : "",
						]
							.filter(Boolean)
							.join(" ")}
						style={{ left: `${(page.startSec / total) * 100}%`, width: `${widthPct}%` }}
						title={`${label} · ${span}${page.notes ? `\n${page.notes}` : ""}`}
						aria-label={`${label} · ${span}`}
						onPointerDown={(event) => event.stopPropagation()}
						onClick={(event) => {
							event.stopPropagation();
							setCurrentTime(page.startSec);
						}}
					>
						<span>{page.index}</span>
						{wideEnough ? <span>{span}</span> : null}
					</button>
				);
			})}
		</div>
	);
}
