import { describe, expect, it } from "vitest";
import {
	DEFAULT_INK_STYLE,
	inkIgnoresMouse,
	inkOverlayBounds,
	INK_FADE_MAX_MS,
	INK_WIDTH_RANGE,
	normalizeInkMode,
	normalizeInkStyle,
} from "./state";

describe("normalizeInkMode", () => {
	it("keeps the two drawing modes and turns everything else off", () => {
		expect(normalizeInkMode("pen")).toBe("pen");
		expect(normalizeInkMode("eraser")).toBe("eraser");
		expect(normalizeInkMode("off")).toBe("off");
		expect(normalizeInkMode("laser")).toBe("off");
		expect(normalizeInkMode(undefined)).toBe("off");
	});
});

describe("normalizeInkStyle", () => {
	it("falls back to the default style", () => {
		expect(normalizeInkStyle(undefined)).toEqual(DEFAULT_INK_STYLE);
	});

	it("clamps the width and the fade instead of rejecting them", () => {
		expect(normalizeInkStyle({ width: 999 }).width).toBe(INK_WIDTH_RANGE.max);
		expect(normalizeInkStyle({ width: 0 }).width).toBe(INK_WIDTH_RANGE.min);
		expect(normalizeInkStyle({ fadeMs: -5 }).fadeMs).toBe(0);
		expect(normalizeInkStyle({ fadeMs: 10 ** 6 }).fadeMs).toBe(INK_FADE_MAX_MS);
		expect(normalizeInkStyle({ fadeMs: Infinity }).fadeMs).toBe(DEFAULT_INK_STYLE.fadeMs);
	});

	it("keeps only a #rrggbb colour", () => {
		expect(normalizeInkStyle({ color: "#FF0000" }).color).toBe("#ff0000");
		expect(normalizeInkStyle({ color: "red" }).color).toBe(DEFAULT_INK_STYLE.color);
		expect(normalizeInkStyle({ color: "#fff" }).color).toBe(DEFAULT_INK_STYLE.color);
	});
});

describe("inkOverlayBounds", () => {
	it("unions every display, so a take on the second screen is still covered", () => {
		expect(
			inkOverlayBounds([
				{ x: 0, y: 0, width: 1920, height: 1080 },
				{ x: 1920, y: 0, width: 1280, height: 720 },
			]),
		).toEqual({ x: 0, y: 0, width: 3200, height: 1080 });
	});

	it("handles a display placed above and to the left", () => {
		expect(
			inkOverlayBounds([
				{ x: 0, y: 0, width: 1920, height: 1080 },
				{ x: -1280, y: -400, width: 1280, height: 1024 },
			]),
		).toEqual({ x: -1280, y: -400, width: 3200, height: 1480 });
	});

	it("returns an empty rect when there is no display", () => {
		expect(inkOverlayBounds([])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
	});
});

describe("inkIgnoresMouse", () => {
	it("passes every click through until a drawing mode is chosen", () => {
		expect(inkIgnoresMouse("off")).toBe(true);
		expect(inkIgnoresMouse("pen")).toBe(false);
		expect(inkIgnoresMouse("eraser")).toBe(false);
	});
});
