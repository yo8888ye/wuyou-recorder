// 录制前的麦克风试音：一个只在这条 HUD 里活着的取样器。
//
// 它开一条**只测电平**的麦克风流（AudioContext + Analyser），每 100 ms 取一次
// RMS，给出当前电平和峰值保持。开录之后就关掉——原生采集器那时已经自己占着麦，
// 两路同时开着没有意义，有些声卡上还会互相抢。
//
// 失败一律安静返回：试音只是提前提醒，不是录音的门槛。拿不到设备、用户拒绝权限、
// 系统没有输入设备，这些情况「没有电平条」本身就是答案。

import { useEffect, useRef, useState } from "react";
import { classifyMicLevel, type MicWarning, meterFraction, rmsToDb } from "@/lib/micLevel";

export type MicLevelState = {
	/** 0..1，电平条要填多满。 */
	fraction: number;
	/** 当前 dBFS，给文字用。 */
	db: number;
	/** 这一次要提醒的问题（同一种只报一次）。 */
	warning: MicWarning;
};

const SAMPLE_INTERVAL_MS = 100;
/** 峰值每秒掉 10 dB：这样一次偶发的爆音不会被当成「一直在削峰」。 */
const PEAK_DECAY_DB_PER_TICK = 1;

const IDLE: MicLevelState = { fraction: 0, db: Number.NEGATIVE_INFINITY, warning: null };

export function useMicLevel(enabled: boolean, deviceId: string | null): MicLevelState {
	const [state, setState] = useState<MicLevelState>(IDLE);
	// 提醒过的种类记在这里：同一种问题只报一次，否则安静的教室会被反复弹窗。
	const warnedRef = useRef<Set<Exclude<MicWarning, null>>>(new Set());

	useEffect(() => {
		if (!enabled) {
			setState(IDLE);
			warnedRef.current.clear();
			return;
		}
		if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;

		let cancelled = false;
		let stream: MediaStream | null = null;
		let context: AudioContext | null = null;
		let timer: number | null = null;

		const start = async () => {
			try {
				stream = await navigator.mediaDevices.getUserMedia({
					audio: deviceId ? { deviceId: { ideal: deviceId } } : true,
					video: false,
				});
			} catch {
				return;
			}
			if (cancelled) {
				for (const track of stream.getTracks()) track.stop();
				return;
			}
			context = new AudioContext();
			const source = context.createMediaStreamSource(stream);
			const analyser = context.createAnalyser();
			analyser.fftSize = 1024;
			source.connect(analyser);
			const buffer = new Float32Array(analyser.fftSize);

			let peakDb = Number.NEGATIVE_INFINITY;
			let silentSince = performance.now();

			timer = window.setInterval(() => {
				analyser.getFloatTimeDomainData(buffer);
				let sum = 0;
				for (const sample of buffer) sum += sample * sample;
				const db = rmsToDb(Math.sqrt(sum / buffer.length));
				const now = performance.now();
				peakDb = Math.max(db, peakDb - PEAK_DECAY_DB_PER_TICK);
				if (db > -55) silentSince = now;
				const warning = classifyMicLevel({ db, peakDb, silentForMs: now - silentSince });
				const fresh = warning && !warnedRef.current.has(warning) ? warning : null;
				if (fresh) warnedRef.current.add(fresh);
				setState({ fraction: meterFraction(db), db, warning: fresh });
			}, SAMPLE_INTERVAL_MS);
		};

		void start();

		return () => {
			cancelled = true;
			if (timer !== null) window.clearInterval(timer);
			for (const track of stream?.getTracks() ?? []) track.stop();
			void context?.close().catch(() => undefined);
			setState(IDLE);
		};
	}, [enabled, deviceId]);

	return state;
}
