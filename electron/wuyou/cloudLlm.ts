// 无忧备课通云端大模型接入（2026-12-07）
// 后台「AI 接口池」统一配置厂商/密钥；桌面端不保存厂商 Key，
// 只把登录 token 当作 Bearer 调本站 OpenAI 兼容代理（/api/ai/openai）。
import { LlmConfigStore } from "../ai-edition/llm-config-store";
import { readWuyouSession } from "./auth";

export const WUYOU_CLOUD_PROVIDER = "wuyou-cloud";
export const WUYOU_CLOUD_BASE = "https://117.72.113.2/api/ai/openai";
export const WUYOU_CLOUD_MODEL = "wuyou-auto";

/** 登录后同步：没有配置或本来就用云端时，把当前模型指向本站代理，凭据写登录 token。
 *  用户手动选过别的厂商时不动它（下次登录也不覆盖，尊重显式选择）。 */
export function syncWuyouCloudLlm(userDataPath: string): void {
	const { token } = readWuyouSession();
	if (!token) return;
	try {
		const store = new LlmConfigStore(userDataPath);
		const current = store.getConfig();
		const mine = current?.provider === WUYOU_CLOUD_PROVIDER;
		if (current?.provider && !mine) return;
		void store.setConfig({
			...(current ?? {}),
			provider: WUYOU_CLOUD_PROVIDER,
			model: current?.model || WUYOU_CLOUD_MODEL,
			baseUrl: WUYOU_CLOUD_BASE,
		});
		// safeStorage 在个别 Linux 环境不可用；失败就交给用户手动重登
		void store.setCredential(WUYOU_CLOUD_PROVIDER, { kind: "api-key", apiKey: token }).catch(() => {});
	} catch {
		/* 配置写入失败不阻断启动 */
	}
}
