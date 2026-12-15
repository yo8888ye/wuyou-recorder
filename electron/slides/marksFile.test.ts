import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addSlideMark, readSlideMarks, removeSlideMark, slideMarksPathFor } from "./marksFile";

let dir = "";

beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), "slides-marks-"));
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe("removeSlideMark", () => {
	it("drops only the mark at that instant and keeps the rest", async () => {
		const video = path.join(dir, "take.mp4");
		await addSlideMark(video, { atMs: 0, index: 1 });
		await addSlideMark(video, { atMs: 30_000, index: 2 });
		await addSlideMark(video, { atMs: 80_000, index: 3 });

		const after = await removeSlideMark(video, { atMs: 30_000 });

		expect(after?.marks.map((mark) => mark.index)).toEqual([1, 3]);
		expect((await readSlideMarks(video))?.marks).toHaveLength(2);
	});

	it("leaves an empty file when the last page goes, not a silent no-op", async () => {
		const video = path.join(dir, "take.mp4");
		await addSlideMark(video, { atMs: 12_000, index: 1 });

		expect(await removeSlideMark(video, { atMs: 12_000 })).toBeNull();
		// Read side: an empty page list is "no pages", so the strip can say why.
		expect(await readSlideMarks(video)).toBeNull();
		const raw = JSON.parse(await readFile(slideMarksPathFor(video), "utf8"));
		expect(raw.marks).toEqual([]);
	});

	it("keeps which deck it came from, so a page can be re-recorded later", async () => {
		const video = path.join(dir, "take.mp4");
		await writeFile(
			slideMarksPathFor(video),
			JSON.stringify({
				version: 1,
				file: "C:\\课件\\第一章.pptx",
				app: "powerpoint",
				total: 2,
				marks: [
					{ index: 1, total: 2, atMs: 0, source: "auto" },
					{ index: 2, total: 2, atMs: 40_000, source: "auto" },
				],
			}),
			"utf8",
		);

		const after = await removeSlideMark(video, { atMs: 40_000 });

		expect(after?.file).toBe("C:\\课件\\第一章.pptx");
		expect(after?.app).toBe("powerpoint");
	});
});
