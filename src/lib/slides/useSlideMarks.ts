import { useCallback, useEffect, useMemo, useState } from "react";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { slidePages } from "./slideMarks";
import { type SlideMarksFile } from "./slideShow";

/**
 * 这条录制的 PPT 分页，从视频旁边的 sidecar 读。
 *
 * 页标记不写进 document：它们是「录制自带的场记」，换页不切素材，也不该进撤销栈——
 * 这跟摄像头 sidecar 是同一套约定，录制文件一拷就把分页一起带走了。
 */
export interface SlideMarksState {
	videoPath: string | null;
	file: SlideMarksFile | null;
	pages: ReturnType<typeof slidePages>;
	reload: () => Promise<void>;
	/** 在当前播放时间补一页（COM 没接上时的退路）。返回是否真的写进了文件。 */
	addMarkAt: (timeSec: number) => Promise<boolean>;
	/** 删掉某一页的标记：页段按相邻标记算，删一条就是「这一页不存在」。 */
	removeMarkAt: (timeSec: number) => Promise<void>;
}

export function useSlideMarks(): SlideMarksState {
	const document = useProjectStore((s) => s.document);
	const videoPath = useMemo(() => {
		if (!document) return null;
		const primary = document.assets.find((asset) => asset.id === document.project?.primaryAssetId);
		// 旧工程（3.5 之前写的 schema）里 assets[].kind 可能没落盘，只看 kind === "video"
		// 会让整条录制被判成「没有视频」——页轨和分页面板一起消失。所以退到最后一条：
		// 只要资产路径看着像视频就用它。
		const chosen =
			primary ??
			document.assets.find((asset) => asset.kind === "video") ??
			document.assets.find((asset) => /^\.(mp4|mov|m4v|webm|mkv)$/i.test(asset.originalPath ?? "") ) ??
			document.assets[0];
		return chosen?.originalPath ?? null;
	}, [document]);

	const [file, setFile] = useState<SlideMarksFile | null>(null);

	const reload = useCallback(async () => {
		const bridge = globalThis.window?.electronAPI;
		if (!videoPath || !bridge?.readRecordingSlideMarks) {
			setFile(null);
			return;
		}
		try {
			const result = await bridge.readRecordingSlideMarks(videoPath);
			setFile(result.success ? (result.file ?? null) : null);
		} catch {
			setFile(null);
		}
	}, [videoPath]);

	useEffect(() => {
		void reload();
	}, [reload]);

	const addMarkAt = useCallback(
		async (timeSec: number) => {
			const bridge = globalThis.window?.electronAPI;
			if (!videoPath || !bridge?.addRecordingSlideMark) return false;
			try {
				const result = await bridge.addRecordingSlideMark(videoPath, {
					atMs: Math.max(0, Math.round(timeSec * 1000)),
				});
				if (result.success && result.file) {
					setFile(result.file);
					return true;
				}
				return false;
			} catch {
				// 写不进去（视频目录只读）：列表维持原样，不动用户已经看到的分页。
				return false;
			}
		},
		[videoPath],
	);

	// 片长取剪辑块的末端：页段最后一段要接到片尾，接错了就会画出不存在的空白页。
	const durationSec = useMemo(
		() =>
			(document?.timeline?.clips ?? []).reduce(
				(max, clip) => Math.max(max, clip.timelineEndSec),
				0,
			),
		[document],
	);
	const pages = useMemo(() => slidePages(file, durationSec), [file, durationSec]);

	const removeMarkAt = useCallback(
		async (timeSec: number) => {
			const bridge = globalThis.window?.electronAPI;
			if (!videoPath || !bridge?.removeRecordingSlideMark) return;
			try {
				const result = await bridge.removeRecordingSlideMark(videoPath, {
					atMs: Math.max(0, Math.round(timeSec * 1000)),
				});
				if (result.success) setFile(result.file ?? null);
			} catch {
				// 写不进去就维持原样：用户看到的列表和盘上的一致，不假装删掉了。
			}
		},
		[videoPath],
	);

	return { videoPath, file, pages, reload, addMarkAt, removeMarkAt };
}
