// 录制中的「未完成场记」：断电、崩溃、强制退出之后，这段录像还能不能找回来。
//
// # 为什么只在原生录制路径上写
//
// 浏览器路径（renderer 的 MediaRecorder）把字节留在渲染进程内存里，停止时才交给
// 主进程写成文件；进程一死，那些字节跟着没。原生路径（Windows 的 wgc-capture、
// macOS 的 ScreenCaptureKit helper、Linux 的 helper）是**边录边写文件**，而且
// 写的是 fragmented MP4（Windows 见 mf_encoder.cpp 的 MF_MPEG4SINK_MIN_FRAGMENT_DURATION），
// 所以进程一死，盘上留下的是一个「能打开、能播到最后一帧写到的地方」的文件 ——
// 这正是可以救回来的形态。
//
// # 这一层只负责「记住有这么一条 take」
//
// 真正的恢复是编辑器那边的普通导入：这里把 take 的路径交出去，导入流程照原样走，
// 时长靠解封装读出（碎片化 MP4 由 ffmpeg/Chromium 自己收尾）。所以这里不解析视频、
// 不做裁剪、不猜时长 —— 猜错了就是把一节完整的课写成十秒。
//
// 标记文件的生命周期：
//   开录（原生路径已拿到输出路径）→ 写标记
//   编辑器导入成功并报告 ready（report-recording-outcome）→ 删标记
//   用户明确「不要了」→ 删标记
// 标记没被删，就说明这条 take 从没进过工程。

import fs from "node:fs/promises";
import path from "node:path";

/** 标记文件所在目录，放在 recordings 目录下，跟着录制文件夹迁移走。 */
export const PENDING_TAKES_DIRNAME = ".pending-takes";

/**
 * 小于这个体积的文件不当作可恢复的录像。
 *
 * 一个只有文件头的 MP4（没有一帧）救回来也是空的，而「恢复了一个 0 秒的工程」比
 * 「没找到」更像软件坏了。64 KiB 远小于一秒的画面，只是用来挡住纯粹的壳。
 */
export const MIN_RECOVERABLE_BYTES = 64 * 1024;

export type PendingTake = {
	version: 1;
	recordingId: number;
	/** 屏幕录制文件。原生路径写的就是它的最终路径，不是临时名。 */
	screenPath: string;
	/** 摄像头 sidecar，和屏幕录制同一时刻开写。 */
	webcamPath?: string;
	/** 开录的墙钟时间，用来给用户说「今天 21:03 那条」。 */
	startedAtMs: number;
	sourceName: string;
	platform: string;
};

export function pendingTakesDir(recordingsDir: string): string {
	return path.join(recordingsDir, PENDING_TAKES_DIRNAME);
}

export function pendingTakePath(recordingsDir: string, recordingId: number): string {
	return path.join(pendingTakesDir(recordingsDir), `take-${recordingId}.json`);
}

export function serializePendingTake(take: PendingTake): string {
	return `${JSON.stringify(take, null, 2)}\n`;
}

function finiteNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonEmptyString(value: unknown): string | null {
	return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * 读一条标记。坏标记返回 null（整条丢掉），绝不用默认值把它补成一条「看起来能恢复」
 * 的记录 —— 那样的记录会让用户在恢复按钮上点出一片空白。
 */
export function parsePendingTake(raw: string): PendingTake | null {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	if (record.version !== 1) return null;
	const recordingId = finiteNumber(record.recordingId);
	const screenPath = nonEmptyString(record.screenPath);
	const startedAtMs = finiteNumber(record.startedAtMs);
	if (recordingId === null || recordingId < 0) return null;
	if (!screenPath) return null;
	if (startedAtMs === null || startedAtMs <= 0) return null;
	const webcamPath = nonEmptyString(record.webcamPath);
	return {
		version: 1,
		recordingId,
		screenPath,
		webcamPath: webcamPath ?? undefined,
		startedAtMs,
		sourceName: nonEmptyString(record.sourceName) ?? "Screen",
		platform: nonEmptyString(record.platform) ?? "unknown",
	};
}

/** 一条标记能不能真恢复：屏幕录制还在，而且不是个空壳。 */
export function isRecoverableTakeFile(
	stats: { isFile: boolean; size: number } | null,
): boolean {
	return Boolean(stats?.isFile) && (stats?.size ?? 0) >= MIN_RECOVERABLE_BYTES;
}

export async function writePendingTake(
	recordingsDir: string,
	take: PendingTake,
): Promise<void> {
	const dir = pendingTakesDir(recordingsDir);
	await fs.mkdir(dir, { recursive: true });
	const target = pendingTakePath(recordingsDir, take.recordingId);
	const temp = `${target}.tmp`;
	await fs.writeFile(temp, serializePendingTake(take), "utf8");
	await fs.rename(temp, target);
}

export async function clearPendingTake(
	recordingsDir: string,
	recordingId: number,
): Promise<void> {
	await fs.rm(pendingTakePath(recordingsDir, recordingId), { force: true }).catch(() => undefined);
}

/** 所有还在盘上的标记，新的在前。坏文件顺手删掉，免得每次启动都撞一次。 */
export async function listPendingTakes(recordingsDir: string): Promise<PendingTake[]> {
	const dir = pendingTakesDir(recordingsDir);
	let names: string[];
	try {
		names = await fs.readdir(dir);
	} catch {
		return [];
	}
	const takes: PendingTake[] = [];
	for (const name of names) {
		if (!name.startsWith("take-") || !name.endsWith(".json")) continue;
		const full = path.join(dir, name);
		let raw: string;
		try {
			raw = await fs.readFile(full, "utf8");
		} catch {
			continue;
		}
		const take = parsePendingTake(raw);
		if (!take) {
			await fs.rm(full, { force: true }).catch(() => undefined);
			continue;
		}
		takes.push(take);
	}
	takes.sort((left, right) => right.startedAtMs - left.startedAtMs);
	return takes;
}

/** 只留文件真的还在、而且够大的那些 —— 这是给界面看的清单。 */
export async function recoverablePendingTakes(recordingsDir: string): Promise<PendingTake[]> {
	const takes = await listPendingTakes(recordingsDir);
	const usable: PendingTake[] = [];
	for (const take of takes) {
		try {
			const stats = await fs.stat(take.screenPath);
			if (isRecoverableTakeFile({ isFile: stats.isFile(), size: stats.size })) usable.push(take);
		} catch {
			// 文件没了：标记留着也没有意义，但删是调用方的事（可能只是移动了盘）。
		}
	}
	return usable;
}
