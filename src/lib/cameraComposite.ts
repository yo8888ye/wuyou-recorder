// 「双机位」把电脑摄像头和手机摄像头画进同一张画布，再把画布当成摄像头流交给
// 录制链路。这样上层拿到的仍然是一路 MediaStream/一个摄像头视频文件，合成器、
// 预览、导出都不用改：Rust 合成器一直只有一个 webcam 图层。
//
// 只在渲染进程做，没有 GPU 依赖：两个 <video> 各吃一路流，requestAnimationFrame
// 按画布的节奏重绘，canvas.captureStream 出帧给 MediaRecorder。

import type { PhoneCameraLayout } from "./phoneLink";

export interface CameraCompositeHandle {
	stream: MediaStream;
	stop: () => void;
}

/** 画布上限：再大只是让 MediaRecorder 编码更吃力，成片里那一格用不到 1080p。 */
const MAX_WIDTH = 1920;
const MAX_HEIGHT = 1080;

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

function canvasSize(primary: MediaStream): { width: number; height: number } {
	const settings = primary.getVideoTracks()[0]?.getSettings();
	const width = settings?.width ?? 1280;
	const height = settings?.height ?? 720;
	const scale = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height);
	return { width: even(width * scale), height: even(height * scale) };
}

/** 等比铺满目标矩形后居中裁切（cover），和 Chromium 里 object-fit: cover 一致。 */
function drawCover(
	ctx: CanvasRenderingContext2D,
	video: HTMLVideoElement,
	x: number,
	y: number,
	width: number,
	height: number,
) {
	const sourceWidth = video.videoWidth;
	const sourceHeight = video.videoHeight;
	if (sourceWidth < 2 || sourceHeight < 2) return;
	const scale = Math.max(width / sourceWidth, height / sourceHeight);
	const drawWidth = sourceWidth * scale;
	const drawHeight = sourceHeight * scale;
	ctx.drawImage(video, x + (width - drawWidth) / 2, y + (height - drawHeight) / 2, drawWidth, drawHeight);
}

function roundRect(
	ctx: CanvasRenderingContext2D,
	x: number,
	y: number,
	width: number,
	height: number,
	radius: number,
) {
	ctx.beginPath();
	ctx.moveTo(x + radius, y);
	ctx.lineTo(x + width - radius, y);
	ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
	ctx.lineTo(x + width, y + height - radius);
	ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
	ctx.lineTo(x + radius, y + height);
	ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
	ctx.lineTo(x, y + radius);
	ctx.quadraticCurveTo(x, y, x + radius, y);
	ctx.closePath();
}

function makeVideo(stream: MediaStream): HTMLVideoElement {
	const video = document.createElement("video");
	video.muted = true;
	video.playsInline = true;
	video.autoplay = true;
	video.srcObject = stream;
	void video.play().catch(() => {
		// 还没等到用户手势时会被拒；rAF 循环只在 readyState 够时才画，画面到点自现。
	});
	return video;
}

/**
 * @param primary 电脑摄像头（并排时在左，画中画时铺满底图）
 * @param secondary 手机摄像头（并排时在右，画中画时是左下角那一块）
 */
export function createCameraComposite(
	primary: MediaStream,
	secondary: MediaStream,
	layout: PhoneCameraLayout,
): CameraCompositeHandle {
	const { width, height } = canvasSize(primary);
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext("2d", { alpha: false });
	const primaryVideo = makeVideo(primary);
	const secondaryVideo = makeVideo(secondary);

	const drawFrame = () => {
		if (!ctx) return;
		ctx.fillStyle = "#000";
		ctx.fillRect(0, 0, width, height);
		if (layout === "side-by-side") {
			const half = even(width / 2);
			drawCover(ctx, primaryVideo, 0, 0, half, height);
			drawCover(ctx, secondaryVideo, half, 0, width - half, height);
			// 中缝一条深色分隔，两格不会糊成一整块。
			ctx.fillStyle = "rgba(0,0,0,0.85)";
			ctx.fillRect(half - 1, 0, 2, height);
			return;
		}
		drawCover(ctx, primaryVideo, 0, 0, width, height);
		const insetWidth = even(width * 0.36);
		const insetHeight = even(insetWidth * 0.75);
		const margin = Math.round(width * 0.02);
		const x = margin;
		const y = height - insetHeight - margin;
		ctx.save();
		roundRect(ctx, x, y, insetWidth, insetHeight, Math.round(insetWidth * 0.06));
		ctx.clip();
		drawCover(ctx, secondaryVideo, x, y, insetWidth, insetHeight);
		ctx.restore();
		ctx.strokeStyle = "rgba(255,255,255,0.55)";
		ctx.lineWidth = 2;
		roundRect(ctx, x, y, insetWidth, insetHeight, Math.round(insetWidth * 0.06));
		ctx.stroke();
	};

	drawFrame();
	let running = true;
	const tick = () => {
		if (!running) return;
		if (primaryVideo.readyState >= 2 || secondaryVideo.readyState >= 2) {
			drawFrame();
		}
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);

	const stream = canvas.captureStream(30);
	return {
		stream,
		stop: () => {
			running = false;
			stream.getTracks().forEach((track) => track.stop());
			primaryVideo.srcObject = null;
			secondaryVideo.srcObject = null;
			primaryVideo.remove();
			secondaryVideo.remove();
		},
	};
}
