import { describe, expect, it } from "vitest";
import { addLayoutChange, sampleLayoutRegionsAt, setCameraTransitionSec } from "../document/layout";
import { createEmptyDocument } from "../schema";
import {
	cameraFxAt,
	cameraRestorePreset,
	cameraTransitionAt,
	cameraVisibilitySegments,
	cameraVisibleAt,
	DEFAULT_CAMERA_TRANSITION_SEC,
	setCameraFxAt,
	setCameraVisibleAt,
	showsCameraOnPage,
} from "./cameraVisibility";

function document() {
	const doc = createEmptyDocument({ title: "Camera", projectId: "camera" });
	doc.timeline.clips = [
		{
			id: "a",
			assetId: "asset",
			sourceStartSec: 0,
			sourceEndSec: 10,
			timelineStartSec: 0,
			timelineEndSec: 10,
			wordRefs: [],
			origin: "user",
			reason: "",
		},
		{
			id: "b",
			assetId: "asset",
			sourceStartSec: 10,
			sourceEndSec: 20,
			timelineStartSec: 10,
			timelineEndSec: 20,
			wordRefs: [],
			origin: "user",
			reason: "",
		},
	];
	return doc;
}

describe("camera visibility over the layout partition", () => {
	it("reads visible everywhere in a project that never touched the layout", () => {
		const doc = document();
		expect(cameraVisibilitySegments(doc)).toEqual([
			{ startSec: 0, endSec: 20, visible: true, ids: expect.any(Array) },
		]);
		expect(cameraVisibleAt(doc, 9)).toBe(true);
	});

	it("merges touching runs of the same state across clip boundaries", () => {
		let doc = document();
		doc = addLayoutChange(doc, 5, "dual-frame");
		const segments = cameraVisibilitySegments(doc);
		expect(segments.map((s) => [s.startSec, s.endSec, s.visible])).toEqual([[0, 20, true]]);
	});

	it("hides from the given time and shows again where asked", () => {
		let doc = document();
		doc = setCameraVisibleAt(doc, 4, false);
		expect(cameraVisibleAt(doc, 3.9)).toBe(true);
		expect(cameraVisibleAt(doc, 4)).toBe(false);
		expect(cameraVisibleAt(doc, 19)).toBe(false);

		doc = setCameraVisibleAt(doc, 12, true);
		expect(cameraVisibleAt(doc, 11)).toBe(false);
		expect(cameraVisibleAt(doc, 12)).toBe(true);
		expect(cameraVisibilitySegments(doc).map((s) => [s.startSec, s.endSec, s.visible])).toEqual([
			[0, 4, true],
			[4, 12, false],
			[12, 20, true],
		]);
	});

	it("restores the project's own preset rather than a hard-coded one", () => {
		const doc = document();
		doc.legacyEditor = { ...doc.legacyEditor, webcamLayoutPreset: "camera-only" };
		expect(cameraRestorePreset(doc)).toBe("camera-only");
		// A project parked on "no-webcam" still comes back on a real layout.
		doc.legacyEditor = { ...doc.legacyEditor, webcamLayoutPreset: "no-webcam" };
		expect(cameraRestorePreset(doc)).toBe("picture-in-picture");
	});

	it("ignores a time that is not a number", () => {
		const doc = document();
		expect(setCameraVisibleAt(doc, Number.NaN, false)).toBe(doc);
	});

	it("carries the chosen duration on the mark, and the renderer samples it", () => {
		let doc = document();
		doc = setCameraVisibleAt(doc, 4, false, 0.8);
		expect(cameraTransitionAt(doc, 5)).toBeCloseTo(0.8, 5);
		// Half-way through the 0.8 s window the sampled progress is mid-dissolve, not snap.
		const sample = sampleLayoutRegionsAt(doc.layoutRegions ?? [], 4.4, "picture-in-picture");
		expect(sample.progress).toBeGreaterThan(0);
		expect(sample.progress).toBeLessThan(1);
	});

	it("retimes an existing mark without moving it", () => {
		let doc = document();
		doc = setCameraVisibleAt(doc, 4, false, 0.2);
		doc = setCameraTransitionSec(doc, 4, 1.5);
		expect(cameraTransitionAt(doc, 4.2)).toBeCloseTo(1.5, 5);
		expect(cameraVisibleAt(doc, 4.2)).toBe(false);
		expect(cameraVisibilitySegments(doc)[1].startSec).toBe(4);
	});

	it("defaults to the shared starting duration", () => {
		const doc = document();
		expect(cameraTransitionAt(doc, 1)).toBeCloseTo(DEFAULT_CAMERA_TRANSITION_SEC, 5);
	});

	it("carries the whole transition (effect, easing, amount) with the mark", () => {
		let doc = document();
		doc = setCameraVisibleAt(doc, 2, false, 0.35);
		doc = setCameraVisibleAt(doc, 6, true, {
			durationSec: 0.6,
			effect: "pop",
			easing: "spring",
			amount: 0.5,
		});
		const fx = cameraFxAt(doc, 6.2);
		expect(fx?.effect).toBe("pop");
		expect(fx?.easing).toBe("spring");
		expect(fx?.amount).toBeCloseTo(0.5, 5);
	});

	it("restyles a mark without moving it", () => {
		let doc = document();
		doc = setCameraVisibleAt(doc, 4, false, 0.35);
		doc = setCameraFxAt(doc, 4, {
			durationSec: 0.9,
			effect: "blur",
			easing: "out",
			amount: 0.3,
		});
		expect(cameraFxAt(doc, 4.5)?.effect).toBe("blur");
		expect(cameraVisibilitySegments(doc)[1].startSec).toBe(4);
	});

	it("录的时候没开摄像头的那一页不算有人像", () => {
		let doc = document();
		// 第二页（10–20s）录的时候摄像头关着：这一页不该出现摄像头图标。
		doc = addLayoutChange(doc, 10, "no-webcam");
		expect(showsCameraOnPage(doc, 0, 10)).toBe(true);
		expect(showsCameraOnPage(doc, 10, 20)).toBe(false);
	});

	it("用页级开关关掉人像的页，图标留着能再打开", () => {
		let doc = document();
		// 页级开关的动作就是页首/页尾各一刀，这里照它真实写出来。
		doc = setCameraVisibleAt(doc, 0, false);
		doc = setCameraVisibleAt(doc, 10, true);
		expect(cameraVisibleAt(doc, 5)).toBe(false);
		expect(showsCameraOnPage(doc, 0, 10)).toBe(true);
		expect(showsCameraOnPage(doc, 10, 20)).toBe(true);
	});

	it("没有布局数据的工程当作有人像，图标照旧", () => {
		const doc = createEmptyDocument({ title: "Empty", projectId: "empty" });
		expect(showsCameraOnPage(doc, 0, 5)).toBe(true);
		expect(showsCameraOnPage(null, 0, 5)).toBe(true);
	});
});
