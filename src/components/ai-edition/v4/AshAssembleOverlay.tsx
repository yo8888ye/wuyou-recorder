import { useEffect, useRef } from "react";
import styles from "./AshDissolve.module.css";
import { playAshAssemble } from "./ashAssemble";

/** 碎屑从画外飘进弹窗位置的可视范围（CSS px），四周对称留白 */
export const ASH_ASSEMBLE_PAD = 300;

export type AshAssembleOverlayProps = {
	/** 弹窗在窗口中的位置与尺寸（CSS px，相对窗口左上角） */
	left: number;
	top: number;
	width: number;
	height: number;
	duration?: number;
	cornerRadius?: number;
	/** 卡片该显形了（尘云此刻化开，与卡片淡入交叉） */
	onReveal?: () => void;
	/** 整段播完 */
	onDone: () => void;
};

/** 打开弹窗时的「从灰里聚拢成形」：不截图、不闪屏，碎屑从风里被吹回来堆成一扇窗口 */
export function AshAssembleOverlay({
	left,
	top,
	width,
	height,
	duration,
	cornerRadius = 0,
	onReveal,
	onDone,
}: AshAssembleOverlayProps) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const onDoneRef = useRef(onDone);
	const onRevealRef = useRef(onReveal);
	onDoneRef.current = onDone;
	onRevealRef.current = onReveal;

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const handle = playAshAssemble(canvas, width, height, {
			pad: ASH_ASSEMBLE_PAD,
			duration,
			cornerRadius,
			onReveal: () => onRevealRef.current?.(),
		});
		void handle.done.then(() => onDoneRef.current());
		return () => handle.abort();
	}, [width, height, duration, cornerRadius]);

	return (
		<div
			className={styles.layer}
			aria-hidden="true"
			style={{
				left: left - ASH_ASSEMBLE_PAD,
				top: top - ASH_ASSEMBLE_PAD,
				width: width + ASH_ASSEMBLE_PAD * 2,
				height: height + ASH_ASSEMBLE_PAD * 2,
			}}
		>
			<canvas ref={canvasRef} className={styles.canvas} />
		</div>
	);
}
