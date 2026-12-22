import {
	BookmarkPlus,
	Camera,
	CameraOff,
	Play,
	RotateCcw,
	Scissors,
	TimerReset,
	Trash2,
	X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { toFileUrl } from "@/components/video-editor/projectPersistence";
import { useScopedT } from "@/contexts/I18nContext";
import { createId } from "@/lib/ai-edition/document/ids";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { useSequentialTimelineOps } from "@/lib/ai-edition/store/useSequentialTimelineOps";
import {
	cameraVisibleAt,
	DEFAULT_CAMERA_FX,
	setCameraVisibleAt,
	showsCameraOnPage,
} from "@/lib/ai-edition/timeline/cameraVisibility";
import { mergeCloseCuts } from "@/lib/ai-edition/timeline/cut-breath";
import { formatSec } from "@/lib/ai-edition/timeline/format";
import {
	trimAppliesToClip,
	ventilateTimelineSpanToTrims,
} from "@/lib/ai-edition/timeline/trim-mapping";
import {
	type FacetRequest,
	subscribeFacetRequest,
	takePendingFacetRequest,
} from "@/lib/ai-edition/ui/facetRequest";
import { requestPagePlay } from "@/lib/ai-edition/ui/pagePlayback";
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
	const document = useProjectStore((s) => s.document);
	const saveDocument = useProjectStore((s) => s.saveDocument);
	const { enqueue: enqueueTimelineWrite } = useSequentialTimelineOps({
		fallbackDocument: document,
		saveDocument,
	});
	/** 录制中按下的「重来这一页」：讲废的段落。 */
	const retakes = file?.retakes ?? [];
	/** 录制中暂停过的区间。 */
	const pauses = file?.pauses ?? [];

	/**
	 * 源时间 → 时间线时间。
	 *
	 * sidecar 里的秒是「录制自己的时钟」，一旦片子里夹了别的东西或裁过片头，两者就不等。
	 * 落在剪辑外面的（那段素材被删了）直接跳过：没有片子可剪，不该顺手剪邻段。
	 */
	const mapSourceToTimeline = useCallback(
		(srcSec: number): number | null => {
			const clips = document?.timeline.clips ?? [];
			for (const clip of clips) {
				const sourceEnd = clip.sourceEndSec ?? clip.sourceStartSec;
				if (srcSec >= clip.sourceStartSec - 0.01 && srcSec <= sourceEnd + 0.01) {
					return clip.timelineStartSec + (srcSec - clip.sourceStartSec);
				}
			}
			return null;
		},
		[document],
	);

	/** 把一组「时间线区间」一次性剪掉（走和转录面板同一个 func，同一个保存队列）。 */
	const cutSpans = useCallback(
		(spans: Array<{ startSec: number; endSec: number }>, reason: string) => {
			void enqueueTimelineWrite(async () => {
				const doc = useProjectStore.getState().document;
				if (!doc) return;
				const rows: Array<{
					id: string;
					assetId: string;
					clipId: string;
					startSec: number;
					endSec: number;
					reason: string;
					origin: "user";
				}> = [];
				for (const span of spans) {
					if (span.endSec - span.startSec < 0.05) continue;
					const ranges = ventilateTimelineSpanToTrims(
						span.startSec,
						span.endSec,
						doc.timeline.clips,
					);
					for (const range of ranges) {
						const merged = mergeCloseCuts(
							{ startSec: range.sourceStartSec, endSec: range.sourceEndSec },
							doc.timeline.trimRanges.filter((t) =>
								trimAppliesToClip(t, { id: range.clipId, assetId: range.assetId }),
							),
							doc.assets.find((a) => a.id === range.assetId)?.video?.fps,
						);
						rows.push({
							id: createId("trim"),
							assetId: range.assetId,
							clipId: range.clipId,
							startSec: merged.startSec,
							endSec: merged.endSec,
							reason,
							origin: "user" as const,
						});
					}
				}
				if (rows.length === 0) {
					toast.error("这几段已经不在片子里了");
					return;
				}
				await saveDocument(
					{
						...doc,
						timeline: { ...doc.timeline, trimRanges: [...doc.timeline.trimRanges, ...rows] },
					},
					{ history: true },
				);
			});
		},
		[enqueueTimelineWrite, saveDocument],
	);

	/** 剪掉全部重录段：只留最后讲的那一遍。 */
	const cutRetakes = () => {
		const spans = retakes
			.map((span) => {
				const startSec = mapSourceToTimeline(span.fromMs / 1000);
				const endSec = mapSourceToTimeline(span.atMs / 1000);
				return startSec === null || endSec === null ? null : { startSec, endSec };
			})
			.filter((span): span is { startSec: number; endSec: number } => span !== null);
		if (spans.length === 0) {
			toast.error("重录段已经不在片子里了");
			return;
		}
		cutSpans(spans, `剪掉 ${spans.length} 段重录`);
		toast.success(`剪掉 ${spans.length} 段重录`, { description: "只留最后一遍，撤销可回退" });
	};

	/** 收紧停顿：每段只留 0.2 秒换气，剩下的时间剪掉。 */
	const tightenPauses = () => {
		const spans = pauses
			.map((span) => {
				const startSec = mapSourceToTimeline(span.fromMs / 1000 + 0.2);
				const endSec = mapSourceToTimeline(span.atMs / 1000);
				return startSec === null || endSec === null ? null : { startSec, endSec };
			})
			.filter((span): span is { startSec: number; endSec: number } => span !== null);
		if (spans.length === 0) {
			toast.error("没有可收紧的停顿");
			return;
		}
		cutSpans(spans, `收紧 ${spans.length} 处停顿`);
		toast.success(`收紧 ${spans.length} 处停顿`, { description: "每处留 0.2 秒换气" });
	};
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

	/**
	 * 这一页开头有没有人像。
	 *
	 * 布局切换是按片段算的，空文档/坏档里没有 clips 就没法算——那种工程本来也没有
	 * 分页可谈，按默认「有画面」处理，不让面板因为一个算不出来的值整块炸掉。
	 */
	const cameraShownOnPage = (sec: number) =>
		document?.timeline ? cameraVisibleAt(document, sec) : true;

	/**
	 * 这一页要不要显示摄像头人像。
	 *
	 * 摄像头的显隐本来就不是一个开关，而是时间轴上的布局切换（`no-webcam` 那段），
	 * 预览和导出共用同一份数据——所以这里不做第二个"页级开关"，而是**在这一页的头尾
	 * 各写一个布局切换**：从页首起按目标状态，到页尾再恢复成它原本的状态。
	 * 这样点一下的效果严格限制在这一页，下一页不会跟着被改。
	 */
	const togglePageCamera = async (page: { startSec: number; endSec: number }) => {
		if (!document?.timeline) return;
		const visibleNow = cameraShownOnPage(page.startSec);
		const target = !visibleNow;
		// 页尾之后原本是什么状态：从页首往后改之前先记下来，改完在页尾补一刀还原。
		const tailVisible = cameraShownOnPage(page.endSec);
		let next = setCameraVisibleAt(document, page.startSec, target, DEFAULT_CAMERA_FX);
		if (next === document) return;
		if (tailVisible !== target) {
			next = setCameraVisibleAt(next, page.endSec, tailVisible, DEFAULT_CAMERA_FX);
		}
		await saveDocument(next, { history: true });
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
			{/* 录制里按下的「重来」与暂停：录的时候只记时间，这里给一键剪的入口。
			    放在页表之前——先处理讲废的段落，再看页目录，顺序就是老师回头整理的顺序。 */}
			{retakes.length > 0 || pauses.length > 0 ? (
				<div className={styles.cuts} data-testid="slide-cuts">
					{retakes.length > 0 ? (
						<div className={styles.cutRow}>
							<Scissors size={12} aria-hidden />
							<span className={styles.cutText}>
								重录 {retakes.length} 段 · 共{" "}
								{formatSec(
									retakes.reduce((sum, span) => sum + Math.max(0, span.atMs - span.fromMs), 0) /
										1000,
								)}
							</span>
							<button type="button" className={styles.cutBtn} onClick={cutRetakes}>
								剪掉重录段
							</button>
						</div>
					) : null}
					{pauses.length > 0 ? (
						<div className={styles.cutRow}>
							<TimerReset size={12} aria-hidden />
							<span className={styles.cutText}>
								暂停 {pauses.length} 次 · 共{" "}
								{formatSec(
									pauses.reduce((sum, span) => sum + Math.max(0, span.atMs - span.fromMs), 0) /
										1000,
								)}
							</span>
							<button type="button" className={styles.cutBtn} onClick={tightenPauses}>
								收紧停顿
							</button>
						</div>
					) : null}
				</div>
			) : null}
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
						// 只有这一页本身有人像才挂摄像头图标：整段没开摄像头的页，图标放上去
						// 也无事可做，只是噪音（见 showsCameraOnPage）。
						const hasPerson = showsCameraOnPage(document, page.startSec, page.endSec);
						const personShown = hasPerson && cameraShownOnPage(page.startSec);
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
								{/* 这一页要不要露人像：摄像头图标亮着=这一页有画面，灰=这一页只有屏幕。
								    点一下就在页首/页尾各写一个布局切换，只影响这一页（见 togglePageCamera）。
								    这一页本来就没有人像的，整个图标不画（见 showsCameraOnPage）。 */}
								{hasPerson ? (
									<button
										type="button"
										className={[styles.camera, personShown ? styles.cameraOn : styles.cameraOff]
											.filter(Boolean)
											.join(" ")}
										data-testid="slide-page-camera"
										title={personShown ? t("slidePage.cameraOnTip") : t("slidePage.cameraOffTip")}
										aria-label={personShown ? t("slidePage.cameraOn") : t("slidePage.cameraOff")}
										aria-pressed={personShown}
										onClick={(event) => {
											event.stopPropagation();
											void togglePageCamera(page);
										}}
									>
										{personShown ? (
											<Camera size={12} aria-hidden />
										) : (
											<CameraOff size={12} aria-hidden />
										)}
									</button>
								) : null}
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
