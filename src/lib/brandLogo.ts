// 站点 LOGO 以后台设置为准：启动时拉 /api/site/brand，取 logo_dark_url（深色界面用）。
// 拉不到时退回打包内置的标（保证离线也能用）。
import defaultMark from "@/assets/openscreen-mark.png";

const BRAND_API = "https://117.72.113.2/api/site/brand";
let current: string = defaultMark;
const listeners = new Set<(v: string) => void>();

export function getBrandLogo(): string {
	return current;
}

export function subscribeBrandLogo(fn: (v: string) => void): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

function set(v: string) {
	if (v && v !== current) {
		current = v;
		for (const fn of listeners) fn(v);
	}
}

let started = false;
export function loadBrandLogo() {
	if (started) return;
	started = true;
	Promise.resolve()
		.then(() => fetch(BRAND_API))
		.then((r) => (r.ok ? r.json() : null))
		.then((d: { logo_dark_url?: string; logo_url?: string } | null) => {
			const rel = d?.logo_dark_url || d?.logo_url;
			if (!rel) return;
			set(rel.startsWith("http") ? rel : "https://117.72.113.2" + rel);
		})
		.catch(() => {
			/* 离线或接口不可用：保留内置标 */
		});
}
