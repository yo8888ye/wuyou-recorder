/**
 * 「请把右侧面板切到某某」的一条广播。
 *
 * 右侧面板（FloatingInspector）的开哪个是由 NewEditorShell 自己的 useState 管的，
 * 而时间线上的页段想让人「点一下就看见这一页的讲稿」——两边没有直接引用关系。
 * 这里就是它们之间那条线：谁要切换就 request 一声，面板自己订阅。
 *
 * 顺带捎上「要看哪一页」和「要不要挂号重录」：转录面板收到后会滚到那一行、
 * 闪一下、必要时直接挂上重录。走同一条路，比在时间线上再复制一遍挂号逻辑可靠。
 */
export type FacetName = "effects" | "layout" | "audio" | "cursor" | "transcript";

export interface FacetRequest {
	facet: FacetName;
	/** 要定位到的页起点（秒）。只在 facet 为 transcript 时有意义。 */
	pageStartSec?: number;
	/** 定位的同时挂上「重录这一页」。 */
	arm?: boolean;
}

const listeners = new Set<(request: FacetRequest) => void>();

export function requestFacet(request: FacetRequest): void {
	for (const listener of listeners) listener(request);
}

export function subscribeFacetRequest(listener: (request: FacetRequest) => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
