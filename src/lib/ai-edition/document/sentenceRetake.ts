import type { AxcutClip, AxcutDocument, AxcutTranscript, AxcutWord } from "../schema";
import { createId } from "./ids";

/**
 * 句级重录：重说「一句话」，不是重说一整页。
 *
 * 和「重录这一页」（slideRetake.ts）的区别只有一处：**时长**。
 * 一页的长度由 PPT 翻页时间决定，补录多长都得塞回原来的页长；一句话的长度
 * 是这句话自己占的时间，补录和原句几乎不会一样长。如果照页的做法把补录硬塞
 * 回原句的秒数，等于强制变速；差 2 倍以上听着就不像人说话了。
 *
 * 所以这里走「**等长换句**」：把补录变速到原句的时长再放回去。
 * 换来的是——时间线一个像素都不动：后面的剪辑、缩放、标注、页标记、字幕、
 * 音频轨全都还在原位，一句说错不会让整节课后面错位。变速倍数限制在
 * 0.62 ~ 1.6 之间（大约 ±60%），超出就请老师照原句的语速再说一遍，
 * 而不是做出一段听起来滑稽的快放/慢放。
 */
export const SENTENCE_FIT_MAX = 1.6;
export const SENTENCE_FIT_MIN = 0.62;

/** 句子收尾：中英文句末标点。逗号、顿号不算——那是同一句里的停顿。 */
const SENTENCE_END = /[。！？!?…；;：:.]\s*$/u;

export interface SentenceRange {
	/** 资产内的源秒（与 word.startSec 同一坐标系）。 */
	startSec: number;
	endSec: number;
	words: AxcutWord[];
}

/**
 * 按标点把词流切句，返回 `sec` 所在的那一句（资产源秒坐标）。
 *
 * 没有句末标点的尾巴也算一句：ASR 常常整段不给标点，那种情况下「一句」
 * 就是整段，行为退化成「重说这一段」，而不是什么都不给。
 */
export function sentenceAt(words: readonly AxcutWord[], sec: number): SentenceRange | null {
	if (words.length === 0) return null;
	const sorted = [...words].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
	const groups: AxcutWord[][] = [];
	let current: AxcutWord[] = [];
	for (const word of sorted) {
		current.push(word);
		if (SENTENCE_END.test(word.text)) {
			groups.push(current);
			current = [];
		}
	}
	if (current.length > 0) groups.push(current);

	const bounded = (group: AxcutWord[]) => ({
		startSec: group[0]?.startSec ?? 0,
		endSec: group.reduce((max, word) => Math.max(max, word.endSec), group[0]?.startSec ?? 0),
	});

	let fallback: SentenceRange | null = null;
	for (const group of groups) {
		const range = bounded(group);
		if (!fallback) fallback = { ...range, words: group };
		if (sec >= range.startSec - 1e-6 && sec <= range.endSec + 1e-6) {
			return { ...range, words: group };
		}
		// 落在两句之间的空隙里：取刚过去的那一句。
		if (sec > range.endSec) fallback = { ...range, words: group };
	}
	return fallback;
}

export interface SpliceSentenceInput {
	/** 这句话在时间线上的区间（秒）。 */
	startSec: number;
	endSec: number;
	/** 补录那条视频的资产 id 与自然片长。 */
	takeAssetId: string;
	takeDurationSec: number;
	origin?: AxcutClip["origin"];
}

export interface SpliceSentenceResult {
	status: "ok" | "too-long" | "too-short" | "no-clip";
	document: AxcutDocument;
	/** 原句时长（秒）。 */
	sentenceSec: number;
	/** 补录自然时长（秒）。 */
	takeSec: number;
	/** 实际用的变速倍数：补录时长 / 原句时长。>1 是放慢，<1 是加快。 */
	speed: number;
}

function clipAt(document: AxcutDocument, sec: number): AxcutClip | null {
	const clips = document.timeline.clips;
	for (const clip of clips) {
		if (sec >= clip.timelineStartSec - 1e-6 && sec < clip.timelineEndSec + 1e-6) return clip;
	}
	const last = clips[clips.length - 1];
	if (last && Math.abs(sec - last.timelineEndSec) <= 1e-6) return last;
	return null;
}

/**
 * 把 [startSec, endSec) 这一句换成补录那一条，**保持原句时长**。
 *
 * 剪辑的播放速度由「源时长 / 时间线时长」隐含决定（和剪裁、变速的既有约定一致），
 * 所以这里把补录的 sourceEndSec 写成它的自然片长、timelineEndSec 写成原句的
 * 结束时间，就是一次等长变速，别的什么都不用改。
 */
export function spliceSentenceWithTake(
	document: AxcutDocument,
	input: SpliceSentenceInput,
): SpliceSentenceResult {
	const sentenceSec = Math.max(0, input.endSec - input.startSec);
	const takeSec = Math.max(0, input.takeDurationSec);
	const unchanged = (status: SpliceSentenceResult["status"]): SpliceSentenceResult => ({
		status,
		document,
		sentenceSec,
		takeSec,
		speed: sentenceSec > 0 ? takeSec / sentenceSec : 0,
	});

	if (sentenceSec <= 0.05 || takeSec <= 0.05) return unchanged("no-clip");

	const host = clipAt(document, input.startSec);
	if (!host) return unchanged("no-clip");
	// 一句话不会跨两条剪辑；跨了就只认这条剪辑内的部分（和页面重录同一条约定）。
	const start = input.startSec;
	const end = Math.min(input.endSec, host.timelineEndSec);
	const len = end - start;
	if (len <= 0.05) return unchanged("no-clip");

	const speed = takeSec / len;
	if (speed > SENTENCE_FIT_MAX) return unchanged("too-long");
	if (speed < SENTENCE_FIT_MIN) return unchanged("too-short");

	const toSource = (sec: number) => host.sourceStartSec + (sec - host.timelineStartSec);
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
	const tail = pieceOf(end, host.timelineEndSec);

	const take: AxcutClip = {
		id: createId("clip"),
		assetId: input.takeAssetId,
		sourceStartSec: 0,
		sourceEndSec: takeSec,
		timelineStartSec: start,
		timelineEndSec: end,
		wordRefs: [],
		origin: input.origin ?? "user",
		reason: "sentence retake",
	};

	const rest = document.timeline.clips.filter((clip) => clip.id !== host.id);
	const rebuilt = [...rest, ...(before ? [before] : []), take, ...(tail ? [tail] : [])].sort(
		(a, b) => a.timelineStartSec - b.timelineStartSec || a.timelineEndSec - b.timelineEndSec,
	);

	return {
		status: "ok",
		document: { ...document, timeline: { ...document.timeline, clips: rebuilt } },
		sentenceSec,
		takeSec,
		speed,
	};
}

/**
 * 时间线上的 [startSec, endSec) 在素材里对应哪一段。
 *
 * 句级重录要搬词，而词的时间戳是**资产源秒**，不是时间线秒——剪辑有剪裁和变速，
 * 两者不能混。这里按和 spliceSentenceWithTake 完全一样的匀速约定换算一次。
 */
export function sourceRangeOnTimeline(
	document: AxcutDocument,
	startSec: number,
	endSec: number,
): { assetId: string; sourceStartSec: number; sourceEndSec: number } | null {
	const host = clipAt(document, startSec);
	if (!host) return null;
	const end = Math.min(endSec, host.timelineEndSec);
	if (end - startSec <= 0.05) return null;
	const toSource = (sec: number) => host.sourceStartSec + (sec - host.timelineStartSec);
	return {
		assetId: host.assetId,
		sourceStartSec: toSource(startSec),
		sourceEndSec: toSource(end),
	};
}

export interface CarryWordsInput {
	/** 被换掉的那段素材。 */
	sourceAssetId: string;
	/** 被换掉的那一段，用**资产源秒**（词的时间戳就是这个坐标）。 */
	sourceStartSec: number;
	sourceEndSec: number;
	takeAssetId: string;
	takeDurationSec: number;
}

/**
 * 把被换掉那一句的转写词搬到补录上，按比例重新计时。
 *
 * 不搬的话，那句话重录完就从字幕/转录面板上消失了——补录是条新片子，
 * 还没转录过。老师看到的是「我明明重说了，字幕里这句却空了」，比留着
 * 一句时间略有偏差的字幕差得多。文字没变（他重说的就是这句话），
 * 变的只是它落在补录里的位置，所以只做比例映射，不重跑 ASR。
 */
export function carrySentenceWords(document: AxcutDocument, input: CarryWordsInput): AxcutDocument {
	const takeSec = Math.max(0, input.takeDurationSec);
	if (takeSec <= 0) return document;
	const source = document.transcripts.find((item) => item.assetId === input.sourceAssetId);
	if (!source) return document;
	const srcStart = Math.max(0, input.sourceStartSec);
	const srcEnd = Math.max(srcStart, input.sourceEndSec);
	const srcLen = srcEnd - srcStart;
	if (srcLen <= 0.0005) return document;

	const carried = source.words.filter(
		(word) => word.endSec > srcStart + 1e-6 && word.startSec < srcEnd - 1e-6,
	);
	if (carried.length === 0) return document;

	const scale = takeSec / srcLen;
	const mapWord = (word: AxcutWord): AxcutWord => {
		const from = Math.max(word.startSec, srcStart);
		const to = Math.min(word.endSec, srcEnd);
		return {
			...word,
			id: createId("word"),
			segmentId: "",
			startSec: Math.max(0, (from - srcStart) * scale),
			endSec: Math.max(0, (to - srcStart) * scale),
		};
	};
	const words = carried.map(mapWord).sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
	const segmentId = createId("seg");
	const filled = words.map((word) => ({ ...word, segmentId }));

	const segment = {
		id: segmentId,
		kind: "speech" as const,
		startSec: 0,
		endSec: Math.max(
			takeSec,
			filled.reduce((max, word) => Math.max(max, word.endSec), 0),
		),
		text: filled.map((word) => word.text).join(""),
		wordIds: filled.map((word) => word.id),
	};

	const transcript: AxcutTranscript = {
		assetId: input.takeAssetId,
		language: source.language,
		segments: [segment],
		words: filled,
	};

	const transcripts = document.transcripts.filter((item) => item.assetId !== input.takeAssetId);
	return { ...document, transcripts: [...transcripts, transcript] };
}
