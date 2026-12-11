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
		stats: null,
		micMuted: false,
		retrying: false,
	});
	const peerRef = useRef<RTCPeerConnection | null>(null);
	const remoteStreamRef = useRef<MediaStream | null>(null);
	/** The desk end lives in main (see PhoneLinkServer.bindDesk); this is "is bound". */
	const linkedRef = useRef(false);
	const retriesRef = useRef(0);

	const patch = useCallback((next: Partial<PhoneLinkState>) => {
		setState((previous) => ({ ...previous, ...next }));
	}, []);

	const send = useCallback((message: SignalMessage) => {
		if (!linkedRef.current) return;
		window.electronAPI?.phoneLinkSignal?.(message);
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
			retriesRef.current = 0;
			patch({ stream: remote, status: "streaming", message: null, retrying: false });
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

	/** One relayed message from the phone; main forwards exactly what it received. */
	const handleSignal = useCallback(
		(message: SignalMessage) => {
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
		},
		[offer, patch],
	);

	// One listener for the whole session: pairing events, plus the phone's
	// signalling relayed by main (the desk end of the relay is no longer a socket).
	useEffect(() => {
		const dispose = window.electronAPI?.onPhoneLinkEvent?.((event: PhoneLinkEvent) => {
			if (event.type === "phone-connected") {
				patch({ status: "waiting", message: "手机已接入，正在建立画面连接" });
				retriesRef.current = 0;
				void offer();
			} else if (event.type === "phone-disconnected") {
				publishPhoneStream(null);
				patch({ status: "waiting", stream: null, message: "手机已断开，重新打开手机页面可继续连接" });
			} else if (event.type === "error") {
				patch({ status: "error", message: event.message ?? "手机连接服务启动失败" });
			} else if (event.type === "signal") {
				handleSignal(event.payload as SignalMessage);
			}
		});
		return () => dispose?.();
	}, [handleSignal, patch]);

	useEffect(() => {
		if (state.status !== "streaming") return;
		const timer = setInterval(() => {
			const peer = peerRef.current;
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
				if (width > 0) setState((previous) => ({ ...previous, stats: { width, height, fps, rtt, packetsLost } }));
			});
		}, 1200);
		return () => clearInterval(timer);
	}, [state.status]);

	const toggleMicMuted = useCallback(() => {
		setState((previous) => {
			const muted = !previous.micMuted;
			previous.stream?.getAudioTracks().forEach((track) => {
				track.enabled = !muted;
			});
			return { ...previous, micMuted: muted };
		});
	}, []);

	const start = useCallback(async () => {
		patch({ status: "waiting", message: "正在启动手机连接服务…" });
		// phone-link:start also binds this window as the desk end of the relay, so a
		// live phone (still open on the same page) is reported straight away.
		const info = await window.electronAPI?.phoneLinkStart?.();
		if (!info) {
			linkedRef.current = false;
			patch({ status: "error", message: "手机连接服务启动失败" });
			return null;
		}
		linkedRef.current = true;
		retriesRef.current = 0;
		patch({ info, status: "waiting", message: `等待手机连接：手机打开下面地址，或直接扫码` });
		return info;
	}, [patch]);

	const stop = useCallback(async () => {
		linkedRef.current = false;
		await window.electronAPI?.phoneLinkStop?.();
		peerRef.current?.close();
		peerRef.current = null;
		publishPhoneStream(null);
		patch({ status: "idle", info: null, stream: null, message: null });
	}, [patch]);

	const regenerateCode = useCallback(async () => {
		const code = await window.electronAPI?.phoneLinkNewCode?.();
		if (!code) return null;
		linkedRef.current = true;
		peerRef.current?.close();
		peerRef.current = null;
		publishPhoneStream(null);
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
		return code;
	}, []);

	const updateSettings = useCallback((next: Partial<PhoneLinkSettings>) => {
		setState((previous) => {
			const settings = { ...previous.settings, ...next };
			savePhoneLinkSettings(settings);
			return { ...previous, settings };
		});
	}, []);

	useEffect(
		() => () => {
			peerRef.current?.close();
		},
		[],
	);

	return { ...state, start, stop, regenerateCode, updateSettings, toggleMicMuted };
}
