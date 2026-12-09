import { randomUUID } from "node:crypto";
import {
	type ChatExecutionStep,
	type ToolExecutionStep,
	updateExecutionStep,
} from "../../src/lib/ai-edition/chatExecution";
import { logToolFailure } from "./tool-error-log";

/** Keep display metadata bounded; raw provider payloads and tool results never enter the sidecar. */
export function executionText(value: string, limit = 1000): string {
	return value
		.replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
		.replace(/\b(?:sk-|gh[pousr]_)[A-Za-z0-9_-]{8,}/g, "[redacted]")
		.replace(
			/\b(?:api[_-]?key|authorization|password|secret|token)\s*[=:]\s*[^\s,;]+/gi,
			"[redacted]",
		)
		.slice(0, limit);
}

export function toolExecutionStep(name: string, args: unknown): ToolExecutionStep {
	const summaries: string[] = [];
	if (args && typeof args === "object") {
		// Describe location and scale, not arbitrary text, headers, paths or credentials.
		for (const [key, value] of Object.entries(args)) {
			if (/api.?key|authorization|password|secret|token/i.test(key)) continue;
			if (Array.isArray(value)) summaries.push(`${key}: ${value.length}`);
			else if (typeof value === "number" || typeof value === "boolean")
				summaries.push(`${key}: ${value}`);
			else if (["assetId", "clipId", "id"].includes(key) && typeof value === "string")
				summaries.push(`${key}: ${value}`);
		}
	}
	return {
		id: randomUUID(),
		kind: "tool",
		name: executionText(name, 100),
		arguments: executionText(summaries.join(", ")),
		status: "running",
		startedAt: Date.now(),
	};
}

export function createExecutionTracker(emit: (step: ChatExecutionStep) => void) {
	let steps: ChatExecutionStep[] = [];
	let reasoningId: string | undefined;
	const update = (step: ChatExecutionStep) => {
		steps = updateExecutionStep(steps, step);
		emit(step);
	};
	return {
		tool(step: ToolExecutionStep) {
			reasoningId = undefined;
			update(step);
		},
		thinking(delta: string) {
			const previous = steps.find((step) => step.id === reasoningId);
			const text = previous?.kind === "reasoning" ? previous.text : "";
			const step: ChatExecutionStep = {
				id: reasoningId ?? randomUUID(),
				kind: "reasoning",
				startedAt: previous?.startedAt ?? Date.now(),
				text: executionText(text + delta, 32768),
			};
			reasoningId = step.id;
			update(step);
		},
		finish(stopped: boolean) {
			for (const step of steps) {
				if (step.kind !== "tool" || step.status !== "running") continue;
				// ponytail: 2.6.4 这里只把 running 改判成 failed，却不留任何痕迹——用户看到
				// 「读取字幕 失败 · 0.0s」，日志里却一条都没有，只能回到猜。收尾判定同样是一条
				// 失败，必须和真正抛错的路径走同一个日志入口，否则「日志为空」会被误读成
				// 「工具没被调用过」。措辞也说清是哪一种失败：不是剪失败，是这一轮没跑完。
				if (!stopped) {
					logToolFailure(
						step.name,
						step.arguments,
						"round-ended-before-result",
						"步骤在回合结束时仍处于 running",
					);
				}
				update({
					...step,
					status: stopped ? "stopped" : "failed",
					durationMs: Math.max(0, Date.now() - step.startedAt),
					...(stopped
						? {}
						: {
								summary:
									"这一步没有拿到执行结果：这一轮在工具跑完之前就结束了，时间线没有被改动",
							}),
				});
			}
			return steps;
		},
		snapshot: () => steps,
	};
}

export function executionSummary(result: {
	ok: boolean;
	summary?: string;
	resultJson: string;
}): string {
	if (result.summary) return executionText(result.summary);
	try {
		const data: unknown = JSON.parse(result.resultJson);
		if (data && typeof data === "object") {
			if (!result.ok && "error" in data && typeof data.error === "string")
				return executionText(data.error);
			const counts = Object.entries(data)
				.filter(
					([key, value]) =>
						/^[a-zA-Z][a-zA-Z0-9]*$/.test(key) &&
						!/api.?key|authorization|password|secret|token/i.test(key) &&
						(Array.isArray(value) || typeof value === "number" || typeof value === "boolean"),
				)
				.slice(0, 8)
				.map(([key, value]) => `${key}: ${Array.isArray(value) ? value.length : value}`);
			return executionText(counts.join(", "));
		}
	} catch {
		/* Raw tool results are intentionally never displayed or persisted. */
	}
	return "";
}

/** Reconcile announced calls with executor verdicts, including calls rejected before execution. */
export function createToolExecutionObserver(emit: (step: ToolExecutionStep) => void) {
	const calls = new Map<string, ToolExecutionStep>();
	const begin = (callId: string, name: string, args: unknown) => {
		const existing = calls.get(callId);
		if (existing) return existing;
		const step = toolExecutionStep(name, args);
		calls.set(callId, step);
		emit(step);
		return step;
	};
	return {
		reset() {
			calls.clear();
		},
		begin,
		publish(step: ToolExecutionStep) {
			const previous = calls.get(step.id) ?? begin(step.id, step.name, {});
			const next = {
				...step,
				id: previous.id,
				startedAt: previous.startedAt,
				arguments: step.arguments || previous.arguments,
			};
			calls.set(step.id, next);
			emit(next);
		},
		result(callId: string, content: string) {
			const previous = calls.get(callId);
			if (!previous || previous.status !== "running") return;
			// ponytail: 走到这里意味着一个「已经宣布、还没执行完」的调用拿到了回执，而回执
			// 正文是空的——2.6.3 那次「批量剪掉多段 失败 · 0.0s」就是这样：函数体根本没跑，
			// 所以既不写日志也没有 reason，UI 只能显示「失败」。失败的原因不能是空白：这里
			// 落一条日志，并给出用户看得懂的一句话，至少让他知道是"没拿到结果"而不是"剪失败"。
			const reason = content.trim()
				? executionText(content)
				: "工具调用没有执行到底：这一轮在拿到执行结果之前就结束了，时间线没有被改动";
			logToolFailure(previous.name, previous.arguments, "no-result", content || "-");
			const step: ToolExecutionStep = {
				...previous,
				status: "failed",
				summary: reason,
				durationMs: Math.max(0, Date.now() - previous.startedAt),
			};
			calls.set(callId, step);
			emit(step);
		},
	};
}
