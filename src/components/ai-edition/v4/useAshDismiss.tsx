import type { RefObject } from "react";
import { useCallback, useRef, useState } from "react";
import { AshDissolveOverlay } from "./AshDissolveOverlay";

/** 一张待化灰的弹窗快照 + 它在窗口里的位置 */
type AshShot = {
	imageUrl: string;
	left: number;
	top: number;
	width: number;
	height: number;
	radius: number;
};

/**
 * 弹窗开关的统一出口：
 *
 * 关：先把这一帧截下来，化成灰被风吹走，播完才真正卸载。
 * 开：把同一张快照反过来放 —— 灰屑从右上方的风里被吹回来、一片片落位聚成窗口，
 *     播完真卡片才显形。
 *
 * 用法：拿到卡片节点的 ref，把原来直接调用 onClose 的地方换成 `dismiss`，
 * 渲染里放上 `overlay`/`introOverlay`，并在 `dismissing`/`collecting` 期间把真卡片藏起来
 * （否则会看到「卡片还在 + 灰从卡片上飞出来」的双层重影）。
 *
 * 没有截图能力时（网页预览、测试环境）立刻关闭、直接打开 —— 效果是锦上添花，
 * 绝不能因为它把弹窗卡在界面上。
 */
export function useAshDismiss(
	cardRef: RefObject<HTMLElement | null>,
	onClosed: () => void,
	options?: { duration?: number; introDuration?: number; intro?: boolean },
) {
	const [shot, setShot] = useState<AshShot | null>(null);
	const [introShot, setIntroShot] = useState<AshShot | null>(null);
	const inFlight = useRef(false);
	const onClosedRef = useRef(onClosed);
	onClosedRef.current = onClosed;

	/** 截这一帧的卡片（拿不到就返回 null，调用方自己决定怎么退化） */
	const grab = useCallback((): Promise<AshShot | null> => {
		const el = cardRef.current;
		const capture = window.electronAPI?.captureRect;
		if (!el || !capture) return Promise.resolve(null);
		const rect = el.getBoundingClientRect();
		if (rect.width < 24 || rect.height < 24) return Promise.resolve(null);
		const radius = Number.parseFloat(window.getComputedStyle(el).borderTopLeftRadius) || 0;
		return capture({ x: rect.left, y: rect.top, width: rect.width, height: rect.height })
			.then((imageUrl) =>
				imageUrl
					? {
							imageUrl,
							left: rect.left,
							top: rect.top,
							width: rect.width,
							height: rect.height,
							radius,
						}
					: null,
			)
			.catch(() => null);
	}, [cardRef]);

	const dismiss = useCallback(() => {
		if (inFlight.current) return;
		const el = cardRef.current;
		if (!el || !window.electronAPI?.captureRect) {
			onClosedRef.current();
			return;
		}
		inFlight.current = true;
		void grab().then((s) => {
			if (!s) {
				inFlight.current = false;
				onClosedRef.current();
				return;
			}
			setShot(s);
		});
	}, [grab]);

	/** 弹窗刚打开：把灰屑从风里聚拢成窗口。截图失败就什么都不播 */
	const startIntro = useCallback(() => {
		if (!options?.intro) return;
		void grab().then((s) => {
			if (s) setIntroShot(s);
		});
	}, [grab, options?.intro]);

	const overlay = shot ? (
		<AshDissolveOverlay
			imageUrl={shot.imageUrl}
			left={shot.left}
			top={shot.top}
			width={shot.width}
			height={shot.height}
			cornerRadius={shot.radius}
			mode="burn"
			duration={options?.duration}
			onDone={() => {
				inFlight.current = false;
				setShot(null);
				onClosedRef.current();
			}}
		/>
	) : null;

	const introOverlay = introShot ? (
		<AshDissolveOverlay
			imageUrl={introShot.imageUrl}
			left={introShot.left}
			top={introShot.top}
			width={introShot.width}
			height={introShot.height}
			cornerRadius={introShot.radius}
			mode="gather"
			duration={options?.introDuration ?? 1350}
			onDone={() => setIntroShot(null)}
		/>
	) : null;

	return {
		dismiss,
		dismissing: shot !== null,
		overlay,
		startIntro,
		/** 灰屑还在聚拢：卡片先藏起来，等聚成形再显 */
		collecting: introShot !== null,
		introOverlay,
	};
}
