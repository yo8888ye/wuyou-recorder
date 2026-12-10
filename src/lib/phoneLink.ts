// Shared contract between the renderer, the preload bridge and the main-process
// LAN server (electron/phone-link). Keeping it in one file means the panel, the
// bridge and the server cannot drift on field names.

export interface PhoneLinkInfo {
	/** Port the HTTPS server actually took (8443 unless it was busy). */
	port: number;
	/** 4-digit pairing code shown on the desktop and typed on the phone. */
	code: string;
	/** Addresses the phone can open; the first one is the recommended LAN address. */
	urls: string[];
	/** Every IPv4 LAN address on this machine — the UI lists them for hotspot setups. */
	lanIps: string[];
}

export interface PhoneLinkEvent {
	type: "phone-connected" | "phone-disconnected" | "error";
	message?: string;
}

/**
 * 机位方案：`phone-only` 只用手机（笔记本自带摄像头关掉），`dual` 电脑 + 手机
 * 两路同时录。两路合成要 native 合成器支持第二路 webcam，2.7.0 先落地单机位，
 * dual 的开关先存下来，由 2.7.1 接通。
 */
export type PhoneCameraMode = "phone-only" | "dual";

/**
 * 麦克风方案：`phone-only` 只用手机麦（笔记本麦克风关掉），`mix` 两路混音。
 * Windows 原生录制把麦克风交给 ffmpeg，手机麦进不去那一路，2.7.0 里 `phone-only`
 * 只在浏览器采集路径生效；`mix` 同理由 2.7.1 接通。
 */
export type PhoneMicMode = "phone-only" | "mix";

export interface PhoneLinkSettings {
	cameraMode: PhoneCameraMode;
	micMode: PhoneMicMode;
	/** Remembered so a re-pair does not require retyping the code on the phone. */
	lastCode?: string;
}

export const DEFAULT_PHONE_LINK_SETTINGS: PhoneLinkSettings = {
	cameraMode: "phone-only",
	micMode: "phone-only",
};
