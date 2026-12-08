import { appendFileSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * 工具失败的落盘日志（2.6.4）。
 *
 * ponytail: 之前失败只写一条 `%APPDATA%\WuyouBeike\ai-edition-tool-errors.log`，而且只在
 * `documentTool` 的函数体里写——可那次「批量剪掉多段 失败 · 0.0s」根本不在函数体里发生，
 * 是回填层在 0–2ms 内把 running 改判成 failed 的，于是日志一条都没有、文件从未创建，
 * 用户只能看到「失败」。失败必须留下痕迹：这里把写日志从某一条工具路径里拿出来，
 * 让执行层、回填层、启动都共用同一个入口，并且启动就先把文件建出来——「有没有这个文件」
 * 本身就是一个可核对的事实，不再需要猜。
 */

function logDir(): string {
	return process.env.APPDATA
		? join(process.env.APPDATA, "WuyouBeike")
		: join(homedir(), ".config", "WuyouBeike");
}

export function toolErrorLogPath(): string {
	return join(logDir(), "ai-edition-tool-errors.log");
}

/** 启动时建一次：文件存在即说明日志机制跑起来了；不存在就说明这一步没跑到。 */
export function ensureToolErrorLog(): void {
	try {
		const path = toolErrorLogPath();
		mkdirSync(logDir(), { recursive: true });
		if (!existsSync(path)) {
			writeFileSync(
				path,
				`${new Date().toISOString()} log started pid=${process.pid} app=${process.env.NODE_ENV ?? ""}\n`,
			{ flag: "w" },
			);
		}
	} catch {
		// 写不了日志不是失败的理由
	}
}

function safeDetail(detail: unknown): string {
	if (detail === undefined || detail === null) return "";
	try {
		return String(detail).slice(0, 4000).replace(/\s+/g, " ");
	} catch {
		return "";
	}
}

/** 一行一次失败。任何异常都吞掉：日志坏了绝不能连带把这一轮编辑弄坏。 */
export function logToolFailure(
	name: string,
	args: string,
	reason: string,
	detail?: unknown,
): void {
	try {
		mkdirSync(logDir(), { recursive: true });
		appendFileSync(
			toolErrorLogPath(),
			`${new Date().toISOString()} ${name} ${reason} args=${String(args).slice(0, 4000)}${detail ? ` detail=${safeDetail(detail)}` : ""}\n`,
		);
	} catch {
		// a log file we cannot write is not a reason to fail the edit
	}
}
