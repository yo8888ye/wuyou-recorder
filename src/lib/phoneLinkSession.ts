// 手机连接会话：整个窗口里只有这一份 RTCPeerConnection。
//
// 之前面板自己 `usePhoneLink()` 建 peer，面板一关（组件卸载）peer 就被清掉、
// 状态也一起没了；而录制 HUD 与编辑器各挂一份面板就成了两条会话，两边状态互不
// 相同。现在会话活在模块层：面板、顶栏绿点、录制器都读同一份状态，关面板只关
// 视图，连接还在。

import type {
	PhoneCameraLayout,
	PhoneCameraMode,
	PhoneLinkEvent,
	PhoneLinkInfo,
	PhoneLinkSettings,
	PhoneMicMode,
} from "@/lib/phoneLink";
import {
	publishPhoneStream,
	readPhoneLinkSettings,
	savePhoneLinkSettings,
} from "@/lib/phoneLinkStream";

export type PhoneLinkStatus = "idle" | "waiting" | "streaming" | "error";

export interface PhoneLinkStats {
	width: number;
	height: number;
	fps: number;
	/** Round-trip time in ms from the selected ICE candidate pair. */
	rtt: number;
	packetsLost: number;
}

export interface PhoneLinkState {
	info: PhoneLinkInfo | null;
	status: PhoneLinkStatus;
	message: string | null;
	stream: MediaStream | null;
	settings: PhoneLinkSettings;
	stats: PhoneLinkStats | null;
	/** 手机麦克风是否被静音（只影响录制，手机端仍在采集）。 */
	micMuted: boolean;
	retrying: boolean;
}

type SignalMessage =
	| { type: "offer"; sdp: RTCSessionDescriptionInit }
	| { type: "answer"; sdp: RTCSessionDescriptionInit }
	| { type: "ice"; candidate: RTCIceCandidateInit }
	| { type: "need-offer" }
	| { type: "need-stream" }
	| { type: "peer"; connected: boolean }
	| { type: "ready" }
	| { type: "error"; message?: string };

let state: PhoneLinkState = {
	info: null,
	status: "idle",
	message: null,
	stream: null,
	settings: readPhoneLinkSettings(),
	stats: null,
	micMuted: false,
	retrying: false,
};

let peer: RTCPeerConnection | null = null;
let linked = false;
let statsTimer: ReturnType<typeof setInterval> | null = null;
let subscribed = false;
const listeners = new Set<() => void>();

function patch(next: Partial<PhoneLinkState>) {
	state = { ...state, ...next };
	for (const listener of listeners) listener();
}

export function getPhoneLinkState(): PhoneLinkState {
	return state;
}

export function subscribePhoneLink(listener: () => void): () => void {
	ensureInit();
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function send(message: SignalMessage) {
	if (!linked) return;
	window.electronAPI?.phoneLinkSignal?.(message);
}

/** 电脑端状态：手机页把「电脑那边现在用什么机位、手机麦要不要出声」写在状态行下面。 */
interface DeskStateSignal {
	type: "desk-state";
	cameraMode: PhoneCameraMode;
	cameraLayout: PhoneCameraLayout;
	micMode: PhoneMicMode;
	micMuted: boolean;
}

function deskStateSignal(): DeskStateSignal {
	return {
		type: "desk-state",
		cameraMode: state.settings.cameraMode,
		cameraLayout: state.settings.cameraLayout,
		micMode: state.settings.micMode,
		micMuted: state.micMuted,
	};
}

/**
 * 把电脑端的机位/麦克风设置推给手机。
 *
 * 老师站在手机前面录课，机位选错、手机麦被静音这类问题在手机上完全看不出来，
 * 只能回头去翻电脑那块面板——于是白录一段。推一条状态过去，手机上就能自查。
 * 手机还没接入时这条消息会被服务端丢掉，接入时 `offer()` 会再推一次。
 */
export function pushDeskState() {
	window.electronAPI?.phoneLinkSignal?.(deskStateSignal());
}

function ensurePeer(): RTCPeerConnection {
	if (peer && peer.signalingState !== "closed") return peer;
	const next = new RTCPeerConnection({ iceServers: [], bundlePolicy: "max-bundle" });
	next.addTransceiver("video", { direction: "recvonly" });
	next.addTransceiver("audio", { direction: "recvonly" });
	const remote = new MediaStream();
	next.ontrack = (event) => {
		remote.addTrack(event.track);
		publishPhoneStream(remote);
		startStats();
		patch({ stream: remote, status: "streaming", message: null, retrying: false });
	};
	next.onicecandidate = (event) => {
		if (event.candidate) send({ type: "ice", candidate: event.candidate.toJSON() });
	};
	next.onconnectionstatechange = () => {
		if (next.connectionState === "failed" || next.connectionState === "disconnected") {
			patch({ status: "waiting", message: "手机断开了，等待重新连接" });
		}
	};
	peer = next;
	return next;
}

async function offer() {
	// 手机刚接入的第一件事：让它知道自己接上的是什么样的电脑端设置。
	pushDeskState();
	const current = ensurePeer();
	const description = await current.createOffer();
	await current.setLocalDescription(description);
	send({ type: "offer", sdp: current.localDescription?.toJSON() ?? description });
}

function handleSignal(message: SignalMessage) {
	if (message.type === "ready") return;
	if (message.type === "peer") {
		if (message.connected) void offer();
		return;
	}
	if (message.type === "need-offer") {
		void offer();
		return;
	}
	if (message.type === "need-stream") {
		patch({ message: "手机上还没开摄像头，请在手机上点「开启摄像头」" });
		return;
	}
	if (message.type === "error") {
		patch({ status: "error", message: message.message ?? "配对失败" });
		return;
	}
	if (message.type === "answer" && peer) {
		void peer.setRemoteDescription(new RTCSessionDescription(message.sdp));
		return;
	}
	if (message.type === "ice" && peer) {
		void peer.addIceCandidate(new RTCIceCandidate(message.candidate)).catch(() => undefined);
	}
}

function ensureInit() {
	if (subscribed) return;
	subscribed = true;
	const dispose = window.electronAPI?.onPhoneLinkEvent?.((event: PhoneLinkEvent) => {
		if (event.type === "phone-connected") {
			patch({ status: "waiting", message: "手机已接入，正在建立画面连接" });
			void offer();
		} else if (event.type === "phone-disconnected") {
			publishPhoneStream(null);
			patch({ status: "waiting", stream: null, message: "手机已断开，重新打开手机页面可继续连接" });
		} else if (event.type === "error") {
			patch({ status: "error", message: event.message ?? "手机连接服务启动失败" });
		} else if (event.type === "desk-taken") {
			// 另一个窗口（录制 HUD）接管了信令：本窗口的 peer 已经没有对象了。
			peer?.close();
			peer = null;
			publishPhoneStream(null);
			patch({
				status: state.info ? "waiting" : "idle",
				stream: null,
				message: "连接已交给录制窗口，这里只作显示",
			});
		} else if (event.type === "signal") {
			handleSignal(event.payload as SignalMessage);
		}
	});
	void dispose;
}

function startStats() {
	if (statsTimer) return;
	statsTimer = setInterval(() => {
		if (!peer) return;
		void peer.getStats().then((report) => {
			let width = 0;
			let height = 0;
			let fps = 0;
			let packetsLost = 0;
			let rtt = 0;
			report.forEach((entry) => {
				const stat = entry as unknown as Record<string, number> & { kind?: string; type: string };
				if (stat.type === "inbound-rtp" && stat.kind === "video") {
					width = stat.frameWidth ?? 0;
					height = stat.frameHeight ?? 0;
					fps = Math.round(stat.framesPerSecond ?? 0);
					packetsLost = stat.packetsLost ?? 0;
				}
				if (stat.type === "candidate-pair") {
					const roundTrip = (stat.currentRoundTripTime ?? 0) as number;
					if (roundTrip > 0) rtt = Math.round(roundTrip * 1000);
				}
			});
			if (width > 0) patch({ stats: { width, height, fps, rtt, packetsLost } });
		});
	}, 1200);
}

export async function startPhoneLink(): Promise<PhoneLinkInfo | null> {
	ensureInit();
	// 已在跑：只把主进程的 desk 重新指到本窗口（换窗口时也走这条路）。
	if (state.info) {
		linked = true;
		const info = await window.electronAPI?.phoneLinkStart?.();
		if (info) patch({ info });
		return info ?? state.info;
	}
	patch({ status: "waiting", message: "正在启动手机连接服务…" });
	const info = await window.electronAPI?.phoneLinkStart?.();
	if (!info) {
		linked = false;
		patch({ status: "error", message: "手机连接服务启动失败" });
		return null;
	}
	linked = true;
	patch({ info, status: "waiting", message: "等待手机连接：手机打开下面地址，或直接扫码" });
	return info;
}

export async function stopPhoneLink() {
	linked = false;
	await window.electronAPI?.phoneLinkStop?.();
	peer?.close();
	peer = null;
	if (statsTimer) {
		clearInterval(statsTimer);
		statsTimer = null;
	}
	publishPhoneStream(null);
	patch({ status: "idle", info: null, stream: null, message: null, stats: null });
}

export async function regeneratePhoneCode(): Promise<string | null> {
	const code = await window.electronAPI?.phoneLinkNewCode?.();
	if (!code) return null;
	linked = true;
	peer?.close();
	peer = null;
	publishPhoneStream(null);
	patch(
		state.info
			? {
					info: { ...state.info, code },
					stream: null,
					status: "waiting",
					message: `新配对码 ${code}`,
				}
			: {},
	);
	return code;
}

export function updatePhoneSettings(next: Partial<PhoneLinkSettings>) {
	const settings = { ...state.settings, ...next };
	savePhoneLinkSettings(settings);
	patch({ settings });
	pushDeskState();
}

export function togglePhoneMicMuted() {
	const muted = !state.micMuted;
	state.stream?.getAudioTracks().forEach((track) => {
		track.enabled = !muted;
	});
	patch({ micMuted: muted });
	pushDeskState();
}

/** 主进程里手机连接服务活着吗？（录制 HUD 打开时用它决定要不要接管） */
export async function adoptPhoneLinkIfRunning(): Promise<boolean> {
	ensureInit();
	const info = await window.electronAPI?.phoneLinkInfo?.();
	if (!info) return false;
	// 服务端还活着：把 desk 从头到本窗口（主进程会通知手机重新协商）。
	await startPhoneLink();
	patch({
		status: state.status === "idle" ? "waiting" : state.status,
		message: state.status === "streaming" ? state.message : "已接管手机连接，正在等手机回传",
	});
	return true;
}

/** 退出 / 卸载时清掉计时器（不影响已经在跑的服务端）。 */
export function disposePhoneLinkSession() {
	if (statsTimer) {
		clearInterval(statsTimer);
		statsTimer = null;
	}
	peer?.close();
	peer = null;
}
