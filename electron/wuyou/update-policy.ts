/* 强制更新策略（2026-12-31）
 *
 * 后台「下载与活跃统计 → 强制推送更新」可以把某个版本设为最低要求：客户端启动时拉一次
 * /api/stat/update-policy，版本低于它就弹一个不能"稍后"的对话框，下载装完后自动重开。
 *
 * 三条安全阀：
 * 1. 拉不到策略（断网、服务器挂了）一律放行，绝不因为后台不可用让人打不开软件。
 * 2. 只在启动时检查一次，录制中、有未保存工程时直接放行（不能毁掉老师正在录的课）。
 * 3. 由商店/包管理器接管的安装（ownsItsUpdates 为假）不参与强制。
 */
import { net } from "electron";

const API_BASE = "https://117.72.113.2";

export interface UpdatePolicy {
	enforce: boolean;
	min_version: string;
	message: string;
	target_version: string;
}

const NO_POLICY: UpdatePolicy = {
	enforce: false,
	min_version: "",
	message: "",
	target_version: "",
};

/** 只比较主版本号序列：3.5.9 应低于 3.5.10，字符串比较会判反。 */
export function compareVersion(a: string, b: string): number {
	const pa = (a || "").split(/[.\-+_]/).map((x) => Number.parseInt(x, 10) || 0);
	const pb = (b || "").split(/[.\-+_]/).map((x) => Number.parseInt(x, 10) || 0);
	const n = Math.max(pa.length, pb.length);
	for (let i = 0; i < n; i++) {
		const d = (pa[i] ?? 0) - (pb[i] ?? 0);
		if (d !== 0) return d > 0 ? 1 : -1;
	}
	return 0;
}

export function isVersionBelow(current: string, minimum: string): boolean {
	if (!minimum) return false;
	return compareVersion(current, minimum) < 0;
}

export function fetchUpdatePolicy(timeoutMs = 6000): Promise<UpdatePolicy> {
	return new Promise((resolve) => {
		let done = false;
		const finish = (p: UpdatePolicy) => {
			if (done) return;
			done = true;
			resolve(p);
		};
		const timer = setTimeout(() => finish(NO_POLICY), timeoutMs);
		try {
			const req = net.request({ method: "GET", url: `${API_BASE}/api/stat/update-policy` });
			let text = "";
			req.on("response", (res) => {
				res.on("data", (chunk) => {
					text += chunk.toString();
				});
				res.on("end", () => {
					clearTimeout(timer);
					try {
						const j = JSON.parse(text) as Partial<UpdatePolicy>;
						finish({
							enforce: !!j.enforce,
							min_version: String(j.min_version || ""),
							message: String(j.message || ""),
							target_version: String(j.target_version || ""),
						});
					} catch {
						finish(NO_POLICY);
					}
				});
			});
			req.on("error", () => {
				clearTimeout(timer);
				finish(NO_POLICY);
			});
			req.end();
		} catch {
			clearTimeout(timer);
			finish(NO_POLICY);
		}
	});
}
