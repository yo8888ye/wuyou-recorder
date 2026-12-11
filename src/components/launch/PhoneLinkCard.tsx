import { Copy, Mic, MicOff, Phone, RefreshCw, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { usePhoneLink } from "../../hooks/usePhoneLink";
import type { PhoneCameraLayout, PhoneCameraMode, PhoneMicMode } from "../../lib/phoneLink";

/**
 * "手机当摄像头" — 打开一个局域网配对服务，手机扫码/输码连上来之后，手机的前后摄
 * 与麦克风就以一条 MediaStream 的形式回到编辑器（见 usePhoneLink）。
 *
 * 自包含：不接 LaunchWindow 的 props，因为它只跟 main 的 phone-link IPC 打交道，
 * 而那一层在 HUD 之外也能用。
 */
export function PhoneLinkCard() {
	const link = usePhoneLink();
	const [open, setOpen] = useState(false);
	const [copied, setCopied] = useState<string | null>(null);
	const videoRef = useRef<HTMLVideoElement | null>(null);

	useEffect(() => {
		const video = videoRef.current;
		if (!video) return;
		video.srcObject = link.stream;
		void video.play().catch(() => undefined);
	}, [link.stream]);

	const copy = async (text: string) => {
		try {
			await window.electronAPI.copyToClipboard?.(text);
			setCopied(text);
			setTimeout(() => setCopied(null), 1600);
		} catch {
			// Clipboard can be unavailable; the text stays on screen either way.
		}
	};

	const statusColor =
		link.status === "streaming" ? "#22c55e" : link.status === "error" ? "#ef4444" : "#f59e0b";

	const cameraOptions: { id: PhoneCameraMode; label: string; hint: string }[] = [
		{ id: "phone-only", label: "单机位（仅手机）", hint: "录制只取手机画面" },
		{ id: "dual", label: "两机位（电脑+手机）", hint: "两路合成一张画面：电脑在左、手机在右（或画中画）" },
	];
	const layoutOptions: { id: PhoneCameraLayout; label: string; hint: string }[] = [
		{ id: "side-by-side", label: "并排（左电脑右手机）", hint: "两格等宽，适合板书特写＋讲解全景" },
		{ id: "pip", label: "画中画（手机在左下角）", hint: "电脑画面铺满，手机作为小窗叠上去" },
	];
	const micOptions: { id: PhoneMicMode; label: string; hint: string }[] = [
		{ id: "phone-only", label: "单麦克风（用手机麦）", hint: "笔记本麦关掉" },
		{ id: "mix", label: "两路混音（电脑+手机）", hint: "两路叠成一路交给录制" },
	];

	return (
		<div style={{ marginTop: 14 }}>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: 10,
					padding: "10px 12px",
					borderRadius: 10,
					background: "rgba(255,255,255,0.04)",
					border: "1px solid rgba(255,255,255,0.08)",
				}}
			>
				<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
					<Phone size={15} />
					<span style={{ fontSize: 13, fontWeight: 600 }}>手机当摄像头</span>
					{link.status !== "idle" ? (
						<span style={{ fontSize: 11.5, color: statusColor }}>
							{link.status === "streaming" ? "已连接" : link.status === "error" ? "异常" : link.retrying ? "重连中" : "等待手机"}
							{link.stats && link.status === "streaming"
								? ` · ${link.stats.width}×${link.stats.height} ${link.stats.fps}fps · ${link.stats.rtt}ms`
								: ""}
						</span>
					) : null}
				</div>
				<button
					type="button"
					onClick={() => {
						if (open) {
							setOpen(false);
							void link.stop();
							return;
						}
						setOpen(true);
						void link.start();
					}}
					style={{
						border: "1px solid rgba(255,255,255,0.14)",
						background: open ? "rgba(255,255,255,0.06)" : "#3d7bff",
						color: "#fff",
						borderRadius: 8,
						padding: "6px 12px",
						fontSize: 12.5,
						cursor: "pointer",
					}}
				>
					{open ? "关闭连接" : "连接手机"}
				</button>
			</div>

			{open ? (
				<div style={{ marginTop: 10, fontSize: 12.5, lineHeight: 1.65 }}>
					{link.info ? (
						<>
							<div style={{ marginBottom: 6 }}>
								手机浏览器打开：{" "}
								<code
									style={{
										background: "rgba(0,0,0,0.35)",
										padding: "2px 6px",
										borderRadius: 5,
										cursor: "pointer",
									}}
									onClick={() => void copy(link.info?.urls[0] ?? "")}
								>
									{link.info.urls[0]}
								</code>
								<Copy size={12} style={{ marginLeft: 6, cursor: "pointer" }} onClick={() => void copy(link.info?.urls[0] ?? "")} />
								{copied === link.info.urls[0] ? "（已复制）" : ""}
							</div>
							<div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
								<span>
									配对码{" "}
									<b style={{ fontSize: 18, letterSpacing: 3 }}>{link.info.code}</b>
								</span>
								<button
									type="button"
									onClick={() => void link.regenerateCode()}
									style={{ border: "none", background: "none", color: "#8ab4ff", cursor: "pointer", display: "flex", gap: 4, alignItems: "center", fontSize: 12 }}
								>
									<RefreshCw size={12} /> 换一个
								</button>
							</div>
							<div style={{ opacity: 0.7, marginBottom: 8 }}>
								无 WiFi 也能用：手机开热点 → 电脑连这个热点；地址会变成
								{" "}
								{link.info.lanIps.join(" / ")} 里的那个，用新地址重新打开即可。
								<br />
								手机第一次打开会提示证书不受信任（自签证书），点「继续访问」；iPhone
								还需在「设置 → 通用 → 关于本机 → 证书信任设置」里开启。
							</div>
						</>
					) : (
						<div style={{ opacity: 0.7 }}>正在启动连接服务…</div>
					)}

					{link.stream ? (
						<video
							ref={videoRef}
							autoPlay
							muted
							playsInline
							style={{ width: "100%", maxHeight: 150, borderRadius: 8, background: "#000", objectFit: "cover" }}
						/>
					) : (
						<div
							style={{
								height: 84,
								borderRadius: 8,
								border: "1px dashed rgba(255,255,255,0.16)",
								display: "flex",
								alignItems: "center",
								justifyContent: "center",
								opacity: 0.6,
							}}
						>
							手机还没回传画面
						</div>
					)}

					<div style={{ marginTop: 8, opacity: 0.85 }}>{link.message}</div>
					{link.stats && link.stats.packetsLost > 20 ? (
						<div style={{ marginTop: 4, color: "#fbbf24", fontSize: 11.5 }}>
							丢包 {link.stats.packetsLost}：手机离电脑远/信号差时会掉帧，靠近一点或换 5G 频段热点。
						</div>
					) : null}

					<div style={{ marginTop: 10 }}>
						<div style={{ marginBottom: 4, opacity: 0.7 }}>机位</div>
						<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
							{cameraOptions.map((option) => (
								<Chip
									key={option.id}
									active={link.settings.cameraMode === option.id}
									label={option.label}
									title={option.hint}
									onClick={() => link.updateSettings({ cameraMode: option.id })}
								/>
							))}
						</div>
						{link.settings.cameraMode === "dual" ? (
							<>
								<div style={{ margin: "8px 0 4px", opacity: 0.7 }}>排布</div>
								<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
									{layoutOptions.map((option) => (
										<Chip
											key={option.id}
											active={link.settings.cameraLayout === option.id}
											label={option.label}
											title={option.hint}
											onClick={() => link.updateSettings({ cameraLayout: option.id })}
										/>
									))}
								</div>
							</>
						) : null}
						<div style={{ margin: "8px 0 4px", opacity: 0.7 }}>麦克风</div>
						<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
							{micOptions.map((option) => (
								<Chip
									key={option.id}
									active={link.settings.micMode === option.id}
									label={option.label}
									title={option.hint}
									onClick={() => link.updateSettings({ micMode: option.id })}
								/>
							))}
						</div>
					</div>

					<div style={{ marginTop: 10, display: "flex", gap: 8, alignItems: "center" }}>
						{link.stream?.getAudioTracks().length ? (
							<button
								type="button"
								onClick={link.toggleMicMuted}
								title={link.micMuted ? "手机麦克风已静音，点击恢复" : "静音手机麦克风"}
								style={{
									border: "1px solid rgba(255,255,255,0.14)",
									background: link.micMuted ? "rgba(239,68,68,0.18)" : "rgba(255,255,255,0.04)",
									color: "#fff",
									borderRadius: 8,
									padding: "6px 10px",
									cursor: "pointer",
									display: "flex",
									alignItems: "center",
									gap: 4,
									fontSize: 12,
								}}
							>
								{link.micMuted ? <MicOff size={12} /> : <Mic size={12} />}
								{link.micMuted ? "手机麦已静音" : "手机麦开"}
							</button>
						) : null}
						<button
							type="button"
							onClick={() => void link.stop().then(() => setOpen(false))}
							style={{ border: "none", background: "rgba(239,68,68,0.16)", color: "#ff9b9b", borderRadius: 8, padding: "6px 10px", cursor: "pointer", display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}
						>
							<Square size={12} /> 断开
						</button>
					</div>
				</div>
			) : null}
		</div>
	);
}

function Chip({
	active,
	label,
	title,
	onClick,
}: {
	active: boolean;
	label: string;
	title: string;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			title={title}
			onClick={onClick}
			style={{
				border: `1px solid ${active ? "#3d7bff" : "rgba(255,255,255,0.14)"}`,
				background: active ? "rgba(61,123,255,0.24)" : "rgba(255,255,255,0.04)",
				color: "#fff",
				borderRadius: 999,
				padding: "5px 10px",
				fontSize: 11.5,
				cursor: "pointer",
			}}
		>
			{label}
		</button>
	);
}
