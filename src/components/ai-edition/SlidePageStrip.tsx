import { BookmarkPlus, RotateCcw, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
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
 *
 * 每行右边的 `重录` 是「只重讲这一页」：点一下挂号，去录制条上录这一页，讲完按停，
 * 回来这条 take 会换进原来那一页的位置（片长不变，后面的剪辑和页标记都不动）。
 */
export function SlidePageStrip() {
	const t = useScopedT("timeline");
	const currentTimeSec = useProjectStore((s) => s.currentTimeSec);
	const setCurrentTime = useProjectStore((s) => s.setCurrentTime);
	const projectId = useProjectStore((s) => s.document?.project.id ?? null);
	const { file, pages, addMarkAt } = useSlideMarks();
	const [armedPage, setArmedPage] = useState<number | null>(null);
	if (!file || pages.length === 0) return null;
	const active = slidePageAt(pages, currentTimeSec);
	const total = file.total || pages.reduce((max, page) => Math.max(max, page.total), 0);

	const arm = async (pageIndex: number, startSec: number, endSec: number) => {
		const api = globalThis.window?.electronAPI;
		if (!api?.armPageRetake || !projectId) return;
		const answer = await api.armPageRetake({ projectId, pageIndex, startSec, endSec });
		if (!answer.success) {
			toast.error(answer.error ?? t("slidePage.armCancel"));
			return;
		}
		setArmedPage(pageIndex);
		toast.info(t("slidePage.armed", { index: pageIndex }), {
			description: t("slidePage.retakeHint"),
			duration: 8000,
		});
	};

	const disarm = async () => {
		await globalThis.window?.electronAPI?.clearPageRetake?.();
		setArmedPage(null);
	};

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
			{armedPage !== null ? (
				<div className={styles.armed}>
					<RotateCcw size={12} aria-hidden />
					<span>{t("slidePage.armedPage", { index: armedPage })}</span>
					<button type="button" className={styles.armedCancel} onClick={() => void disarm()}>
						<X size={11} aria-hidden />
						{t("slidePage.armCancel")}
					</button>
				</div>
			) : null}
			<div className={styles.pages}>
				{pages.map((page) => {
					const isActive = active?.startSec === page.startSec;
					return (
						<div
							key={`${page.index}-${page.startSec}`}
							className={`${styles.pageRow}${isActive ? ` ${styles.pageRowActive}` : ""}`}
							role="button"
							tabIndex={0}
							onClick={() => setCurrentTime(page.startSec)}
							onKeyDown={(event) => {
								if (event.key === "Enter" || event.key === " ") {
									event.preventDefault();
									setCurrentTime(page.startSec);
								}
							}}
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
							<button
								type="button"
								className={styles.retake}
								title={t("slidePage.retake")}
								aria-label={t("slidePage.retake")}
								onClick={(event) => {
									event.stopPropagation();
									void arm(page.index, page.startSec, page.endSec);
								}}
							>
								<RotateCcw size={12} aria-hidden />
							</button>
						</div>
					);
				})}
			</div>
		</div>
	);
}
