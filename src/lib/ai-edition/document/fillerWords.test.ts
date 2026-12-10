import { describe, expect, it } from "vitest";
import { classifyFillerWord, findHesitationWordIds, markHesitationWords } from "./fillerWords";
import type { AxcutDocument } from "@/lib/ai-edition/schema";

describe("fillerWords", () => {
	it("分两档：纯语气词 / 犹豫词，标点空白不算字", () => {
		expect(classifyFillerWord("嗯")).toBe("filler");
		expect(classifyFillerWord("嗯，")).toBe("filler");
		expect(classifyFillerWord("呃…")).toBe("filler");
		expect(classifyFillerWord("然后")).toBe("hedge");
		expect(classifyFillerWord("就是说")).toBe("hedge");
		expect(classifyFillerWord("你好")).toBeNull();
	});

	it("挑出该素材带标记的词", () => {
		const doc = {
			transcripts: [
				{
					assetId: "a1",
					words: [
						{ id: "w1", text: "嗯", flag: "filler" },
						{ id: "w2", text: "我们" },
					],
				},
			],
		} as unknown as AxcutDocument;
		expect(findHesitationWordIds(doc, "a1")).toEqual(["w1"]);
		expect(findHesitationWordIds(doc, "missing")).toEqual([]);
	});

	it("只打 flag，不产生 trim", () => {
		const doc = {
			project: { primaryAssetId: "a1" },
			transcript: { assetId: "a1", language: "zh", segments: [], words: [] },
			transcripts: [
				{
					assetId: "a1",
					language: "zh",
					segments: [],
					words: [
						{ id: "w1", segmentId: "s1", startSec: 0, endSec: 0.4, text: "嗯" },
						{ id: "w2", segmentId: "s1", startSec: 0.4, endSec: 0.9, text: "然后" },
						{ id: "w3", segmentId: "s1", startSec: 0.9, endSec: 1.2, text: "我们" },
					],
				},
			],
			timeline: { clips: [], trimRanges: [] },
		} as unknown as AxcutDocument;
		const result = markHesitationWords(doc, "a1");
		expect(result.filler).toBe(1);
		expect(result.hedge).toBe(1);
		expect(result.document.transcripts[0].words[0].flag).toBe("filler");
		expect(result.document.transcripts[0].words[1].flag).toBe("hedge");
		expect(result.document.transcripts[0].words[2].flag).toBeUndefined();
		expect(result.document.timeline.trimRanges ?? []).toEqual([]);
	});
});
