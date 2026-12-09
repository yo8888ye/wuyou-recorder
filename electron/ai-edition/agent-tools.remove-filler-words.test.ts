import { describe, expect, it } from "vitest";
import { type AxcutDocument, createEmptyDocument, documentSchema } from "../../src/lib/ai-edition/schema";
import { executeAgentTool } from "./agent-tools";

const FIXTURE_CREATED_AT = "2026-01-01T00:00:00.000Z";

/**
 * 「删除口头禅」本来要靠模型自己读逐字稿、挑 wordId、再调 removeWords，
 * 任何一步断掉用户看到的就是「失败 · 0.0s」，时间线一动不动。
 * 这些用例钉住新的本地路径：词表在这里匹配，一次 removeWords 落地。
 */
function recording(options: {
	durationSec?: number;
	words: Array<[string, number, number]>;
	clips?: Array<{ id: string; from: number; to: number }>;
	trims?: Array<{ id: string; from: number; to: number }>;
	transcript?: boolean;
}): AxcutDocument {
	const base = createEmptyDocument({
		title: "Test",
		projectId: "proj_filler",
		createdAt: FIXTURE_CREATED_AT,
	});
	const durationSec = options.durationSec ?? 60;
	const clips = options.clips ?? [{ id: "clip_1", from: 0, to: durationSec }];
	return documentSchema.parse({
		...base,
		project: { ...base.project, primaryAssetId: "asset_1" },
		assets: [
			{
				id: "asset_1",
				kind: "video",
				label: "Recording",
				originalPath: "C:/videos/rec.mp4",
				durationSec,
			},
		],
		transcripts:
			options.transcript === false
				? []
				: [
						{
							assetId: "asset_1",
							language: "zh",
							segments: [],
							words: options.words.map(([text, startSec, endSec], index) => ({
								id: `word_${index}`,
								segmentId: `seg_${index}`,
								startSec,
								endSec,
								text,
							})),
						},
					],
		timeline: {
			...base.timeline,
			clips: clips.map((clip, index) => ({
				id: clip.id,
				assetId: "asset_1",
				sourceStartSec: clip.from,
				sourceEndSec: clip.to,
				timelineStartSec: clip.from,
				timelineEndSec: clip.to,
				wordRefs: [],
				origin: "user" as const,
				reason: `take ${index + 1}`,
			})),
			trimRanges: (options.trims ?? []).map((trim) => ({
				id: trim.id,
				assetId: "asset_1",
				startSec: trim.from,
				endSec: trim.to,
				reason: "user cut",
				origin: "user" as const,
			})),
		},
	});
}

const SENTENCE: Array<[string, number, number]> = [
	["嗯", 0.2, 0.5],
	["今天", 0.6, 1.0],
	["讲", 1.0, 1.2],
	["呃", 1.4, 1.7],
	["一道", 1.8, 2.2],
	["题", 2.2, 2.4],
];

function payload(result: { resultJson: string }) {
	return JSON.parse(result.resultJson) as {
		fillerCount: number;
		removedSec: number;
		appliedCount?: number;
		skippedAlreadyCut?: number;
		words?: Array<{ text: string; startSec: number; endSec: number }>;
		note?: string;
	};
}

describe("removeFillerWords", () => {
	it("matches the hesitation lexicon and lands the cuts in one call", () => {
		const document = recording({ words: SENTENCE });
		const result = executeAgentTool(document, "removeFillerWords", "{}");
		expect(result.ok).toBe(true);
		const data = payload(result);
		expect(data.fillerCount).toBe(2);
		expect(data.removedSec).toBeCloseTo(0.6, 3);
		expect(data.words?.map((word) => word.text)).toEqual(["嗯", "呃"]);
		expect(result.document?.timeline.trimRanges).toHaveLength(2);
		expect(result.document?.timeline.clips).toHaveLength(1);
		expect(result.summary).toContain("2 处口头禅");
	});

	it("leaves connector words alone unless aggressive or named", () => {
		const words: Array<[string, number, number]> = [
			["嗯", 0.2, 0.5],
			["那个", 0.6, 1.0],
			["我们", 1.1, 1.6],
		];
		const defaultRun = executeAgentTool(recording({ words }), "removeFillerWords", "{}");
		expect(payload(defaultRun).fillerCount).toBe(1);

		const aggressiveRun = executeAgentTool(
			recording({ words }),
			"removeFillerWords",
			JSON.stringify({ aggressive: true }),
		);
		expect(payload(aggressiveRun).words?.map((word) => word.text)).toEqual(["嗯", "那个"]);

		const namedRun = executeAgentTool(
			recording({ words }),
			"removeFillerWords",
			JSON.stringify({ words: ["我们"] }),
		);
		// `words` 是在默认词表上追加，所以「嗯」仍然会被剪。
		expect(payload(namedRun).words?.map((word) => word.text)).toEqual(["嗯", "我们"]);
	});

	it("does not modify the timeline on dryRun", () => {
		const document = recording({ words: SENTENCE });
		const result = executeAgentTool(document, "removeFillerWords", JSON.stringify({ dryRun: true }));
		expect(payload(result).fillerCount).toBe(2);
		expect(result.document).toBeUndefined();
	});

	it("skips words already covered by a trim instead of failing the whole call", () => {
		const document = recording({
			words: SENTENCE,
			trims: [{ id: "trim_1", from: 0.1, to: 0.6 }],
		});
		const result = executeAgentTool(document, "removeFillerWords", "{}");
		expect(result.ok).toBe(true);
		const data = payload(result);
		expect(data.fillerCount).toBe(1);
		expect(data.skippedAlreadyCut).toBe(1);
		expect(result.document?.timeline.trimRanges).toHaveLength(2);
	});

	it("says so when the transcript is missing", () => {
		const result = executeAgentTool(recording({ words: SENTENCE, transcript: false }), "removeFillerWords", "{}");
		expect(result.ok).toBe(false);
		expect(result.resultJson).toContain("还没有字幕");
	});

	it("reports an honest zero when nothing matches", () => {
		const result = executeAgentTool(
			recording({ words: [["今天", 0.2, 0.6]] }),
			"removeFillerWords",
			"{}",
		);
		expect(result.ok).toBe(true);
		expect(payload(result).appliedCount).toBe(0);
		expect(payload(result).note).toContain("没有匹配到");
	});
});
