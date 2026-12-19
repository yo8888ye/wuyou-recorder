import { BookmarkPlus, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import type { SlideShowState } from "@/lib/slides/slideShow";
import styles from "./SlideShowBadge.module.css";

/**
 * 录制时显示正在放映的 PPT 页码。数据来自主进程的 COM 监视（见 electron/slides）：
 * 只要 PowerPoint / WPS 在放映就会亮起，退出放映就消失。
 *
 * 只显示，不占地方也不打断翻页：老师不用为了「告诉我第几页」多点一下。
 *
 * **接不到放映时这里换成「记一页」**：2.9.x 里 COM 拿不到（WPS 精简版、
 * 企业禁自动化、放映不在同一个会话）就整块消失，老师录完只会得到一条没有分页的
 * 时间线，而且录制过程中没有任何补救办法。现在开录后按一下就把当前这页记进 take，
 * 落点和自动记的完全一样，停下来就写进 `<video>.slides.json`。
 */
export function SlideShowBadge({ recording = false }: { recording?: boolean }) {
	const t = useScopedT("timeline");
	const [state, setState] = useState<SlideShowState | null>(null);
	const [marked, setMarked] = useState(0);
	/** 本条录制里已经按过几次「重来本页」。 */
	const [retakes, setRetakes] = useState(0);
	/** 分页面板上挂号了「重录第 N 页」：录制期间一直挂着，录完由编辑器换掉那一页。 */
	const [armedRetakePage, setArmedRetakePage] = useState<number | null>(null);

	useEffect(() => {
		let alive = true;
		const probe = () => {
			void window.electronAPI
				?.slidesProbe?.()
				.then((answer) => {
					if (alive) setState(answer);
				})
				.catch(() => undefined);
		};
		probe();
		// 开录前也要会自己亮：老师通常是先按 F5 放映、再回来点录制，
		// 只在挂载时探一次的话，这段时间里徽章一直是空的，看起来就像「读不到页数」。
		const poll = setInterval(probe, 2000);
		const unsubscribe = window.electronAPI?.onSlidesEvent?.((event) => {
			if (alive) setState(event.state);
		});
		return () => {
			alive = false;
			clearInterval(poll);
			unsubscribe?.();
		};
	}, []);

	useEffect(() => {
		let alive = true;
		const probe = () => {
			void window.electronAPI
				?.getPageRetake?.()
				.then((answer) => {
					if (alive) setArmedRetakePage(answer?.success && answer.retake ? answer.retake.pageIndex : null);
				})
				.catch(() => undefined);
		};
		probe();
		// 点「重录这一页」时录制小组件可能还没打开：这里也跟着轮，一开就能亮。
		const poll = setInterval(probe, 2000);
		return () => {
			alive = false;
			clearInterval(poll);
		};
	}, []);

	useEffect(() => {
		if (!recording) {
			setMarked(0);
			setRetakes(0);
		}
	}, [recording]);

	const retakePage = async () => {
		try {
			const answer = await window.electronAPI?.slidesRetake?.();
			if (answer?.ok) setRetakes(answer.count ?? answer.retakes.length);
		} catch {
			// 记不上就算了：不要把「作废了几段」写成界面上的一句假话。
		}
	};

	const markPage = async () => {
		try {
			const answer = await window.electronAPI?.slidesMark?.({});
			// 只数手动记的：COM 自己记的也在同一个数组里，混在一起会让页码对不上。
			const manual = (answer?.marks ?? []).filter((mark) => mark.source === "manual").length;
			setMarked(manual);
		} catch {
			// 记不上就维持原样：宁可少记一页，也不要在界面上假装记下了。
		}
	};

	// 「重来本页」：讲错了就地按一下，这一段整段作废；录完在分页面板一键剪掉。
	// 录制中不能回退已经编进去的画面，所以按钮只记时间——但它省掉的是「录完自己找时间点」。
	const retakeButton = recording ? (
		<button
			type="button"
			className={styles.manual}
			data-testid="hud-slide-retake"
			title="从本页开头到刚才这一段作废，录完一键剪掉"
			onClick={() => void retakePage()}
		>
			<RotateCcw size={12} aria-hidden />
			<span>{retakes > 0 ? `重来 ${retakes}` : "重来本页"}</span>
		</button>
	) : null;

	const retakeBadge = armedRetakePage ? (
		<div className={styles.retake} data-testid="hud-page-retake" title={`这一条录完会替换第 ${armedRetakePage} 页`}>
			<span className={styles.retakeDot} aria-hidden="true" />
			<span>{`补录第 ${armedRetakePage} 页`}</span>
		</div>
	) : null;

	if (state?.present && state.total) {
		const page = state.index ?? 1;
		const wording = `${state.app === "wps" ? "WPS" : "PPT"} ${page}/${state.total}`;
		return (
			<div className={styles.row}>
				{retakeBadge}
				<div className={styles.badge} title={state.notes ? `${wording} · ${state.notes}` : wording}>
					<span className={styles.dot} aria-hidden="true" />
					<span className={styles.text}>{wording}</span>
				</div>
				{retakeButton}
			</div>
		);
	}

	// 没在放映、也没在录：只有挂号了重录页的时候仍然要亮（那是这条录制的身份）。
	if (!recording) return retakeBadge;

	return (
		<div className={styles.row}>
			{retakeBadge}
		<button
			type="button"
			className={styles.manual}
			data-testid="hud-slide-mark"
			title={t("slidePage.markNowHint")}
			onClick={() => void markPage()}
		>
			<BookmarkPlus size={12} aria-hidden />
			<span>
				{marked > 0 ? t("slidePage.marked", { count: marked }) : t("slidePage.markNow")}
			</span>
		</button>
		</div>
	);
}
