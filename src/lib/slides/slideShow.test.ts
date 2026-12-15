import { describe, expect, it } from "vitest";
import { slideShowScript, slidesSupported } from "../../../electron/slides/slideShowWatcher";
import { baseNameOf, parseSlideStateLine, slideLabel } from "./slideShow";

describe("slideshow state parsing", () => {
	it("reads a running slideshow", () => {
		const state = parseSlideStateLine(
			'{"present":true,"app":"wps","file":"D:\\\\课件\\\\第一课.pptx","total":28,"index":3,"notes":"这一页讲定义"}',
		);
		expect(state?.present).toBe(true);
		expect(state?.app).toBe("wps");
		expect(state?.total).toBe(28);
		expect(state?.index).toBe(3);
		expect(state?.notes).toBe("这一页讲定义");
	});

	it("treats a missing slideshow as no-office, not as page 0", () => {
		expect(parseSlideStateLine('{"present":false,"reason":"no-office"}')).toEqual({
			present: false,
			reason: "no-office",
		});
	});

	it("keeps the page inside the deck, and defaults it to the first page", () => {
		const clamped = parseSlideStateLine('{"present":true,"total":10,"index":99}');
		expect(clamped?.index).toBe(10);
		const missing = parseSlideStateLine('{"present":true,"total":10}');
		expect(missing?.index).toBe(1);
	});

	it("refuses junk: a deck with no pages is not a slideshow", () => {
		expect(parseSlideStateLine('{"present":true,"total":0,"index":1}')).toEqual({
			present: false,
			reason: "no-office",
		});
		expect(parseSlideStateLine("not json at all")).toBeNull();
		// A half-written payload is read as "no slideshow", never as page 0.
		expect(parseSlideStateLine('{"present":"yes"}')).toEqual({
			present: false,
			reason: "no-office",
		});
	});
});

describe("slideshow watcher script", () => {
	it("attaches to a running instance instead of opening the file", () => {
		const script = slideShowScript();
		expect(script).toContain("GetActiveObject");
		expect(script).toContain("PowerPoint.Application");
		expect(script).toContain("KWPP.Application");
		// Creating a new application would launch PowerPoint (or show a login dialog).
		expect(script).not.toContain("New-Object -ComObject");
		expect(script).not.toContain("Presentations.Open");
	});

	it("polls in one long-lived process, or once for a probe", () => {
		expect(slideShowScript()).toContain("Start-Sleep -Milliseconds 400");
		expect(slideShowScript(true)).toContain("$once = $true");
		expect(slideShowScript()).toContain("$once = $false");
	});

	it("is unsupported off Windows rather than pretending to see a deck", () => {
		if (process.platform !== "win32") {
			expect(slidesSupported()).toBe(false);
		}
	});
});

describe("page labels", () => {
	it("prefers notes over a generated label, and falls back to the file name", () => {
		const marks = [{ index: 2, total: 9, atMs: 12_000, source: "auto" as const, notes: "定义" }];
		expect(slideLabel(marks, 2, "第一课")).toBe("第一课 · 第 2 页");
		expect(slideLabel([], 5, "第一课")).toBe("第一课 · 第 5 页");
		expect(slideLabel([], 5)).toBe("第 5 页");
	});

	it("strips the folder and the extension from a lesson file", () => {
		expect(baseNameOf("D:\\课件\\第一课.pptx")).toBe("第一课");
		expect(baseNameOf("/tmp/unit 2.ppt")).toBe("unit 2");
		expect(baseNameOf("noext")).toBe("noext");
	});
});
