// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SlidePage } from "@/lib/slides/slideMarks";
import { SlidePageStrip } from "./SlidePageStrip";

/**
 * 页目录这一行现在多了一个播放键：缩略图上点它就「只演这一页」。
 * 测试盯住三件事——它把起止时间交给播放器、不顺手跳页（那是整行点击的事）、
 * 也不会去挂号重录。
 */
const pages: SlidePage[] = [
	{ index: 1, total: 2, startSec: 0, endSec: 12, manual: false },
	{ index: 2, total: 2, startSec: 12, endSec: 30, manual: false },
];

const harness = vi.hoisted(() => ({
	setCurrentTime: vi.fn(),
	requestPagePlay: vi.fn(),
	armPageRetake: vi.fn(async () => ({ success: true })),
}));

vi.mock("@/lib/ai-edition/store/projectStore", () => ({
	useProjectStore: (select: (state: Record<string, unknown>) => unknown) =>
		select({
			currentTimeSec: 0,
			setCurrentTime: harness.setCurrentTime,
			document: { project: { id: "p1" } },
		}),
}));
vi.mock("@/contexts/I18nContext", () => ({ useScopedT: () => (key: string) => key }));
vi.mock("@/lib/slides/useSlideMarks", () => ({
	useSlideMarks: () => ({
		videoPath: "/recordings/take.mp4",
		file: { total: 2 },
		pages,
		addMarkAt: vi.fn(async () => true),
		removeMarkAt: vi.fn(async () => undefined),
	}),
}));
vi.mock("@/components/video-editor/projectPersistence", () => ({
	toFileUrl: (path: string) => `file://${path}`,
}));
vi.mock("@/lib/ai-edition/ui/facetRequest", () => ({
	subscribeFacetRequest: () => () => undefined,
	takePendingFacetRequest: () => null,
}));
vi.mock("@/lib/ai-edition/ui/pagePlayback", () => ({
	requestPagePlay: harness.requestPagePlay,
}));

describe("SlidePageStrip play button", () => {
	afterEach(() => vi.clearAllMocks());

	it("hands the page's span to the player instead of just seeking", () => {
		render(<SlidePageStrip />);
		const buttons = screen.getAllByTestId("slide-page-play");
		fireEvent.click(buttons[1]);
		expect(harness.requestPagePlay).toHaveBeenCalledWith({ startSec: 12, endSec: 30 });
		// 整行点击是跳页；播放键不能顺带做这件事，否则一按就停在页首不动了。
		expect(harness.setCurrentTime).not.toHaveBeenCalled();
	});

	it("does not arm a retake when the play button is pressed", () => {
		render(<SlidePageStrip />);
		fireEvent.click(screen.getAllByTestId("slide-page-play")[0]);
		expect(harness.armPageRetake).not.toHaveBeenCalled();
	});
});

describe("SlidePageStrip camera toggle", () => {
	afterEach(() => vi.clearAllMocks());

	it("给每一页都挂一个摄像头开关，默认是「有画面」", () => {
		render(<SlidePageStrip />);
		const cameras = screen.getAllByTestId("slide-page-camera");
		expect(cameras).toHaveLength(2);
		// 文档里没有布局切换，就按默认「这一页露人像」显示，按钮呈按下态。
		expect(cameras[0].getAttribute("aria-pressed")).toBe("true");
	});

	it("点摄像头开关不跳页，也不播这一页", () => {
		render(<SlidePageStrip />);
		fireEvent.click(screen.getAllByTestId("slide-page-camera")[0]);
		expect(harness.setCurrentTime).not.toHaveBeenCalled();
		expect(harness.requestPagePlay).not.toHaveBeenCalled();
	});
});
