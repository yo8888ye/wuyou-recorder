import { describe, expect, it } from "vitest";
import { type AxcutDocument, createEmptyDocument } from "../schema";
import { replacePageWithTake } from "./slideRetake";

function makeDoc(): AxcutDocument {
	const base = createEmptyDocument({ title: "Test", projectId: "proj_retake" });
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
		durationSec: 40,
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

function clipsOf(doc: AxcutDocument) {
	return doc.timeline.clips.map((clip) => ({
		asset: clip.assetId,
		from: clip.sourceStartSec,
		to: clip.sourceEndSec,
		tl: [clip.timelineStartSec, clip.timelineEndSec],
	}));
}

function totalLength(doc: AxcutDocument): number {
	return doc.timeline.clips.reduce((max, clip) => Math.max(max, clip.timelineEndSec), 0);
}

describe("replacePageWithTake", () => {
	it("补录比这一页长：按页面长度截取，片长一点不变", () => {
		const doc = makeDoc();
		const result = replacePageWithTake(doc, {
			startSec: 30,
			endSec: 50,
			takeAssetId: "asset_take",
			takeDurationSec: 40,
		});
		expect(result.usedSec).toBe(20);
		expect(result.truncated).toBe(true);
		expect(totalLength(result.document)).toBe(120);
		expect(clipsOf(result.document)).toEqual([
			{ asset: "asset_1", from: 0, to: 30, tl: [0, 30] },
			{ asset: "asset_take", from: 0, to: 20, tl: [30, 50] },
			{ asset: "asset_1", from: 50, to: 120, tl: [50, 120] },
		]);
	});

	it("补录比这一页短：剩下的时间接回原素材，不留空白", () => {
		const doc = makeDoc();
		const result = replacePageWithTake(doc, {
			startSec: 30,
			endSec: 50,
			takeAssetId: "asset_take",
			takeDurationSec: 8,
		});
		expect(result.usedSec).toBe(8);
		expect(result.truncated).toBe(false);
		expect(totalLength(result.document)).toBe(120);
		expect(clipsOf(result.document)).toEqual([
			{ asset: "asset_1", from: 0, to: 30, tl: [0, 30] },
			{ asset: "asset_take", from: 0, to: 8, tl: [30, 38] },
			{ asset: "asset_1", from: 38, to: 120, tl: [38, 120] },
		]);
	});

	it("长度正好的时候就是干干净净一刀换掉", () => {
		const doc = makeDoc();
		const result = replacePageWithTake(doc, {
			startSec: 30,
			endSec: 50,
			takeAssetId: "asset_take",
			takeDurationSec: 20,
		});
		expect(clipsOf(result.document)).toEqual([
			{ asset: "asset_1", from: 0, to: 30, tl: [0, 30] },
			{ asset: "asset_take", from: 0, to: 20, tl: [30, 50] },
			{ asset: "asset_1", from: 50, to: 120, tl: [50, 120] },
		]);
	});

	it("第一页（从 0 开始）：不留零长度的开头", () => {
		const doc = makeDoc();
		const result = replacePageWithTake(doc, {
			startSec: 0,
			endSec: 25,
			takeAssetId: "asset_take",
			takeDurationSec: 25,
		});
		expect(clipsOf(result.document)).toEqual([
			{ asset: "asset_take", from: 0, to: 25, tl: [0, 25] },
			{ asset: "asset_1", from: 25, to: 120, tl: [25, 120] },
		]);
	});

	it("页面末端超出这条剪辑时夹在剪辑末端，不越界到下一段", () => {
		const doc = makeDoc();
		const second = {
			id: "clip_second",
			assetId: "asset_1",
			sourceStartSec: 120,
			sourceEndSec: 140,
			timelineStartSec: 120,
			timelineEndSec: 140,
			wordRefs: [],
			origin: "user" as const,
			reason: "",
		};
		const withTwo: AxcutDocument = {
			...doc,
			timeline: { ...doc.timeline, clips: [...doc.timeline.clips, second] },
		};
		const result = replacePageWithTake(withTwo, {
			startSec: 100,
			endSec: 125,
			takeAssetId: "asset_take",
			takeDurationSec: 40,
		});
		// 只换到 120 为止，后面的 clip_second 原样保留。
		expect(result.usedSec).toBe(20);
		expect(clipsOf(result.document)).toContainEqual({
			asset: "asset_1",
			from: 120,
			to: 140,
			tl: [120, 140],
		});
	});

	it("时间落在空处（没有剪辑）时什么都不改", () => {
		const doc = makeDoc();
		const result = replacePageWithTake(doc, {
			startSec: 200,
			endSec: 210,
			takeAssetId: "asset_take",
			takeDurationSec: 10,
		});
		expect(result.usedSec).toBe(0);
		expect(result.document).toBe(doc);
	});

	it("零长度页面 / 零长度补录都是空操作", () => {
		const doc = makeDoc();
		expect(
			replacePageWithTake(doc, {
				startSec: 30,
				endSec: 30,
				takeAssetId: "asset_take",
				takeDurationSec: 10,
			}).document,
		).toBe(doc);
		expect(
			replacePageWithTake(doc, {
				startSec: 30,
				endSec: 40,
				takeAssetId: "asset_take",
				takeDurationSec: 0,
			}).document,
		).toBe(doc);
	});
});
