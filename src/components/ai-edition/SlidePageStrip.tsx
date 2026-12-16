import { BookmarkPlus, Play, RotateCcw, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { toFileUrl } from "@/components/video-editor/projectPersistence";
import { useScopedT } from "@/contexts/I18nContext";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { formatSec } from "@/lib/ai-edition/timeline/format";
import { requestPagePlay } from "@/lib/ai-edition/ui/pagePlayback";
import {
	type FacetRequest,
	subscribeFacetRequest,
	takePendingFacetRequest,
} from "@/lib/ai-edition/ui/facetRequest";
import { slidePageAt } from "@/lib/slides/slideMarks";
import { useSlideMarks } from "@/lib/slides/useSlideMarks";
import styles from "./v4/SlidePages.module.css";

/**
 * 转录面板里的页目录：第 1 页 00:00、第 2 页 02:31……
 *
 * 和摄像头条一样，它属于「时间」而不是「文字」，所以转录还没出来时就该在；
 * 而且**没有分页也要在**——老师找不到这个入口，就会以为软件根本没认 PPT
 * （2.9.x 的界面正是这样：COM 没接上时整块消失，只剩一条空时间线）。
 * 所以只要这条录制有视频，这一块就出现；空的就写清楚为什么空、怎么补。
 *
 * 每行左边是这一页的画面（视频自己的帧，`#t=` 定位，不另存缩略图：一拷视频就跟着走），
 * 点一条跳到那一页的开头；`在这里记一页` 是 COM 被策略禁掉时的退路——
 * 老师本来就是按自己的翻页拍子讲课，手按一下，落点和自动记的完全一样。
 *
 * 右边的两个小按钮：`重录` 是「只重讲这一页」——点一下挂号，去录制条上录这一页，
 * 讲完按停，回来这条 take 会换进原来那一页的位置（片长不变，后面的剪辑和页标记都不动）；
 * `删除` 只删这条页标记，页段由相邻标记算出来，删掉就等于这一页不存在，画面一帧不动。
 */
export function SlidePageStrip() {
	const t = useScopedT("timeline");
	const currentTimeSec = useProjectStore((s) => s.currentTimeSec);
	const setCurrentTime = useProjectStore((s) => s.setCurrentTime);
	const projectId = useProjectStore((s) => s.document?.project.id ?? null);
	const { videoPath, file, pages, addMarkAt, removeMarkAt } = useSlideMarks();
	const [armedPage, setArmedPage] = useState<number | null>(null);
	// 时间轴上点了页段，会 request 到「PPT 分页」并带上页起点：这里滚到那一行、闪一下。
	// 那一行原本可能滚动区外面，不滚过去等于什么都没发生。
	const rowRefs = useRef(new Map<number, HTMLDivElement>());
	const [flashStartSec, setFlashStartSec] = useState<number | null>(null);
	const active = slidePageAt(pages, currentTimeSec);
	const total = file?.total || pages.reduce((max, page) => Math.max(max, page.total), 0);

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

	// 时间轴上「点页段」/「右键重录」在这里落地：定位 + 必要的挂号。
	// 依赖里带 pages 与 arm，是因为请求发出的时刻列表可能已经变了（刚删过一页）。
	useEffect(() => {
		const apply = (request: FacetRequest) => {
			if (request.facet !== "slides" || request.pageStartSec == null) return false;
			const page = pages.find(
				(candidate) => Math.abs(candidate.startSec - (request.pageStartSec ?? 0)) < 0.01,
			);
			if (!page) return false;
			setFlashStartSec(page.startSec);
			rowRefs.current.get(page.startSec)?.scrollIntoView({ block: "nearest" });
			if (request.arm) void arm(page.index, page.startSec, page.endSec);
			window.setTimeout(() => setFlashStartSec(null), 1600);
			return true;
		};
		const unsubscribe = subscribeFacetRequest(apply);
		// 面板原来收着：广播发生在它挂载之前，没人接。这里把那条请求补做一遍。
		const missed = takePendingFacetRequest("slides");
		if (missed) apply(missed);
		return unsubscribe;
	}, [pages, arm]);

	// 没有视频（空工程）就没什么可分的页：这时整块不出现是对的。
	// 放在所有 hook 之后：下面的 effect 订阅了时间轴的请求，提前 return 会让它有时不注册。
	if (!videoPath) return null;

	return (
		<div className={styles.strip} data-testid="slide-page-strip">
			<div className={styles.stripHead}>
				{/* 面板头已经写着「PPT 分页」，这里只报数，不再重复一遍标题。 */}
				<span>{pages.length > 0 ? t("slidePage.total", { total }) : ""}</span>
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
			{/* 一屏之内说完这页目录能干什么：点行跳页、↻ 重录、🗑 只删标记。 */}
			<p className={styles.stripTip}>{t("slidePage.paneTip")}</p>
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
			{pages.length === 0 ? (
				<div className={styles.empty} data-testid="slide-page-empty">
					<p className={styles.emptyTitle}>{t("slidePage.empty")}</p>
					<p className={styles.emptyHint}>{t("slidePage.emptyHint")}</p>
				</div>
			) : (
				<div className={styles.pages}>
					{pages.map((page) => {
						const isActive = active?.startSec === page.startSec;
						return (
							<div
								key={`${page.index}-${page.startSec}`}
								ref={(node) => {
									if (node) rowRefs.current.set(page.startSec, node);
									else rowRefs.current.delete(page.startSec);
								}}
								className={[
									styles.pageRow,
									isActive ? styles.pageRowActive : "",
									flashStartSec === page.startSec ? styles.pageRowFlash : "",
								]
									.filter(Boolean)
									.join(" ")}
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
								{/* 这一页的画面：就是这条视频自己的帧，不另存图片，视频一拷就跟着走。
								    悬停时浮出一个播放键：只演这一页，到页尾自己停——判重录对不对，靠看这一段。 */}
								<span className={styles.thumbWrap}>
									<video
										className={styles.thumb}
										src={`${toFileUrl(videoPath)}#t=${page.startSec.toFixed(2)}`}
										preload="metadata"
										muted
										playsInline
										aria-hidden
									/>
									<button
										type="button"
										className={styles.thumbPlay}
										data-testid="slide-page-play"
										title={t("slidePage.playPage")}
										aria-label={`${t("slidePage.playPage")} · ${t("slidePage.page", { index: page.index })}`}
										onClick={(event) => {
											event.stopPropagation();
											requestPagePlay({ startSec: page.startSec, endSec: page.endSec });
										}}
									>
										<Play size={12} aria-hidden />
									</button>
								</span>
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
									title={`${t("slidePage.retake")} · ${t("slidePage.retakeHint")}`}
									aria-label={t("slidePage.retake")}
									onClick={(event) => {
										event.stopPropagation();
										void arm(page.index, page.startSec, page.endSec);
									}}
								>
									<RotateCcw size={12} aria-hidden />
								</button>
								<button
									type="button"
									className={styles.remove}
									data-testid="slide-page-remove"
									title={`${t("slidePage.delete")} · ${t("slidePage.deleteHint")}`}
									aria-label={t("slidePage.delete")}
									onClick={(event) => {
										event.stopPropagation();
										void removeMarkAt(page.startSec);
									}}
								>
									<Trash2 size={12} aria-hidden />
								</button>
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}
