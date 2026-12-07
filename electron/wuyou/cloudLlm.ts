// 无忧备课云端大模型接入（2026-12-07）
// 后台「AI 接口池」统一配置厂商/密钥；桌面端不保存厂商 Key，
// 只把登录 token 当作 Bearer 调本站 OpenAI 兼容代理（/api/ai/openai）。
import { LlmConfigStore } from "../ai-edition/llm-config-store";
import { readWuyouSession } from "./auth";

export const WUYOU_CLOUD_PROVIDER = "wuyou-cloud";
export const WUYOU_CLOUD_BASE = "https://117.72.113.2/api/ai/openai";
export const WUYOU_CLOUD_MODEL = "wuyou-auto";

/** 登录后同步：把当前模型强制指向本站代理，凭据写登录 token。
 *  2026-12-08：客户端已不再提供厂商列表与密钥输入（模型只在网站后台配置），所以这里
 *  不再「尊重用户此前手选的厂商」——残留的 MiniMax / OpenAI 之类配置会让聊天面板一直
 *  显示「没有可用接口」，也会把请求打到用户本地那个没有密钥的厂商上。 */
export async function syncWuyouCloudLlm(userDataPath: string): Promise<void> {
	const { token } = readWuyouSession();
	if (!token) return;
	try {
		const store = new LlmConfigStore(userDataPath);
		const current = store.getConfig();
		await store.setConfig({
			...(current ?? {}),
			provider: WUYOU_CLOUD_PROVIDER,
			model: WUYOU_CLOUD_MODEL,
			baseUrl: WUYOU_CLOUD_BASE,
		});
		// 必须先落盘凭据再返回：聊天面板判断「有没有可用接口」看的是凭据，
		// 之前 void 调用会让首个渲染帧读到一个没有 key 的 provider。
		await store.setCredential(WUYOU_CLOUD_PROVIDER, { kind: "api-key", apiKey: token }).catch(() => {});
	} catch {
		/* 配置写入失败不阻断启动 */
	}
}
