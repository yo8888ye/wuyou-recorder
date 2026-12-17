import { BookmarkPlus, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import { useShortcuts } from "@/contexts/ShortcutsContext";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { formatSec } from "@/lib/ai-edition/timeline/format";
import { requestFacet } from "@/lib/ai-edition/ui/facetRequest";
import { formatBinding } from "@/lib/shortcuts";
import { slidePageAt } from "@/lib/slides/slideMarks";
import { useSlideMarks } from "@/lib/slides/useSlideMarks";
import styles from "./SlidePages.module.css";

/**
 * 时间线上的一行「第几页」。
 *
 * 一条录屏到底，所以这里画的不是剪辑块，而是页段：第 3 页从 02:31 演到 03:05，点一下跳过去。
 * 页段只有宽度够的时候才写字，窄了就只剩一个小块——一节课几十页时挤成一排字反而读不出来。
 *
 * 三种操作都落在这条轨道上，不必先跑到右边的分页面板：
 * - **点页段**：跳到这一页开头，同时把右侧面板切到「PPT 分页」并滚到这一页的行（那一页会闪一下）；
 * - **右键页段**：菜单里「重录这一页」「删掉这一页」，和页目录里的两个按钮是同一套动作；
 * - **鼠标停在轨道上**：播放头位置浮出一个「记一页」，按一下就把播放头这一刻记成一页。
 *
 * 没有分页时这一行**仍然出现**（只要这条录制有视频），写「未记录」并给一个「记一页」：
 * 2.9.x 里它整行消失，老师看着时间线只会以为软件根本没认 PPT，连补页的入口都找不到。
 */
export function SlidePageLane({ total, pxPerSec }: { total: number; pxPerSec: number }) {
	const t = useScopedT("timeline");
	const currentTimeSec = useProjectStore((s) => s.currentTimeSec);
	const setCurrentTime = useProjectStore((s) => s.setCurrentTime);
	const { videoPath, pages, addMarkAt, removeMarkAt } = useSlideMarks();
	// 「记一页」的键在快捷键设置里可改，所以提示上写的是当前绑定，不是写死的 G。
	const { shortcuts, isMac } = useShortcuts();
	const markKey = formatBinding(shortcuts.addSlidePage, isMac);
	const [menu, setMenu] = useState<{ x: number; y: number; startSec: number } | null>(null);
	const [hovering, setHovering] = useState(false);
	const menuRef = useRef<HTMLDivElement | null>(null);

	const closeMenu = useCallback(() => setMenu(null), []);

	// 菜单开着时：点别处、Esc、滚时间轴都会关掉它，避免一个浮层挂在原地。
	useEffect(() => {
		if (!menu) return;
		const onDown = (event: PointerEvent) => {
			if (menuRef.current?.contains(event.target as Node)) return;
			closeMenu();
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") closeMenu();
		};
		window.addEventListener("pointerdown", onDown, true);
		window.addEventListener("keydown", onKey, true);
		return () => {
			window.removeEventListener("pointerdown", onDown, true);
			window.removeEventListener("keydown", onKey, true);
		};
	}, [menu, closeMenu]);

	// 没有视频（空工程）就没什么可分的页；但**有视频没分页**要出现，见文件头。
	if (!videoPath || total <= 0) return null;
	const active = slidePageAt(pages, currentTimeSec);

	if (pages.length === 0) {
		return (
			<div
				className={styles.lane}
				data-testid="slide-page-lane-empty"
				title={t("slidePage.emptyHint")}
			>
				<span className={styles.laneEmpty}>
					{t("slidePage.empty")}
					<button
						type="button"
						className={styles.laneAdd}
						onPointerDown={(event) => event.stopPropagation()}
						onClick={(event) => {
							event.stopPropagation();
							void addMarkAt(currentTimeSec);
						}}
					>
						<BookmarkPlus size={11} aria-hidden />
						{t("slidePage.addHere")}
					</button>
				</span>
			</div>
		);
	}

	return (
		<div
			className={styles.lane}
			role="group"
			aria-label={t("slidePage.lane")}
			data-testid="slide-page-lane"
			title={t("slidePage.laneTip")}
			onPointerEnter={() => setHovering(true)}
			onPointerLeave={() => setHovering(false)}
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
						style={{
							left: `${(page.startSec / total) * 100}%`,
							width: `${widthPct}%`,
							// 正在讲的那一页放宽：页段即导航，当前页必须先被看见，其余页段仍按真实跨度排。
							...(active && active.startSec === page.startSec ? { minWidth: 92, zIndex: 2 } : null),
						}}
						title={[`${label} · ${span}`, page.notes ?? "", t("slidePage.segmentHint")]
							.filter(Boolean)
							.join("\n")}
						aria-label={`${label} · ${span}`}
						data-testid={`slide-page-segment-${page.index}`}
						onPointerDown={(event) => event.stopPropagation()}
						onClick={(event) => {
							event.stopPropagation();
							setCurrentTime(page.startSec);
							// 同一个手势里把这一页摆到眼前：点时间轴十有八九是想看看这一页怎么录的。
							requestFacet({
								facet: "slides",
								pageStartSec: page.startSec,
							});
						}}
						onContextMenu={(event) => {
							event.preventDefault();
							event.stopPropagation();
							setCurrentTime(page.startSec);
							setMenu({ x: event.clientX, y: event.clientY, startSec: page.startSec });
						}}
					>
						<span>{active && active.startSec === page.startSec ? label : page.index}</span>
						{wideEnough ? <span>{span}</span> : null}
					</button>
				);
			})}
			{/* 悬停才浮出来的「记一页」：位置跟着播放头走，点下去落点就在播放头这一刻。
			    放在轨道里而不是工具栏里，因为「记一页」要的是时间点，不是面板开关。 */}
			{hovering && !menu ? (
				<button
					type="button"
					className={styles.laneAddAt}
					style={{ left: `${(currentTimeSec / total) * 100}%` }}
					title={t("slidePage.addHereHint")}
					data-testid="slide-page-lane-add"
					onPointerDown={(event) => event.stopPropagation()}
					onClick={(event) => {
						event.stopPropagation();
						void addMarkAt(currentTimeSec);
					}}
				>
					<BookmarkPlus size={11} aria-hidden />
					<span>{`${t("slidePage.markNow")} · ${markKey}`}</span>
				</button>
			) : null}
			{hovering && !menu ? (
				<span className={styles.laneHint} aria-hidden>
					{t("slidePage.segmentHint")}
				</span>
			) : null}
			{menu ? (
				<div
					ref={menuRef}
					className={styles.menu}
					style={{ left: menu.x, top: menu.y }}
					role="menu"
					data-testid="slide-page-lane-menu"
				>
					<button
						type="button"
						role="menuitem"
						className={styles.menuItem}
						onClick={() => {
							const startSec = menu.startSec;
							closeMenu();
							// 挂号重录交给分页面板：它已经管着「等你重录第 N 页」的横幅和 toast，
							// 这里只负责把意图递过去，免得两处各记一份。
							requestFacet({ facet: "slides", pageStartSec: startSec, arm: true });
						}}
					>
						<RotateCcw size={12} aria-hidden />
						{t("slidePage.retake")}
					</button>
					<button
						type="button"
						role="menuitem"
						className={`${styles.menuItem} ${styles.menuDanger}`}
						data-testid="slide-page-lane-delete"
						title={t("slidePage.deleteHint")}
						onClick={() => {
							const startSec = menu.startSec;
							closeMenu();
							void removeMarkAt(startSec);
						}}
					>
						<Trash2 size={12} aria-hidden />
						{t("slidePage.delete")}
					</button>
				</div>
			) : null}
		</div>
	);
}
