import { describe, expect, it } from "vitest";
import { nextPageIndex, slidePageAt, slidePages } from "./slideMarks";
import { type SlideMarksFile } from "./slideShow";

const file = (marks: SlideMarksFile["marks"]): SlideMarksFile => ({
	version: 1,
	total: marks.reduce((max, mark) => Math.max(max, mark.total), 0),
	marks,
});

describe("slidePages", () => {
	it("画的是一段接一段，最后一段接到片尾", () => {
		const pages = slidePages(
			file([
				{ index: 1, total: 3, atMs: 0, source: "auto" },
				{ index: 2, total: 3, atMs: 30_000, source: "auto" },
				{ index: 3, total: 3, atMs: 80_000, source: "auto" },
			]),
			120,
		);
		expect(pages.map((page) => [page.index, page.startSec, page.endSec])).toEqual([
			[1, 0, 30],
			[2, 30, 80],
			[3, 80, 120],
		]);
	});

	it("同一页被重复轮询到只留第一次，不出现零长度页", () => {
		const pages = slidePages(
			file([
				{ index: 1, total: 2, atMs: 0, source: "auto" },
				{ index: 1, total: 2, atMs: 5_000, source: "auto" },
				{ index: 2, total: 2, atMs: 40_000, source: "auto" },
			]),
			60,
		);
		expect(pages.map((page) => page.index)).toEqual([1, 2]);
		expect(pages[0].endSec).toBe(40);
	});

	it("顺手回翻（3→2）不被当成重复丢掉", () => {
		const pages = slidePages(
			file([
				{ index: 2, total: 3, atMs: 0, source: "auto" },
				{ index: 3, total: 3, atMs: 10_000, source: "auto" },
				{ index: 2, total: 3, atMs: 20_000, source: "auto" },
			]),
			30,
		);
		expect(pages.map((page) => page.index)).toEqual([2, 3, 2]);
	});

	it("超出片长的标记不画（录制停得比 PPT 早）", () => {
		const pages = slidePages(
			file([
				{ index: 1, total: 4, atMs: 0, source: "auto" },
				{ index: 2, total: 4, atMs: 200_000, source: "auto" },
			]),
			30,
		);
		expect(pages).toHaveLength(1);
		expect(pages[0].endSec).toBe(30);
	});

	it("没有分页文件、或只有坏数据时不出页", () => {
		expect(slidePages(null, 60)).toEqual([]);
		expect(slidePages(undefined, 60)).toEqual([]);
		expect(slidePages(file([]), 60)).toEqual([]);
	});

	it("手动补的页带标记，方便列表里区分", () => {
		const pages = slidePages(
			file([
				{ index: 1, total: 4, atMs: 0, source: "auto" },
				{ index: 2, total: 4, atMs: 12_000, source: "manual" },
			]),
			40,
		);
		expect(pages.map((page) => page.manual)).toEqual([false, true]);
	});
});

describe("slidePageAt", () => {
	const pages = slidePages(
		file([
			{ index: 1, total: 2, atMs: 0, source: "auto" },
			{ index: 2, total: 2, atMs: 30_000, source: "auto" },
		]),
		60,
	);

	it("取此刻正在演的那一页", () => {
		expect(slidePageAt(pages, 10)?.index).toBe(1);
		expect(slidePageAt(pages, 30)?.index).toBe(2);
		expect(slidePageAt(pages, 59.9)?.index).toBe(2);
	});

	it("第一页之前（片头）返回 null，而不是假装在第 1 页", () => {
		expect(slidePageAt([], 5)).toBeNull();
		const late = slidePages(file([{ index: 1, total: 2, atMs: 5_000, source: "auto" }]), 60);
		expect(slidePageAt(late, 1)).toBeNull();
	});
});

describe("nextPageIndex", () => {
	it("在已知最大页之后加一页", () => {
		expect(nextPageIndex(null)).toBe(1);
		expect(
			nextPageIndex(
				file([
					{ index: 2, total: 9, atMs: 0, source: "auto" },
					{ index: 7, total: 9, atMs: 1000, source: "manual" },
				]),
			),
		).toBe(8);
	});
});
