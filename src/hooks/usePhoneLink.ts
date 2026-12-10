// The renderer's half of the phone link: an RTCPeerConnection whose signalling
// rides a WebSocket to the loopback side of the LAN server (the certificate for
// that one endpoint is whitelisted in main). Media stays peer-to-peer on the LAN,
// so nothing is relayed and no rate limits apply.
//
// The stream this produces is published as a module singleton (below) because the
// recorder needs to pick it up *during* its own acquire step, not through props:
// `useScreenRecorder` opens the webcam inside an effect and only knows about
// getUserMedia.

import { useCallback, useEffect, useRef, useState } from "react";
import type { PhoneLinkEvent, PhoneLinkInfo, PhoneLinkSettings } from "@/lib/phoneLink";
import {
	publishPhoneStream,
	readPhoneLinkSettings,
	savePhoneLinkSettings,
} from "@/lib/phoneLinkStream";

export type PhoneLinkStatus = "idle" | "waiting" | "streaming" | "error";

export interface PhoneLinkState {
	info: PhoneLinkInfo | null;
	status: PhoneLinkStatus;
	message: string | null;
	stream: MediaStream | null;
	settings: PhoneLinkSettings;
}

/** Signalling payloads we exchange with the phone (see the phone page's script). */
type SignalMessage =
	| { type: "offer"; sdp: RTCSessionDescriptionInit }
	| { type: "answer"; sdp: RTCSessionDescriptionInit }
	| { type: "ice"; candidate: RTCIceCandidateInit }
	| { type: "need-offer" }
	| { type: "need-stream" }
	| { type: "peer"; connected: boolean }
	| { type: "ready" }
	| { type: "error"; message?: string };

export function usePhoneLink() {
	const [state, setState] = useState<PhoneLinkState>({
		info: null,
		status: "idle",
		message: null,
		stream: null,
		settings: readPhoneLinkSettings(),
	});
	const peerRef = useRef<RTCPeerConnection | null>(null);
	const socketRef = useRef<WebSocket | null>(null);
	const remoteStreamRef = useRef<MediaStream | null>(null);

	const patch = useCallback((next: Partial<PhoneLinkState>) => {
		setState((previous) => ({ ...previous, ...next }));
	}, []);

	const send = useCallback((message: SignalMessage) => {
		const socket = socketRef.current;
		if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
	}, []);

	const ensurePeer = useCallback((): RTCPeerConnection => {
		if (peerRef.current && peerRef.current.signalingState !== "closed") return peerRef.current;
		const peer = new RTCPeerConnection({ iceServers: [], bundlePolicy: "max-bundle" });
		peer.addTransceiver("video", { direction: "recvonly" });
		peer.addTransceiver("audio", { direction: "recvonly" });
		const remote = new MediaStream();
		remoteStreamRef.current = remote;
		peer.ontrack = (event) => {
			remote.addTrack(event.track);
			publishPhoneStream(remote);
			patch({ stream: remote, status: "streaming", message: null });
		};
		peer.onicecandidate = (event) => {
			if (event.candidate) send({ type: "ice", candidate: event.candidate.toJSON() });
		};
		peer.onconnectionstatechange = () => {
			if (peer.connectionState === "failed" || peer.connectionState === "disconnected") {
				patch({ status: "waiting", message: "手机断开了，等待重新连接" });
			}
		};
		peerRef.current = peer;
		return peer;
	}, [patch, send]);

	const offer = useCallback(async () => {
		const peer = ensurePeer();
		const description = await peer.createOffer();
		await peer.setLocalDescription(description);
		send({ type: "offer", sdp: peer.localDescription?.toJSON() ?? description });
	}, [ensurePeer, send]);

	// One listener for the whole session: signalling is a single stream of JSON.
	useEffect(() => {
		const dispose = window.electronAPI.onPhoneLinkEvent?.((event: PhoneLinkEvent) => {
			if (event.type === "phone-connected") {
				patch({ status: "waiting", message: "手机已接入，正在建立画面连接" });
				void offer();
			} else if (event.type === "phone-disconnected") {
				publishPhoneStream(null);
				patch({ status: "waiting", stream: null, message: "手机已断开" });
			} else if (event.type === "error") {
				patch({ status: "error", message: event.message ?? "手机连接服务启动失败" });
			}
		});
		return () => dispose?.();
	}, [offer, patch]);

	// One socket per session; the phone's arrival arrives on the separate event channel.
	const connectSocket = useCallback(
		(info: PhoneLinkInfo) => {
			socketRef.current?.close();
			const socket = new WebSocket(`wss://127.0.0.1:${info.port}/ws?role=desk&code=${info.code}`);
			socketRef.current = socket;
			socket.onmessage = (event) => {
				let message: SignalMessage;
				try {
					message = JSON.parse(String(event.data)) as SignalMessage;
				} catch {
					return;
				}
				const peer = peerRef.current;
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
			};
			socket.onerror = () => patch({ status: "error", message: "本机连接服务无响应" });
		},
		[offer, patch],
	);

	const start = useCallback(async () => {
		patch({ status: "waiting", message: "正在启动手机连接服务…" });
		const info = await window.electronAPI.phoneLinkStart?.();
		if (!info) {
			patch({ status: "error", message: "手机连接服务启动失败" });
			return null;
		}
		connectSocket(info);
		patch({ info, status: "waiting", message: `等待手机连接：打开下面地址，输入配对码 ${info.code}` });
		return info;
	}, [connectSocket, patch]);

	const stop = useCallback(async () => {
		socketRef.current?.close();
		socketRef.current = null;
		await window.electronAPI.phoneLinkStop?.();
		peerRef.current?.close();
		peerRef.current = null;
		publishPhoneStream(null);
		patch({ status: "idle", info: null, stream: null, message: null });
	}, [patch]);

	const regenerateCode = useCallback(async () => {
		const code = await window.electronAPI.phoneLinkNewCode?.();
		if (!code) return null;
		peerRef.current?.close();
		peerRef.current = null;
		publishPhoneStream(null);
		const current = await window.electronAPI.phoneLinkInfo?.();
		setState((previous) =>
			previous.info
				? {
						...previous,
						info: { ...previous.info, code },
						stream: null,
						status: "waiting",
						message: `新配对码 ${code}`,
					}
				: previous,
		);
		if (current) connectSocket({ ...current, code });
		return code;
	}, [connectSocket]);

	const updateSettings = useCallback((next: Partial<PhoneLinkSettings>) => {
		setState((previous) => {
			const settings = { ...previous.settings, ...next };
			savePhoneLinkSettings(settings);
			return { ...previous, settings };
		});
	}, []);

	useEffect(
		() => () => {
			socketRef.current?.close();
			peerRef.current?.close();
		},
		[],
	);

	return { ...state, start, stop, regenerateCode, updateSettings };
}
