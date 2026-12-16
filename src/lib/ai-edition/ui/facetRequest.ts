/**
 * 「请把右侧面板切到某某」的一条广播。
 *
 * 右侧面板（FloatingInspector）的开哪个是由 NewEditorShell 自己的 useState 管的，
 * 而时间线上的页段想让人「点一下就看见这一页」——两边没有直接引用关系。
 * 这里就是它们之间那条线：谁要切换就 request 一声，面板自己订阅。
 *
 * 顺带捎上「要看哪一页」和「要不要挂号重录」：转录面板收到后会滚到那一行、
 * 闪一下、必要时直接挂上重录。走同一条路，比在时间线上再复制一遍挂号逻辑可靠。
 */
export type FacetName = "effects" | "layout" | "audio" | "cursor" | "transcript" | "slides";

export interface FacetRequest {
	facet: FacetName;
	/** 要定位到的页起点（秒）。只在 facet 为 slides 时有意义。 */
	pageStartSec?: number;
	/** 定位的同时挂上「重录这一页」。 */
	arm?: boolean;
}

/** 订阅者可以声明「这条请求我处理了」（返回 true）。没人认领的请求留在 `pending` 里，
 *  等面板下次挂载时自己取——点页段时面板常是收着的：广播发生在挂载之前，
 *  不留给它，用户点完只会看见面板打开，却看不见滚到那一页、也看不见闪一下。 */
type Listener = (request: FacetRequest) => boolean | void;

const listeners = new Set<Listener>();
let pending: FacetRequest | null = null;

export function requestFacet(request: FacetRequest): void {
	let handled = false;
	for (const listener of listeners) {
		if (listener(request) === true) handled = true;
	}
	pending = handled ? null : request;
}

export function subscribeFacetRequest(listener: Listener): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** 取走一条还没人处理的请求（只认自己那个面板）。挂载时调一次即可。 */
export function takePendingFacetRequest(facet: FacetName): FacetRequest | null {
	if (!pending || pending.facet !== facet) return null;
	const request = pending;
	pending = null;
	return request;
}
