/**
 * 「只演这一页」的一条广播。
 *
 * 页目录每行缩略图上有个播放键：点了要在编辑区里从这一页的开头演到这一页的结尾。
 * 播放本身归 NewEditorShell 管（它手里才有 videoElement 和 handleSeek），
 * 页目录只管发请求——所以走这条线，而不是让页目录自己去摸视频元素。
 *
 * 和 facetRequest 一样留一个 `pending`：请求发出时编辑器可能还没挂载完，
 * 没人接的那条留给它挂载后补做一次，取走即清空。
 */
export interface PagePlayRequest {
	/** 这一页的起点（秒，文档时间轴）。 */
	startSec: number;
	/** 这一页的终点（秒）。到达这里就自己停下。 */
	endSec: number;
}

type Listener = (request: PagePlayRequest) => boolean | void;

const listeners = new Set<Listener>();
let pending: PagePlayRequest | null = null;

export function requestPagePlay(request: PagePlayRequest): void {
	let handled = false;
	for (const listener of listeners) {
		if (listener(request) === true) handled = true;
	}
	pending = handled ? null : request;
}

export function subscribePagePlayRequest(listener: Listener): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** 取走一条还没人处理的请求。挂载时调一次即可。 */
export function takePendingPagePlayRequest(): PagePlayRequest | null {
	const request = pending;
	pending = null;
	return request;
}
