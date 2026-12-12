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
	/** Plain-HTTP port on 127.0.0.1 that carries only the editor's signalling socket. */
	loopbackPort: number;
}

export interface PhoneLinkEvent {
	type: "phone-connected" | "phone-disconnected" | "desk-taken" | "error" | "signal";
	message?: string;
	/**
	 * Only for `signal`: one signalling payload (offer/answer/ice/need-offer…) that
	 * the main process relayed from the phone. Main owns the desk end of the relay,
	 * so the renderer never opens a socket of its own.
	 */
	payload?: unknown;
}

/**
 * 机位方案：`phone-only` 只用手机（笔记本自带摄像头关掉），`dual` 电脑 + 手机
 * 两路同时录。合成在渲染进程的 canvas 上完成（见 `cameraComposite.ts`），
 * 录制链路拿到的仍是一路摄像头流；Windows 原生路径由主进程把这份合成流补挂进会话。
 */
export type PhoneCameraMode = "phone-only" | "dual";

/**
 * 双机位的排布：并排（电脑在左、手机在右）或画中画（电脑铺满、手机在左下角）。
 * 合成发生在渲染进程的 canvas 上，所以这一项只影响那张画布，不牵动合成器。
 */
export type PhoneCameraLayout = "side-by-side" | "pip";

/**
 * 麦克风方案：`phone-only` 只用手机麦（笔记本麦克风关掉），`mix` 两路混音。
 * Windows 原生录制把麦克风交给 ffmpeg，手机麦进不去那一路，2.7.0 里 `phone-only`
 * 只在浏览器采集路径生效；`mix` 同理由 2.7.1 接通。
 */
export type PhoneMicMode = "phone-only" | "mix";

export interface PhoneLinkSettings {
	cameraMode: PhoneCameraMode;
	cameraLayout: PhoneCameraLayout;
	micMode: PhoneMicMode;
	/** Remembered so a re-pair does not require retyping the code on the phone. */
	lastCode?: string;
}

export const DEFAULT_PHONE_LINK_SETTINGS: PhoneLinkSettings = {
	cameraMode: "phone-only",
	cameraLayout: "side-by-side",
	micMode: "phone-only",
};
