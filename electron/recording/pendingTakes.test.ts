import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	clearPendingTake,
	isRecoverableTakeFile,
	MIN_RECOVERABLE_BYTES,
	parsePendingTake,
	pendingTakePath,
	recoverablePendingTakes,
	serializePendingTake,
	writePendingTake,
} from "./pendingTakes";

const TAKE = {
	version: 1 as const,
	recordingId: 1234,
	screenPath: "/recordings/recording-1234.mp4",
	webcamPath: "/recordings/recording-1234.webcam.mp4",
	startedAtMs: 1_790_000_000_000,
	sourceName: "整个屏幕",
	platform: "win32",
};

describe("parsePendingTake", () => {
	it("round-trips a take through serialize", () => {
		expect(parsePendingTake(serializePendingTake(TAKE))).toEqual(TAKE);
	});

	it("drops a webcam path that is not a string", () => {
		const parsed = parsePendingTake(JSON.stringify({ ...TAKE, webcamPath: 42 }));
		expect(parsed?.webcamPath).toBeUndefined();
	});

	it("refuses anything that is not a version-1 record", () => {
		expect(parsePendingTake("not json")).toBeNull();
		expect(parsePendingTake("[]")).toBeNull();
		expect(parsePendingTake(JSON.stringify({ ...TAKE, version: 2 }))).toBeNull();
		expect(parsePendingTake(JSON.stringify({ ...TAKE, screenPath: "  " }))).toBeNull();
		expect(parsePendingTake(JSON.stringify({ ...TAKE, recordingId: "1234" }))).toBeNull();
		expect(parsePendingTake(JSON.stringify({ ...TAKE, startedAtMs: 0 }))).toBeNull();
	});

	it("keeps a take whose source name is missing", () => {
		const { sourceName: _drop, ...rest } = TAKE;
		expect(parsePendingTake(JSON.stringify(rest))?.sourceName).toBe("Screen");
	});
});

describe("isRecoverableTakeFile", () => {
	it("treats a header-only file as nothing to recover", () => {
		expect(isRecoverableTakeFile({ isFile: true, size: MIN_RECOVERABLE_BYTES - 1 })).toBe(false);
		expect(isRecoverableTakeFile({ isFile: true, size: MIN_RECOVERABLE_BYTES })).toBe(true);
		expect(isRecoverableTakeFile(null)).toBe(false);
		expect(isRecoverableTakeFile({ isFile: false, size: 10_000_000 })).toBe(false);
	});
});

describe("pending take files on disk", () => {
	let dir: string;

	beforeEach(async () => {
		dir = await fs.mkdtemp(path.join(os.tmpdir(), "pending-takes-"));
	});

	afterEach(async () => {
		await fs.rm(dir, { recursive: true, force: true });
	});

	it("writes, lists and clears one take", async () => {
		const screenPath = path.join(dir, "recording-1234.mp4");
		await fs.writeFile(screenPath, Buffer.alloc(MIN_RECOVERABLE_BYTES));
		await writePendingTake(dir, { ...TAKE, screenPath });

		const takes = await recoverablePendingTakes(dir);
		expect(takes).toHaveLength(1);
		expect(takes[0]?.screenPath).toBe(screenPath);

		await clearPendingTake(dir, TAKE.recordingId);
		expect(await recoverablePendingTakes(dir)).toEqual([]);
	});

	it("hides a take whose recording is gone", async () => {
		await writePendingTake(dir, { ...TAKE, screenPath: path.join(dir, "gone.mp4") });
		expect(await recoverablePendingTakes(dir)).toEqual([]);
		// The marker survives: the file may just be on a drive that is not mounted.
		await expect(fs.stat(pendingTakePath(dir, TAKE.recordingId))).resolves.toBeTruthy();
	});

	it("deletes a corrupt marker instead of failing every launch", async () => {
		const marker = pendingTakePath(dir, 7);
		await fs.mkdir(path.dirname(marker), { recursive: true });
		await fs.writeFile(marker, "{ broken", "utf8");
		expect(await recoverablePendingTakes(dir)).toEqual([]);
		await expect(fs.stat(marker)).rejects.toThrow();
	});
});
