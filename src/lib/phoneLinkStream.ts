// Module-level state shared between the phone-link panel (which owns the
// WebRTC session) and the recorder (which consumes the resulting stream). It
// lives outside React because `useScreenRecorder` opens the webcam inside an
// effect and cannot be handed a stream through props.

import type { PhoneLinkSettings } from "@/lib/phoneLink";
import { DEFAULT_PHONE_LINK_SETTINGS } from "@/lib/phoneLink";

const SETTINGS_KEY = "wuyou.phoneLink.settings";

export function readPhoneLinkSettings(): PhoneLinkSettings {
	try {
		const raw = localStorage.getItem(SETTINGS_KEY);
		if (!raw) return DEFAULT_PHONE_LINK_SETTINGS;
		const parsed = JSON.parse(raw) as Partial<PhoneLinkSettings>;
		return {
			cameraMode: parsed.cameraMode === "dual" ? "dual" : "phone-only",
			cameraLayout: parsed.cameraLayout === "pip" ? "pip" : "side-by-side",
			micMode: parsed.micMode === "mix" ? "mix" : "phone-only",
			lastCode: typeof parsed.lastCode === "string" ? parsed.lastCode : undefined,
		};
	} catch {
		return DEFAULT_PHONE_LINK_SETTINGS;
	}
}

export function savePhoneLinkSettings(settings: PhoneLinkSettings) {
	try {
		localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
	} catch {
		// Private mode / quota — the panel still works for this session.
	}
	// 面板上切「只用手机 / 两机位」不能只写进存储：取景的那一侧读的是这一份，
	// 没人通知它就会一直停在原来那路电脑摄像头上（2.7.9 的真机反馈）。
	for (const listener of settingsListeners) listener(settings);
}

// 机位偏好变化也是「要重新取景」的信号。
type SettingsListener = (settings: PhoneLinkSettings) => void;
const settingsListeners = new Set<SettingsListener>();

export function subscribePhoneSettings(listener: SettingsListener): () => void {
	settingsListeners.add(listener);
	return () => settingsListeners.delete(listener);
}

// Module singleton: the live phone stream, so the recorder can read it from
// outside React state. Subscribers get it on change and on subscribe.
type StreamListener = (stream: MediaStream | null) => void;
let phoneStream: MediaStream | null = null;
let phoneAudioTrack: MediaStreamTrack | null = null;
const listeners = new Set<StreamListener>();

export function getPhoneCameraStream(): MediaStream | null {
	if (!phoneStream) return null;
	const live = phoneStream.getVideoTracks().some((track) => track.readyState === "live");
	return live ? phoneStream : null;
}

export function getPhoneMicTrack(): MediaStreamTrack | null {
	return phoneAudioTrack && phoneAudioTrack.readyState === "live" ? phoneAudioTrack : null;
}

export function subscribePhoneStream(listener: StreamListener): () => void {
	listeners.add(listener);
	listener(getPhoneCameraStream());
	return () => listeners.delete(listener);
}

export function publishPhoneStream(stream: MediaStream | null) {
	phoneStream = stream;
	phoneAudioTrack = stream?.getAudioTracks()[0] ?? null;
	for (const listener of listeners) listener(getPhoneCameraStream());
}


/**
 * 手机麦克风接进录制：`phone-only` 直接换掉电脑麦克风的轨道，`mix` 把两路叠成
 * 一路再交给录制器。返回的 context 由调用方持有并负责 close，和 mixAudioTracks
 * 的做法一致（两路麦克风都关掉，混出来的那一轨才是声源）。
 */
export function resolvePhoneMicTrack(
	computerTrack: MediaStreamTrack | null | undefined,
	mode: PhoneLinkSettings["micMode"],
): { track: MediaStreamTrack | null | undefined; context: AudioContext | null } {
	const phoneTrack = getPhoneMicTrack();
	if (!phoneTrack) return { track: computerTrack, context: null };
	if (mode === "phone-only" || !computerTrack) return { track: phoneTrack, context: null };

	const context = new AudioContext();
	const destination = context.createMediaStreamDestination();
	for (const source of [computerTrack, phoneTrack]) {
		const node = context.createMediaStreamSource(new MediaStream([source]));
		node.connect(destination);
	}
	return { track: destination.stream.getAudioTracks()[0], context };
}
