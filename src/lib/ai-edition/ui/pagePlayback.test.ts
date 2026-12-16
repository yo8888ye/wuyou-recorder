import { describe, expect, it, vi } from "vitest";
import {
	requestPagePlay,
	subscribePagePlayRequest,
	takePendingPagePlayRequest,
} from "./pagePlayback";

describe("page playback requests", () => {
	it("delivers to a subscriber and forgets it once claimed", () => {
		const listener = vi.fn(() => true);
		const unsubscribe = subscribePagePlayRequest(listener);
		requestPagePlay({ startSec: 12, endSec: 30 });
		expect(listener).toHaveBeenCalledWith({ startSec: 12, endSec: 30 });
		expect(takePendingPagePlayRequest()).toBeNull();
		unsubscribe();
	});

	it("keeps an unclaimed request for the editor that mounts later", () => {
		requestPagePlay({ startSec: 0, endSec: 12 });
		expect(takePendingPagePlayRequest()).toEqual({ startSec: 0, endSec: 12 });
		// 取走一次就清空：下次挂载不该又跳回这一页。
		expect(takePendingPagePlayRequest()).toBeNull();
	});
});
