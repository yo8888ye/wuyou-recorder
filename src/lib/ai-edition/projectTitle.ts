/**
 * 新建工程默认名。
 *
 * 以前空工程叫「Project 2026/12/20 14:32:05」，录完自动建的叫「Recording …」，
 * 两个英文前缀混在一张列表里，同一节课还因为多录一次就换了个名字。
 * 这里统一成一件事：这门课就叫「录课 2026-12-20 14:32」，精确到分钟，够区分。
 */
export function defaultProjectTitle(at: Date = new Date()): string {
	const pad = (value: number) => String(value).padStart(2, "0");
	const date = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
	const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
	return `录课 ${date} ${time}`;
}
