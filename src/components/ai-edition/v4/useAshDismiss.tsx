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
 *
 * 用法：拿到卡片节点的 ref，把原来直接调用 onClose 的地方换成 `dismiss`，
 * 渲染里放上 `overlay`，并在 `dismissing` 期间把真卡片藏起来
 * （否则会看到「卡片还在 + 灰从卡片上飞出来」的双层重影）。
 *
 * 没有截图能力时（网页预览、测试环境）立刻关闭、直接打开 —— 效果是锦上添花，
 * 绝不能因为它把弹窗卡在界面上。
 */
export function useAshDismiss(
	cardRef: RefObject<HTMLElement | null>,
	onClosed: () => void,
	options?: { duration?: number },
) {
	const [shot, setShot] = useState<AshShot | null>(null);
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

	return {
		dismiss,
		dismissing: shot !== null,
		overlay,
	};
}
