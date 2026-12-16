import { describe, expect, it, vi } from "vitest";
import { requestFacet, subscribeFacetRequest, takePendingFacetRequest } from "./facetRequest";

describe("facet requests", () => {
	it("delivers to a subscriber and forgets the request once someone claims it", () => {
		const listener = vi.fn(() => true);
		const unsubscribe = subscribeFacetRequest(listener);
		requestFacet({ facet: "slides", pageStartSec: 10, arm: true });
		expect(listener).toHaveBeenCalledWith({ facet: "slides", pageStartSec: 10, arm: true });
		expect(takePendingFacetRequest("slides")).toBeNull();
		unsubscribe();
	});

	it("keeps an unclaimed request for the pane that mounts later", () => {
		// 面板收着的时候点页段：广播先发出去，没人认领，要留给随后挂载的分页面板。
		const shell = vi.fn(() => undefined);
		const unsubscribe = subscribeFacetRequest(shell);
		requestFacet({ facet: "slides", pageStartSec: 20 });
		expect(shell).toHaveBeenCalledTimes(1);
		expect(takePendingFacetRequest("slides")).toEqual({ facet: "slides", pageStartSec: 20 });
		// 取走一次就没有了，别让下次打开面板又跳回旧页。
		expect(takePendingFacetRequest("slides")).toBeNull();
		unsubscribe();
	});

	it("hands a pending request only to the pane it names", () => {
		requestFacet({ facet: "transcript", pageStartSec: 5 });
		expect(takePendingFacetRequest("slides")).toBeNull();
		expect(takePendingFacetRequest("transcript")).toEqual({ facet: "transcript", pageStartSec: 5 });
	});
});
