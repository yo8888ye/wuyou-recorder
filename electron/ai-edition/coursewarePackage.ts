import fs from "node:fs/promises";
import path from "node:path";

/**
 * 「无忧课」工程文件：`.wybk`。
 *
 * 为什么要有它：分页（`<video>.slides.json`）、摄像头会话（`<video>.session.json`）、光标
 * 遥测（`<video>.cursor.json`）这些东西一直躺在视频旁边，是「跟着视频走」的录制元数据。
 * 好处是把视频一拷就带走，坏处是**只拿走工程文件**（换个机器、发给别人、清一次录制目录）
 * 的时候它就全丢了——打开来是光秃秃一条视频，分页、摄像头位置、字幕锚点全没了。
 *
 * 所以 `.wybk` 是一个自包含的包：`document`（剪辑、字幕、转录、素材引用）+ `sidecars`
 * （上面那三类文件的原文，按视频**文件名**索引，不按绝对路径——包换机器也认得出）。
 *
 * 打开的时候两件事都做：
 * 1. 视频旁边的 sidecar 不存在，就从包里写回去（不覆盖磁盘上更新的那份）；
 * 2. 视频本身不在（被移动、在另一台机器上），就把包里的分页放进内存镜像，
 *    分页面板和页轨照样能显示——只是点页不跳画面。
 */

export const COURSEWARE_FILE_EXTENSION = "wybk";
export const COURSEWARE_KIND = "wuyou-courseware";
export const COURSEWARE_FORMAT_VERSION = 1;

export interface CoursewareSidecars {
	slides?: unknown;
	session?: unknown;
	cursor?: unknown;
	/** 打包时的原视频文件名，写回时用得上，也方便人看。 */
	videoName?: string;
}

export interface CoursewarePackage {
	kind: typeof COURSEWARE_KIND;
	formatVersion: number;
	app: "wuyou-beike";
	savedAt: string;
	document: unknown;
	sidecars: Record<string, CoursewareSidecars>;
}

/** 视频路径 → sidecar 索引键。文件名而不是绝对路径：包换机器、换盘符后还对得上。 */
export function sidecarKeyForVideo(videoPath: string): string {
	return path.basename(videoPath);
}

export function isCoursewarePackage(value: unknown): value is CoursewarePackage {
	if (!value || typeof value !== "object") return false;
	const data = value as Record<string, unknown>;
	return data.kind === COURSEWARE_KIND && typeof data.document === "object" && !!data.document;
}

/** 视频旁边的三类 sidecar 路径。约定见 electron/slides/marksFile.ts 的注释。 */
export function sidecarPathsForVideo(videoPath: string): {
	slides: string;
	session: string;
	cursor: string;
} {
	const dir = path.dirname(videoPath);
	const base = path.basename(videoPath, path.extname(videoPath));
	return {
		slides: path.join(dir, `${base}.slides.json`),
		session: path.join(dir, `${base}.session.json`),
		cursor: path.join(dir, `${base}.cursor.json`),
	};
}

async function readJsonIfExists(filePath: string): Promise<unknown | undefined> {
	try {
		return JSON.parse(await fs.readFile(filePath, "utf-8"));
	} catch {
		return undefined;
	}
}

/** 文档里声明的每一条媒体，把旁边的 sidecar 原样收进包里。 */
export async function collectSidecars(document: unknown): Promise<Record<string, CoursewareSidecars>> {
	const sidecars: Record<string, CoursewareSidecars> = {};
	const assets =
		document && typeof document === "object"
			? ((document as { assets?: unknown }).assets as unknown[])
			: undefined;
	if (!Array.isArray(assets)) return sidecars;

	for (const asset of assets) {
		const entry = asset as { originalPath?: string; cameraTrack?: { sourcePath?: string } };
		const videoPath = entry?.originalPath;
		if (typeof videoPath !== "string" || !videoPath.trim()) continue;
		const paths = sidecarPathsForVideo(videoPath);
		const slides = await readJsonIfExists(paths.slides);
		const session = await readJsonIfExists(paths.session);
		const cursor = await readJsonIfExists(paths.cursor);
		if (slides === undefined && session === undefined && cursor === undefined) continue;
		sidecars[sidecarKeyForVideo(videoPath)] = {
			...(slides !== undefined ? { slides } : {}),
			...(session !== undefined ? { session } : {}),
			...(cursor !== undefined ? { cursor } : {}),
			videoName: path.basename(videoPath),
		};
	}
	return sidecars;
}

export async function writeCoursewarePackage(
	filePath: string,
	document: unknown,
): Promise<CoursewarePackage> {
	const pack: CoursewarePackage = {
		kind: COURSEWARE_KIND,
		formatVersion: COURSEWARE_FORMAT_VERSION,
		app: "wuyou-beike",
		savedAt: new Date().toISOString(),
		document,
		sidecars: await collectSidecars(document),
	};
	await fs.mkdir(path.dirname(filePath), { recursive: true }).catch(() => undefined);
	await fs.writeFile(filePath, JSON.stringify(pack, null, 2), "utf-8");
	return pack;
}

// ---------------------------------------------------------------------------
// 打开包之后的分页镜像
// ---------------------------------------------------------------------------

/**
 * 包里的分页，按视频文件名存着。
 *
 * 视频在本地：先把 sidecar 写回磁盘（磁盘上已经有的不动，它可能比包里新），之后
 * `slides-read-marks` 走的还是原来那条磁盘路径。
 * 视频不在本地：没有地方可写，就靠这份镜像让分页面板和页轨把页码、标题显示出来。
 */
const slideMarksMirror = new Map<string, unknown>();

export function mirrorSlideMarksFromPackage(sidecars: Record<string, CoursewareSidecars>): void {
	for (const [key, sidecar] of Object.entries(sidecars ?? {})) {
		if (sidecar?.slides !== undefined) slideMarksMirror.set(key, sidecar.slides);
	}
}

export function clearSlideMarksMirror(): void {
	slideMarksMirror.clear();
}

/** 磁盘读不到分页时，退回包里带回来的那一份。 */
export function slideMarksFromMirror(videoPath: string): unknown | undefined {
	return slideMarksMirror.get(sidecarKeyForVideo(videoPath));
}

export function hasSlideMarksMirror(videoPath: string): boolean {
	return slideMarksMirror.has(sidecarKeyForVideo(videoPath));
}

export function sidecarMirrorSize(): number {
	return slideMarksMirror.size;
}
