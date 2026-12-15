// 录制前的麦克风体检：电平、削峰、以及「根本没收着声」。
//
// 这是「老师走进教室、插上耳麦、点录制」那一刻最容易出事的地方，而它出事时是
// 静默的：录完才发现整节课没有声音。所以在开录之前就摆一个电平条，并且用两种
// 判断把最坏的情况说出来——
//
// - 削峰：峰值贴在 0 dBFS 附近。教室里的耳麦离嘴太近、增益太高时就会出现，
//   录出来的声音已经失真，事后修不回来。
// - 沉默：一直低到听不见。多数是选错了输入设备（笔记本内置麦 vs 外接麦）、
//   系统静音，或者耳麦插头没插到底。
//
// 门限是经验值：-55 dBFS 低于绝大多数教室底噪，-1 dBFS 是「再高就削顶」。

export const MIC_SILENT_DB = -55;
export const MIC_CLIP_DB = -1;
/** 连续这么久的沉默才提醒：一句话之间的换气不该被当成没声音。 */
export const MIC_SILENT_HOLD_MS = 6_000;
/** 电平条的显示窗口：到这个音量就已经是「满格」。 */
export const MIC_METER_FLOOR_DB = -60;

export type MicWarning = "clipping" | "silent" | null;

/** RMS（0..1）换算成 dBFS；0 就是静音，返回 -Infinity 而不是 NaN。 */
export function rmsToDb(rms: number): number {
	if (!Number.isFinite(rms) || rms <= 0) return Number.NEGATIVE_INFINITY;
	return 20 * Math.log10(Math.min(1, rms));
}

/** 电平条要填多满（0..1）。低于门限就是空的，不假装还有一点。 */
export function meterFraction(db: number): number {
	if (!Number.isFinite(db)) return 0;
	const clamped = Math.min(0, Math.max(MIC_METER_FLOOR_DB, db));
	return (clamped - MIC_METER_FLOOR_DB) / -MIC_METER_FLOOR_DB;
}

/**
 * 这一刻该不该提醒。
 *
 * 削峰优先于沉默：两者同时成立时（增益极高但房间很静），先说的是「声音太大」，
 * 因为那条能立刻处理掉。
 */
export function classifyMicLevel(input: {
	/** 当前 RMS 的电平。 */
	db: number;
	/** 最近一小段里的峰值（峰值保持），削峰看的是它而不是瞬时值。 */
	peakDb: number;
	/** 已经连续沉默多久了。 */
	silentForMs: number;
}): MicWarning {
	if (Number.isFinite(input.peakDb) && input.peakDb >= MIC_CLIP_DB) return "clipping";
	if (input.silentForMs >= MIC_SILENT_HOLD_MS) return "silent";
	if (!Number.isFinite(input.db)) return null;
	return null;
}
