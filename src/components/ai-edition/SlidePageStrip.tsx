import { BookmarkPlus } from "lucide-react";
import { useScopedT } from "@/contexts/I18nContext";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { formatSec } from "@/lib/ai-edition/timeline/format";
import { slidePageAt } from "@/lib/slides/slideMarks";
import { useSlideMarks } from "@/lib/slides/useSlideMarks";
import styles from "./v4/SlidePages.module.css";

/**
 * 转录面板里的页目录：第 1 页 00:00、第 2 页 02:31……
 *
 * 和摄像头条一样，它属于「时间」而不是「文字」，所以转录还没出来时就该在。
 * 点一条跳到那一页的开头；`在这里记一页` 是 COM 被策略禁掉时的退路——
 * 老师本来就是按自己的翻页拍子讲课，手按一下，落点和自动记的完全一样。
 */
export function SlidePageStrip() {
	const t = useScopedT("timeline");
	const currentTimeSec = useProjectStore((s) => s.currentTimeSec);
	const setCurrentTime = useProjectStore((s) => s.setCurrentTime);
	const { file, pages, addMarkAt } = useSlideMarks();
	if (!file || pages.length === 0) return null;
	const active = slidePageAt(pages, currentTimeSec);
	const total = file.total || pages.reduce((max, page) => Math.max(max, page.total), 0);

	return (
		<div className={styles.strip} data-testid="slide-page-strip">
			<div className={styles.stripHead}>
				<span>
					{t("slidePage.title")} · {t("slidePage.total", { total })}
				</span>
				<button
					type="button"
					className={styles.addButton}
					title={t("slidePage.addHereHint")}
					onClick={() => void addMarkAt(currentTimeSec)}
				>
					<BookmarkPlus size={12} aria-hidden />
					<span>{t("slidePage.addHere")}</span>
				</button>
			</div>
			<div className={styles.pages}>
				{pages.map((page) => {
					const isActive = active?.startSec === page.startSec;
					return (
						<button
							key={`${page.index}-${page.startSec}`}
							type="button"
							className={`${styles.pageRow}${isActive ? ` ${styles.pageRowActive}` : ""}`}
							onClick={() => setCurrentTime(page.startSec)}
							title={page.notes ?? page.title ?? t("slidePage.page", { index: page.index })}
						>
							<span className={styles.pageIndex}>
								{page.manual ? "＋" : ""}
								{page.index}
							</span>
							<span className={styles.pageTime}>{formatSec(page.startSec)}</span>
							<span className={styles.pageNote}>
								{page.notes ?? page.title ?? formatSec(page.endSec - page.startSec)}
							</span>
						</button>
					);
				})}
			</div>
		</div>
	);
}
