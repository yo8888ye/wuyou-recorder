// 后期降噪的最后一公里：把渲染进程算好的 WAV 合回录像里。
//
// 为什么在这里而不是渲染进程里做：录像是一条 webm，视频流要原样搬过去（不重编码），
// 音频流换成处理过的那条，这件事只有 ffmpeg 干得又快又稳。渲染进程只负责 DSP 和 WAV。
//
// 产物写在原录像旁边，名字加 `.post` 后缀，绝不覆盖原文件：
// 纪录片不可逆，老师的原始录音要一直留着；工程的 asset 指向哪个文件由渲染进程改，
// 想退回原声把指向改回去就行（见 audioPostOriginalPath）。

import { spawn } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveFfmpeg } from "./audioPeaks";

/** 一条 8 分钟讲解的 WAV 也就 45 MB；这里给到 512 MB 是防跑偏，不是容量。 */
const MAX_WAV_BYTES = 512 * 1024 * 1024;
/** 合流是「拷贝视频流 + 编一条音轨」，比整片重编码快得多，8 分钟素材约几十秒。 */
const MUX_TIMEOUT_MS = 10 * 60 * 1000;

export interface AudioPostMuxResult {
	success: boolean;
	path?: string;
	message?: string;
}

export function postRecordingPath(recordingPath: string): string {
	const ext = path.extname(recordingPath) || ".webm";
	const stem = recordingPath.slice(0, recordingPath.length - ext.length);
	return `${stem}.post${ext}`;
}

/** webm 里装 Opus、mp4 里装 AAC：容器跟音频编码要对得上，不然浏览器放不出来。 */
function audioCodecArgs(ext: string): string[] {
	const lower = ext.toLowerCase();
	if (lower === ".mp4" || lower === ".mov" || lower === ".m4v")
		return ["-c:a", "aac", "-b:a", "160k"];
	return ["-c:a", "libopus", "-b:a", "96k", "-vbr", "on"];
}

export async function muxPostAudio(
	recordingPath: string,
	wav: Buffer,
): Promise<AudioPostMuxResult> {
	if (wav.byteLength === 0) return { success: false, message: "empty audio" };
	if (wav.byteLength > MAX_WAV_BYTES) return { success: false, message: "audio too large" };

	const ffmpeg = resolveFfmpeg();
	if (!ffmpeg) {
		return {
			success: false,
			message: "缺少 ffmpeg：后期降噪要把处理过的音轨合回录像，这个安装包里没有 ffmpeg。",
		};
	}

	try {
		await stat(recordingPath);
	} catch {
		return { success: false, message: `找不到这条录像：${recordingPath}` };
	}

	const dir = await mkdtemp(path.join(os.tmpdir(), "wuyou-audiopost-"));
	const wavPath = path.join(dir, "post.wav");
	const outPath = postRecordingPath(recordingPath);
	try {
		await writeFile(wavPath, wav);
		const ext = path.extname(recordingPath);
		const args = [
			"-hide_banner",
			"-loglevel",
			"error",
			"-y",
			"-i",
			recordingPath,
			"-i",
			wavPath,
			"-map",
			"0:v:0",
			"-map",
			"1:a:0",
			"-c:v",
			"copy",
			...audioCodecArgs(ext),
			outPath,
		];
		await new Promise<void>((resolve, reject) => {
			const child = spawn(ffmpeg, args, { stdio: ["ignore", "ignore", "pipe"] });
			let stderr = "";
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
				reject(new Error("ffmpeg timed out"));
			}, MUX_TIMEOUT_MS);
			child.stderr.on("data", (chunk: Buffer) => {
				stderr = (stderr + chunk.toString()).slice(-2048);
			});
			child.once("error", (err) => {
				clearTimeout(timer);
				reject(err);
			});
			child.once("close", (code) => {
				clearTimeout(timer);
				if (code !== 0) {
					reject(new Error(`ffmpeg exited ${code}${stderr ? `: ${stderr.trim()}` : ""}`));
					return;
				}
				resolve();
			});
		});
		return { success: true, path: outPath };
	} catch (error) {
		return { success: false, message: error instanceof Error ? error.message : String(error) };
	} finally {
		// 临时目录清不掉就算了，不该因此把已经成功的合流报成失败。
		await rm(dir, { recursive: true, force: true }).catch(() => undefined);
	}
}
