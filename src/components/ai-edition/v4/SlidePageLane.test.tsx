// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SlidePage } from "@/lib/slides/slideMarks";
import { SlidePageLane } from "./SlidePageLane";

/**
 * The lane is the second place these operations live, so the test pins the three
 * gestures it owes: a click seeks AND asks the transcript pane to open on that page,
 * right-click offers delete/retake, and hovering offers "mark a page" at the playhead.
 */
const pages: SlidePage[] = [
	{ index: 1, total: 3, startSec: 0, endSec: 10, manual: false },
	{ index: 2, total: 3, startSec: 10, endSec: 20, manual: false },
	{ index: 3, total: 3, startSec: 20, endSec: 30, manual: false },
];

const harness = vi.hoisted(() => ({
	setCurrentTime: vi.fn(),
	addMarkAt: vi.fn(async () => undefined),
	removeMarkAt: vi.fn(async () => undefined),
	requestFacet: vi.fn(),
	state: { currentTimeSec: 0 },
}));

vi.mock("@/lib/ai-edition/store/projectStore", () => ({
	useProjectStore: (select: (state: Record<string, unknown>) => unknown) =>
		select({
			currentTimeSec: harness.state.currentTimeSec,
			setCurrentTime: harness.setCurrentTime,
		}),
}));
vi.mock("@/contexts/I18nContext", () => ({ useScopedT: () => (key: string) => key }));
// 记一页的键位来自快捷键设置，提示上写的是当前绑定而不是写死的 G。
vi.mock("@/contexts/ShortcutsContext", () => ({
	useShortcuts: () => ({
		shortcuts: { addSlidePage: { key: "g" } },
		isMac: false,
		openConfig: vi.fn(),
	}),
}));
vi.mock("@/lib/slides/useSlideMarks", () => ({
	useSlideMarks: () => ({
		videoPath: "/recordings/take.mp4",
		file: null,
		pages,
		reload: async () => undefined,
		addMarkAt: harness.addMarkAt,
		removeMarkAt: harness.removeMarkAt,
	}),
}));
vi.mock("@/lib/ai-edition/ui/facetRequest", () => ({ requestFacet: harness.requestFacet }));

describe("SlidePageLane gestures", () => {
	afterEach(() => {
		vi.clearAllMocks();
		harness.state.currentTimeSec = 0;
	});

	it("clicking a page seeks to it and opens the transcript pane on that page", () => {
		render(<SlidePageLane total={30} pxPerSec={10} />);
		fireEvent.click(screen.getByTestId("slide-page-segment-2"));
		expect(harness.setCurrentTime).toHaveBeenCalledWith(10);
		expect(harness.requestFacet).toHaveBeenCalledWith({
			facet: "transcript",
			pageStartSec: 10,
		});
	});

	it("right-clicking a page offers retake and delete, and delete removes that page", () => {
		render(<SlidePageLane total={30} pxPerSec={10} />);
		fireEvent.contextMenu(screen.getByTestId("slide-page-segment-3"), {
			clientX: 100,
			clientY: 40,
		});
		expect(screen.getByTestId("slide-page-lane-menu")).toBeTruthy();
		fireEvent.click(screen.getByTestId("slide-page-lane-delete"));
		expect(harness.removeMarkAt).toHaveBeenCalledWith(20);
	});

	it("retaking from the menu hands the arming to the transcript pane", () => {
		render(<SlidePageLane total={30} pxPerSec={10} />);
		fireEvent.contextMenu(screen.getByTestId("slide-page-segment-1"), {
			clientX: 0,
			clientY: 0,
		});
		fireEvent.click(screen.getByText("slidePage.retake"));
		expect(harness.requestFacet).toHaveBeenCalledWith({
			facet: "transcript",
			pageStartSec: 0,
			arm: true,
		});
	});

	it("hovering the lane offers marking a page at the playhead", () => {
		harness.state.currentTimeSec = 14;
		render(<SlidePageLane total={30} pxPerSec={10} />);
		fireEvent.pointerEnter(screen.getByTestId("slide-page-lane"));
		const add = screen.getByTestId("slide-page-lane-add");
		// 播放头在 14/30 处：按钮贴着播放头走，点下去落点才是对的。
		expect(add.style.left).toBe(`${(14 / 30) * 100}%`);
		fireEvent.click(add);
		expect(harness.addMarkAt).toHaveBeenCalledWith(14);
	});
});
