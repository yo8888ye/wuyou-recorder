import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { withTranscript } from "./transcript";

/**
 * 转录一落地就把口头禅**高亮**出来（只标记，不剪掉）。
 *
 * 两档：
 *  - filler（纯语气词）：嗯/恩/呃/啊/哦/额/唉/诶/哎/唔，基本是噪声，橙色高亮；
 *  - hedge（犹豫词）：然后/就是/就是说/那个/那么/其实，常是正常句子的一部分，
 *    只做淡色高亮提示，剪不剪由用户点。
 *
 * 标记只写 word.flag，不产生 trim：时间线、预览、导出都不动。
 */
const FILLER_WORDS = new Set([
	"嗯",
	"恩",
	"呃",
	"啊",
	"哦",
	"额",
	"唉",
	"诶",
	"哎",
	"唔",
	"嗯嗯",
	"呃呃",
	"啊啊",
	"哦哦",
]);

const HEDGE_WORDS = new Set(["然后", "就是", "就是说", "那个", "那么", "其实", "接下来", "所以说"]);

/** 去掉标点、空白与符号再比对：ASR 常把 「嗯，」/「呃…」带上标点。 */
export function normalizeFillerToken(text: string): string {
	return text.replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
}

export type FillerKind = "filler" | "hedge";

/** 这个词属于哪一档候选；都不属于返回 null。 */
export function classifyFillerWord(text: string): FillerKind | null {
	const token = normalizeFillerToken(text);
	if (token.length === 0) return null;
	if (FILLER_WORDS.has(token)) return "filler";
	if (HEDGE_WORDS.has(token)) return "hedge";
	return null;
}

/** 兼容旧叫法：只问「是不是纯语气词」。 */
export function isHesitationWord(text: string): boolean {
	return classifyFillerWord(text) === "filler";
}

/** 这份文档里该素材所有带标记的词 id（两档都算）。 */
export function findHesitationWordIds(document: AxcutDocument, assetId: string): string[] {
	const transcripts = document.transcripts ?? [];
	const transcript =
		transcripts.find((t) => t.assetId === assetId) ??
		(document.transcript?.assetId === assetId ? document.transcript : undefined);
	if (!transcript) return [];
	return transcript.words.filter((word) => word.flag !== undefined).map((word) => word.id);
}

/** 给该素材的词打上 flag，返回新文档与两档各自的个数。不产生 trim。 */
export function markHesitationWords(
	document: AxcutDocument,
	assetId: string,
): { document: AxcutDocument; filler: number; hedge: number } {
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) return { document, filler: 0, hedge: 0 };
	let filler = 0;
	let hedge = 0;
	const words = transcript.words.map((word) => {
		if (word.flag) return word;
		const kind = classifyFillerWord(word.text);
		if (!kind) return word;
		if (kind === "filler") filler += 1;
		else hedge += 1;
		return { ...word, flag: kind };
	});
	if (filler + hedge === 0) return { document, filler: 0, hedge: 0 };
	return { document: withTranscript(document, { ...transcript, words }), filler, hedge };
}
