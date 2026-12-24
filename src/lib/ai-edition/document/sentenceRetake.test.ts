import { describe, expect, it } from "vitest";
import { type AxcutDocument, createEmptyDocument } from "../schema";
import { carrySentenceWords, sentenceAt, spliceSentenceWithTake } from "./sentenceRetake";

function makeDoc(): AxcutDocument {
	const base = createEmptyDocument({ title: "Test", projectId: "proj_sentence" });
	const asset = {
		id: "asset_1",
		kind: "video" as const,
		label: "Recording",
		originalPath: "C:/videos/rec.mp4",
		durationSec: 120,
		cameraTrack: null,
	};
	const take = {
		...asset,
		id: "asset_take",
		label: "Retake",
		originalPath: "C:/videos/retake.mp4",
		durationSec: 6,
	};
	return {
		...base,
		project: { ...base.project, primaryAssetId: asset.id },
		assets: [asset, take],
		timeline: {
			...base.timeline,
			clips: [
				{
					id: "clip_main",
					assetId: asset.id,
					sourceStartSec: 0,
					sourceEndSec: 120,
					timelineStartSec: 0,
					timelineEndSec: 120,
					wordRefs: [],
					origin: "system" as const,
					reason: "",
				},
			],
		},
	};
}

function word(id: string, text: string, startSec: number, endSec: number) {
	return { id, segmentId: "seg_1", startSec, endSec, text };
}

describe("sentenceAt", () => {
	const words = [
		word("w1", "同学", 0, 1),
		word("w2", "们好。", 1, 2),
		word("w3", "今天", 2.4, 3.2),
		word("w4", "讲函数。", 3.2, 4.6),
		word("w5", "没有句号的尾巴", 5, 7),
	];

	it("按句末标点切句，取播放头所在的那一句", () => {
		const range = sentenceAt(words, 1.2);
		expect(range?.startSec).toBe(0);
		expect(range?.endSec).toBeCloseTo(2, 5);
		expect(range?.words.map((item) => item.text)).toEqual(["同学", "们好。"]);
	});

	it("落在两句之间拿刚过去的那一句，而不是下一句", () => {
		const range = sentenceAt(words, 2.2);
		expect(range?.words.map((item) => item.text)).toEqual(["同学", "们好。"]);
	});

	it("没有句末标点的尾巴也算一句，不会返回空", () => {
		const range = sentenceAt(words, 6);
		expect(range?.startSec).toBe(5);
		expect(range?.endSec).toBe(7);
	});

	it("空词流返回 null", () => {
		expect(sentenceAt([], 1)).toBeNull();
	});
});

describe("spliceSentenceWithTake", () => {
	it("等长换句：片长一点不变，后面所有东西都不用动", () => {
		const doc = makeDoc();
		const result = spliceSentenceWithTake(doc, {
			startSec: 10,
			endSec: 13,
			takeAssetId: "asset_take",
			takeDurationSec: 3.4,
		});
		expect(result.status).toBe("ok");
		const total = result.document.timeline.clips.reduce(
			(max, clip) => Math.max(max, clip.timelineEndSec),
			0,
		);
		expect(total).toBeCloseTo(120, 5);
		const take = result.document.timeline.clips.find((clip) => clip.assetId === "asset_take");
		expect(take?.timelineStartSec).toBe(10);
		expect(take?.timelineEndSec).toBe(13);
		// 源片长就是自然片长：时间线比它短就是一次变速。
		expect(take?.sourceEndSec).toBeCloseTo(3.4, 5);
		expect(result.speed).toBeCloseTo(3.4 / 3, 5);
	});

	it("前后两块从原剪辑切出来，接着原素材", () => {
		const doc = makeDoc();
		const result = spliceSentenceWithTake(doc, {
			startSec: 10,
			endSec: 13,
			takeAssetId: "asset_take",
			takeDurationSec: 3,
		});
		const clips = result.document.timeline.clips;
		const head = clips.find((clip) => clip.timelineStartSec === 0);
		const tail = clips.find((clip) => clip.assetId === "asset_1" && clip.timelineStartSec === 13);
		expect(head?.timelineEndSec).toBe(10);
		expect(tail?.timelineEndSec).toBe(120);
		expect(clips).toHaveLength(3);
	});

	it("补录差太多（超过 1.6 倍）不硬拉，交给用户重说", () => {
		const doc = makeDoc();
		const result = spliceSentenceWithTake(doc, {
			startSec: 10,
			endSec: 12,
			takeAssetId: "asset_take",
			takeDurationSec: 5.2,
		});
		expect(result.status).toBe("too-long");
		expect(result.document).toBe(doc);
	});

	it("补录短太多（不足 0.62 倍）也不硬压", () => {
		const doc = makeDoc();
		const result = spliceSentenceWithTake(doc, {
			startSec: 10,
			endSec: 20,
			takeAssetId: "asset_take",
			takeDurationSec: 4,
		});
		expect(result.status).toBe("too-short");
		expect(result.document).toBe(doc);
	});

	it("起点不在任何剪辑里就当没这回事", () => {
		const doc = makeDoc();
		const result = spliceSentenceWithTake(doc, {
			startSec: 200,
			endSec: 203,
			takeAssetId: "asset_take",
			takeDurationSec: 3,
		});
		expect(result.status).toBe("no-clip");
	});
});

describe("carrySentenceWords", () => {
	it("把被换掉那句的词按比例搬到补录上，字幕不会空", () => {
		const doc: AxcutDocument = {
			...makeDoc(),
			transcripts: [
				{
					assetId: "asset_1",
					language: "zh",
					segments: [],
					words: [word("w1", "这句", 10, 11), word("w2", "说错了。", 11, 13)],
				},
			],
		};
		const next = carrySentenceWords(doc, {
			sourceAssetId: "asset_1",
			sourceStartSec: 10,
			sourceEndSec: 13,
			takeAssetId: "asset_take",
			takeDurationSec: 3,
		});
		const take = next.transcripts.find((item) => item.assetId === "asset_take");
		expect(take?.words.map((item) => item.text)).toEqual(["这句", "说错了。"]);
		expect(take?.words[0]?.startSec).toBeCloseTo(0, 5);
		expect(take?.words[1]?.endSec).toBeCloseTo(3, 5);
		expect(take?.segments[0]?.wordIds).toEqual(take?.words.map((item) => item.id));
	});

	it("原素材没有转写就什么都不加", () => {
		const doc = makeDoc();
		const next = carrySentenceWords(doc, {
			sourceAssetId: "asset_1",
			sourceStartSec: 10,
			sourceEndSec: 13,
			takeAssetId: "asset_take",
			takeDurationSec: 3,
		});
		expect(next).toBe(doc);
	});
});
