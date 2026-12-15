import type { AxcutClip, AxcutDocument } from "../schema";
import { createId } from "./ids";

/**
 * 把「这一页」换成刚补录的那一条。
 *
 * 就地替换、片长不变：时间线一个像素都不动，所以后面所有以时间线秒记着的东西
 * （缩放、标注、页标记、音频轨）都还是原来的位置——换一页讲错了的话，不该让整节课
 * 后面全部错位。
 *
 * 代价是补录长了就会被页面长度截掉（页面本身的长度是老师原来讲的长度），
 * 所以调用方要告诉用户「超出的部分会裁掉，想要更长就在时间线上把这一页拉长」。
 * 反过来补录短了，页面剩下的时间接回原来的片段，看起来是一次跳剪，不是空白。
 */
export interface ReplacePageResult {
	document: AxcutDocument;
	/** 真正换进去的时长（秒）。0 表示什么都没发生。 */
	usedSec: number;
	/** 补录比这一页长，超出的部分被裁掉了。 */
	truncated: boolean;
}

export interface ReplacePageInput {
	/** 这一页所在的时间线区间（秒），通常取自页标记。 */
	startSec: number;
	endSec: number;
	/** 补录那条视频的资产 id 与片长。 */
	takeAssetId: string;
	takeDurationSec: number;
	/** 补录这条剪辑的来源标记，默认 `user`（老师自己录的）。 */
	origin?: AxcutClip["origin"];
}

function clipAt(document: AxcutDocument, sec: number): AxcutClip | null {
	const clips = document.timeline.clips;
	for (const clip of clips) {
		if (sec >= clip.timelineStartSec - 1e-6 && sec < clip.timelineEndSec + 1e-6) return clip;
	}
	// 恰好落在最后一个剪辑的末端：算它最后一帧。
	const last = clips[clips.length - 1];
	if (last && Math.abs(sec - last.timelineEndSec) <= 1e-6) return last;
	return null;
}

export function replacePageWithTake(
	document: AxcutDocument,
	input: ReplacePageInput,
): ReplacePageResult {
	const start = Math.max(0, Math.min(input.startSec, input.endSec));
	const end = Math.max(start, Math.max(input.startSec, input.endSec));
	const takeDuration = Math.max(0, input.takeDurationSec);
	const host = clipAt(document, start);
	if (!host || end - start <= 0.0005 || takeDuration <= 0.0005) {
		return { document, usedSec: 0, truncated: false };
	}
	// 页面末端夹在这条剪辑里：一页不会跨两条剪辑。
	const pageEnd = Math.min(end, host.timelineEndSec);
	const pageLen = pageEnd - start;
	if (pageLen <= 0.0005) return { document, usedSec: 0, truncated: false };
	// 时间线秒 → 源秒。剪辑是匀速的，所以一个偏移就够（与剪裁/变速的既有约定一致）。
	const toSource = (sec: number) => host.sourceStartSec + (sec - host.timelineStartSec);

	const used = Math.min(takeDuration, pageLen);
	const truncated = takeDuration > pageLen + 1e-3;

	// 原来的这一段除了被补录盖住的部分，还剩两块：页头、以及补录之后接回原素材的部分。
	// 两块都从原剪辑切出来（同一个 asset、同一段源时间），所以画面上接得上。
	// 补录刚好占满这一页时，尾巴就是页后面的内容，一次切出来，不留相邻同源碎片。
	const pieceOf = (fromSec: number, toSec: number): AxcutClip | null => {
		if (toSec - fromSec <= 0.0005) return null;
		return {
			...host,
			id: createId("clip"),
			sourceStartSec: toSource(fromSec),
			sourceEndSec: toSource(toSec),
			timelineStartSec: fromSec,
			timelineEndSec: toSec,
		};
	};
	const before = pieceOf(host.timelineStartSec, start);
	const tail = pieceOf(start + used, host.timelineEndSec);

	const take: AxcutClip = {
		id: createId("clip"),
		assetId: input.takeAssetId,
		sourceStartSec: 0,
		sourceEndSec: used,
		timelineStartSec: start,
		timelineEndSec: start + used,
		wordRefs: [],
		origin: input.origin ?? "user",
		reason: "page retake",
	};

	// 原剪辑被切成几块，补录摆在中间；其余剪辑原样保留（它们的绝对时间没变，因为我们没改片长）。
	const rest = document.timeline.clips.filter((clip) => clip.id !== host.id);
	const rebuilt = [...rest, ...(before ? [before] : []), take, ...(tail ? [tail] : [])].sort(
		(a, b) => a.timelineStartSec - b.timelineStartSec || a.timelineEndSec - b.timelineEndSec,
	);

	return {
		document: { ...document, timeline: { ...document.timeline, clips: rebuilt } },
		usedSec: used,
		truncated,
	};
}
