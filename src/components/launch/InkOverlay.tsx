// 录制中画笔：一扇覆盖屏幕的透明画板。
//
// 这扇窗**不做内容保护**（见 electron/windows.ts 的 createInkOverlayWindow），画在这里
// 的线就是屏幕内容，所以它会被 WGC 的显示器捕获直接录进视频——讲题时圈一下，
// 不需要事后再对齐到时间线上。
//
// 三点取舍：
// - 每一帧整块重画。笔迹是几十条、几百个点，重画比做增量合成简单也不会留下残影。
// - 橡皮是「整笔擦掉」而不是像素擦除：像素擦除要求保留一张底图，而底图正是下面
//   被录的那层屏幕，我们拿不到；整笔擦掉才和「撤销」在语义上一致。
// - 淡出按「这一笔收笔之后 fadeMs」算，不是按落笔：老师写完一句话要能看清整句。

import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import type { InkMode, InkStyle } from "../../../electron/ink/state";

/** 淡出本身的时长：fadeMs 到了之后再花这么久把这一笔抹掉。 */
const FADE_OUT_MS = 400;

type Point = { x: number; y: number };

type Stroke = {
	tool: "pen" | "eraser";
	color: string;
	width: number;
	points: Point[];
	/** 收笔时刻；还在写的笔是 null。 */
	finishedAt: number | null;
};

type InkEventDetail = { mode: InkMode; style: InkStyle };

function strokeAlpha(stroke: Stroke, now: number, fadeMs: number): number {
	if (stroke.finishedAt === null) return 1;
	if (fadeMs <= 0) return 1;
	const elapsed = now - stroke.finishedAt;
	if (elapsed <= fadeMs) return 1;
	const fade = 1 - (elapsed - fadeMs) / FADE_OUT_MS;
	return Math.max(0, fade);
}

function distanceToSegment(point: Point, start: Point, end: Point): number {
	const dx = end.x - start.x;
	const dy = end.y - start.y;
	const lengthSquared = dx * dx + dy * dy;
	if (lengthSquared === 0) return Math.hypot(point.x - start.x, point.y - start.y);
	let t = ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared;
	t = Math.max(0, Math.min(1, t));
	return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
}

/** 橡皮经过这里时，哪些笔要被整笔擦掉。 */
function strokesHitByEraser(strokes: Stroke[], point: Point, radius: number): Stroke[] {
	return strokes.filter((stroke) => {
		if (stroke.tool !== "pen" || stroke.points.length === 0) return false;
		if (stroke.points.length === 1) {
			return distanceToSegment(point, stroke.points[0] as Point, stroke.points[0] as Point) <= radius;
		}
		for (let index = 1; index < stroke.points.length; index += 1) {
			const start = stroke.points[index - 1] as Point;
			const end = stroke.points[index] as Point;
			if (distanceToSegment(point, start, end) <= radius) return true;
		}
		return false;
	});
}

function drawStroke(
	context: CanvasRenderingContext2D,
	stroke: Stroke,
	alpha: number,
	scale: number,
): void {
	const points = stroke.points;
	if (points.length === 0) return;
	context.globalAlpha = alpha;
	context.strokeStyle = stroke.color;
	context.fillStyle = stroke.color;
	context.lineWidth = stroke.width;
	context.lineCap = "round";
	context.lineJoin = "round";
	if (points.length === 1) {
		const only = points[0] as Point;
		context.beginPath();
		context.arc(only.x * scale, only.y * scale, (stroke.width * scale) / 2, 0, Math.PI * 2);
		context.fill();
		return;
	}
	context.beginPath();
	const first = points[0] as Point;
	context.moveTo(first.x * scale, first.y * scale);
	for (let index = 1; index < points.length; index += 1) {
		const point = points[index] as Point;
		context.lineTo(point.x * scale, point.y * scale);
	}
	context.stroke();
}

export function InkOverlay() {
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const strokesRef = useRef<Stroke[]>([]);
	const modeRef = useRef<InkMode>("off");
	const styleRef = useRef<InkStyle>({ color: "#ff5a1f", width: 4, fadeMs: 6_000 });
	const drawingRef = useRef<Stroke | null>(null);
	const [mode, setMode] = useState<InkMode>("off");
	const [canDraw, setCanDraw] = useState(false);

	// 主进程推状态；窗口刚建好时可能错过第一条，所以挂载时再主动问一次当前状态。
	useEffect(() => {
		const api = window.electronAPI;
		if (!api) return;
		const apply = (detail: InkEventDetail) => {
			modeRef.current = detail.mode;
			styleRef.current = detail.style;
			setMode(detail.mode);
			setCanDraw(detail.mode !== "off");
			if (detail.mode === "off") strokesRef.current = [];
		};
		const offState = api.onInkState?.(apply);
		const offCommand = api.onInkCommand?.((command) => {
			if (command === "clear") {
				strokesRef.current = [];
			} else {
				strokesRef.current.pop();
			}
		});
		void api.inkGetState?.().then((state) => {
			if (state?.success) apply({ mode: state.mode, style: state.style });
		});
		return () => {
			offState?.();
			offCommand?.();
		};
	}, []);

	// 画布按窗口的实际像素密度铺满；显示器缩放变了（DPI）也要跟着重铺。
	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const resize = () => {
			const ratio = window.devicePixelRatio || 1;
			const width = Math.max(1, Math.round(window.innerWidth * ratio));
			const height = Math.max(1, Math.round(window.innerHeight * ratio));
			if (canvas.width === width && canvas.height === height) return;
			canvas.width = width;
			canvas.height = height;
			canvas.style.width = `${window.innerWidth}px`;
			canvas.style.height = `${window.innerHeight}px`;
		};
		resize();
		window.addEventListener("resize", resize);
		return () => window.removeEventListener("resize", resize);
	}, []);

	// 每帧整块重画：笔迹数少，重画比增量合成更不容易出错。
	useEffect(() => {
		let frame = 0;
		const paint = () => {
			frame = requestAnimationFrame(paint);
			const canvas = canvasRef.current;
			const context = canvas?.getContext("2d");
			if (!canvas || !context) return;
			const now = performance.now();
			const fadeMs = styleRef.current.fadeMs;
			// 已经淡完的笔从数据里丢掉，否则它会永远每帧参与重画。
			strokesRef.current = strokesRef.current.filter((stroke) => {
				if (stroke.finishedAt === null) return true;
				if (fadeMs <= 0) return true;
				return now - stroke.finishedAt < fadeMs + FADE_OUT_MS;
			});
			context.setTransform(1, 0, 0, 1, 0, 0);
			context.clearRect(0, 0, canvas.width, canvas.height);
			const scale = window.devicePixelRatio || 1;
			for (const stroke of strokesRef.current) {
				drawStroke(context, stroke, strokeAlpha(stroke, now, fadeMs), scale);
			}
			context.globalAlpha = 1;
		};
		frame = requestAnimationFrame(paint);
		return () => cancelAnimationFrame(frame);
	}, []);

	const pointFromEvent = (event: ReactPointerEvent<HTMLCanvasElement>): Point => ({
		x: event.clientX,
		y: event.clientY,
	});

	const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
		const currentMode = modeRef.current;
		if (currentMode === "off") return;
		event.currentTarget.setPointerCapture(event.pointerId);
		const point = pointFromEvent(event);
		if (currentMode === "eraser") {
			const radius = styleRef.current.width * 4;
			const hit = strokesHitByEraser(strokesRef.current, point, radius);
			if (hit.length > 0) {
				strokesRef.current = strokesRef.current.filter((stroke) => !hit.includes(stroke));
			}
			// 按着不放继续擦。
			drawingRef.current = {
				tool: "eraser",
				color: "transparent",
				width: styleRef.current.width * 4,
				points: [point],
				finishedAt: null,
			};
			return;
		}
		const stroke: Stroke = {
			tool: "pen",
			color: styleRef.current.color,
			width: styleRef.current.width,
			points: [point],
			finishedAt: null,
		};
		strokesRef.current.push(stroke);
		drawingRef.current = stroke;
	};

	const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
		const drawing = drawingRef.current;
		if (!drawing) return;
		const point = pointFromEvent(event);
		if (drawing.tool === "eraser") {
			const hit = strokesHitByEraser(strokesRef.current, point, drawing.width);
			if (hit.length > 0) {
				strokesRef.current = strokesRef.current.filter((stroke) => !hit.includes(stroke));
			}
			drawing.points.push(point);
			return;
		}
		drawing.points.push(point);
	};

	const finishStroke = () => {
		const drawing = drawingRef.current;
		drawingRef.current = null;
		if (!drawing || drawing.tool !== "pen") return;
		drawing.finishedAt = performance.now();
	};

	return (
		<canvas
			ref={canvasRef}
			data-testid="ink-overlay-canvas"
			data-ink-mode={mode}
			className="fixed inset-0"
			style={{ cursor: canDraw ? (mode === "eraser" ? "cell" : "crosshair") : "default" }}
			onPointerDown={handlePointerDown}
			onPointerMove={handlePointerMove}
			onPointerUp={finishStroke}
			onPointerCancel={finishStroke}
			onLostPointerCapture={finishStroke}
		/>
	);
}
