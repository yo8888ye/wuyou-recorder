import { describe, expect, it } from "vitest";
import {
	classifyMicLevel,
	MIC_SILENT_HOLD_MS,
	meterFraction,
	rmsToDb,
} from "./micLevel";

describe("rmsToDb", () => {
	it("turns full scale into 0 dB and silence into -Infinity", () => {
		expect(rmsToDb(1)).toBe(0);
		expect(rmsToDb(0.5)).toBeCloseTo(-6.02, 1);
		expect(rmsToDb(0)).toBe(Number.NEGATIVE_INFINITY);
		expect(rmsToDb(Number.NaN)).toBe(Number.NEGATIVE_INFINITY);
	});

	it("never reports above 0 dB for a hot signal", () => {
		expect(rmsToDb(4)).toBe(0);
	});
});

describe("meterFraction", () => {
	it("is empty at the floor and full at 0 dB", () => {
		expect(meterFraction(-60)).toBe(0);
		expect(meterFraction(0)).toBe(1);
		expect(meterFraction(-90)).toBe(0);
		expect(meterFraction(-30)).toBeCloseTo(0.5, 5);
	});

	it("treats silence as empty", () => {
		expect(meterFraction(Number.NEGATIVE_INFINITY)).toBe(0);
	});
});

describe("classifyMicLevel", () => {
	it("says nothing while the teacher is talking at a sane level", () => {
		expect(classifyMicLevel({ db: -24, peakDb: -8, silentForMs: 0 })).toBeNull();
	});

	it("flags clipping before silence, because it can be fixed right away", () => {
		expect(classifyMicLevel({ db: -20, peakDb: -0.5, silentForMs: 30_000 })).toBe("clipping");
	});

	it("flags a long silence", () => {
		expect(
			classifyMicLevel({ db: Number.NEGATIVE_INFINITY, peakDb: -70, silentForMs: MIC_SILENT_HOLD_MS }),
		).toBe("silent");
		expect(
			classifyMicLevel({ db: -80, peakDb: -70, silentForMs: MIC_SILENT_HOLD_MS - 1 }),
		).toBeNull();
	});

	it("ignores a momentary gap between sentences", () => {
		expect(classifyMicLevel({ db: -70, peakDb: -20, silentForMs: 800 })).toBeNull();
	});
});
