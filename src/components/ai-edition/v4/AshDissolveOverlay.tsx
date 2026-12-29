import { useEffect, useRef } from "react";
import styles from "./AshDissolve.module.css";
import { type AshMode, playAshDissolve } from "./ashDissolve";

/** 碎屑飘出弹窗矩形的可视范围（CSS px），四周对称留白 */
export const ASH_PAD = 300;

export type AshDissolveOverlayProps = {
	imageUrl: string;
	/** 弹窗在窗口中的位置与尺寸（CSS px，相对窗口左上角） */
	left: number;
	top: number;
	width: number;
	height: number;
	mode?: AshMode;
	duration?: number;
	/** 弹窗圆角（CSS px）：圆角外是遮罩像素，不该跟着化灰 */
	cornerRadius?: number;
	/** 播完（或被中断）后回调一次 */
	onDone: () => void;
};

export function AshDissolveOverlay({
	imageUrl,
	left,
	top,
	width,
	height,
	mode = "burn",
	duration,
	cornerRadius = 0,
	onDone,
}: AshDissolveOverlayProps) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const onDoneRef = useRef(onDone);
	onDoneRef.current = onDone;

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		let canceled = false;
		let abort: (() => void) | null = null;
		const image = new Image();
		image.onload = () => {
			if (canceled) return;
			const handle = playAshDissolve(canvas, image, width, height, {
				pad: ASH_PAD,
				mode,
				duration,
				cornerRadius,
			});
			abort = handle.abort;
			void handle.done.then(() => {
				if (!canceled) onDoneRef.current();
			});
		};
		image.onerror = () => {
			if (!canceled) onDoneRef.current();
		};
		image.src = imageUrl;
		return () => {
			canceled = true;
			abort?.();
		};
	}, [imageUrl, width, height, mode, duration, cornerRadius]);

	return (
		<div
			className={styles.layer}
			aria-hidden="true"
			style={{
				left: left - ASH_PAD,
				top: top - ASH_PAD,
				width: width + ASH_PAD * 2,
				height: height + ASH_PAD * 2,
			}}
		>
			<canvas ref={canvasRef} className={styles.canvas} />
		</div>
	);
}
