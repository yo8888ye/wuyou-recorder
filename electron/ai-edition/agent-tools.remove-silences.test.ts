import { describe, expect, it } from "vitest";
import { type AxcutDocument, createEmptyDocument, documentSchema } from "../../src/lib/ai-edition/schema";
import { executeAgentTool } from "./agent-tools";

const FIXTURE_CREATED_AT = "2026-01-01T00:00:00.000Z";

/**
 * 「去除静音」曾经是一条三次模型往返的链：读字幕 → 模型自己算区间 → addTrims。
 * 任何一环断掉，用户看到的就是「失败 · 0.0s」，而时间线根本没动过。
 * 这些用例把新的本地路径钉死：区间由代码算，一次调用落地，且不削字。
 */
function recording(options: {
	durationSec?: number;
	speech: Array<[number, number]>;
	clips?: Array<{ id: string; from: number; to: number }>;
	trims?: Array<{ id: string; from: number; to: number }>;
	transcript?: boolean;
}): AxcutDocument {
	const base = createEmptyDocument({
		title: "Test",
		projectId: "proj_silence",
		createdAt: FIXTURE_CREATED_AT,
	});
	const durationSec = options.durationSec ?? 60;
	const clips =
		options.clips ??
		[
			{ id: "clip_1", from: 0, to: 30 },
			{ id: "clip_2", from: 30, to: durationSec },
		];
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
							segments: options.speech.map(([startSec, endSec], index) => ({
								id: `seg_${index}`,
								kind: "speech" as const,
								startSec,
								endSec,
								text: "讲",
								wordIds: [],
							})),
							words: [],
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

function cuts(result: { resultJson: string }) {
	return JSON.parse(result.resultJson) as {
		silenceCount: number;
		removedSec: number;
		appliedCount?: number;
		ranges: Array<{ clipId: string; startSec: number; endSec: number }>;
	};
}

describe("removeSilences", () => {
	it("finds the gaps itself and lands them as trims in one call", () => {
		const document = recording({
			speech: [
				[0, 5],
				[10, 20],
				[25, 40],
			],
		});
		const result = executeAgentTool(document, "removeSilences", "{}");
		expect(result.ok).toBe(true);
		const payload = cuts(result);
		// 5–10、20–25、40–60 三段，两端各留 0.15 秒呼吸。
		expect(payload.silenceCount).toBe(3);
		expect(payload.ranges).toEqual([
			{ clipId: "clip_1", startSec: 5.15, endSec: 9.85 },
			{ clipId: "clip_1", startSec: 20.15, endSec: 24.85 },
			{ clipId: "clip_2", startSec: 40.15, endSec: 59.85 },
		]);
		expect(result.document?.timeline.trimRanges).toHaveLength(3);
		expect(result.summary).toContain("3 段静音");
	});

	it("leaves short pauses alone unless asked", () => {
		const document = recording({
			durationSec: 10,
			clips: [{ id: "clip_1", from: 0, to: 10 }],
			speech: [
				[0, 5],
				[5.4, 10],
			],
		});
		const quiet = executeAgentTool(document, "removeSilences", "{}");
		expect(quiet.ok).toBe(true);
		expect(cuts(quiet).silenceCount).toBe(0);

		const eager = executeAgentTool(document, "removeSilences", JSON.stringify({ minSilenceSec: 0.3 }));
		expect(cuts(eager).silenceCount).toBe(1);
	});

	it("does not cut a span that is already cut", () => {
		const document = recording({
			speech: [
				[0, 5],
				[10, 20],
			],
			trims: [{ id: "trim_1", from: 5, to: 7 }],
		});
		const result = executeAgentTool(document, "removeSilences", "{}");
		expect(result.ok).toBe(true);
		const payload = cuts(result);
		// 5–10 的静音前半段已经被剪掉，只剩 7–9.85 需要落。
		expect(payload.ranges).toEqual([
			{ clipId: "clip_1", startSec: 7, endSec: 9.85 },
			{ clipId: "clip_1", startSec: 20.15, endSec: 30 },
			{ clipId: "clip_2", startSec: 30, endSec: 59.85 },
		]);
	});

	it("splits a pause that straddles two clips instead of guessing one", () => {
		const document = recording({
			speech: [
				[0, 28],
				[32, 40],
			],
		});
		const result = executeAgentTool(document, "removeSilences", "{}");
		// 一段静音跨了两个片段的接缝：两边各剪自己那一半，接缝处不额外留白。
		expect(cuts(result).ranges.slice(0, 2)).toEqual([
			{ clipId: "clip_1", startSec: 28.15, endSec: 30 },
			{ clipId: "clip_2", startSec: 30, endSec: 31.85 },
		]);
	});

	it("dryRun reports the plan and changes nothing", () => {
		const document = recording({
			speech: [
				[0, 5],
				[10, 20],
			],
		});
		const result = executeAgentTool(document, "removeSilences", JSON.stringify({ dryRun: true }));
		expect(result.ok).toBe(true);
		expect(result.document).toBeUndefined();
		expect(cuts(result).silenceCount).toBeGreaterThan(0);
	});

	it("refuses with a reason the user can act on when the recording has no transcript", () => {
		const document = recording({ speech: [[0, 5]], transcript: false });
		const result = executeAgentTool(document, "removeSilences", "{}");
		expect(result.ok).toBe(false);
		expect(JSON.parse(result.resultJson).error).toContain("立即转录");
	});
});
