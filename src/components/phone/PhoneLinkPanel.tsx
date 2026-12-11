import { Check, Copy, Mic, MicOff, Phone, RefreshCw, Smartphone, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { usePhoneLink } from "../../hooks/usePhoneLink";
import type { PhoneCameraLayout, PhoneCameraMode, PhoneMicMode } from "../../lib/phoneLink";
import { qrCodeSvg } from "../../lib/qr";
import styles from "./PhoneLinkPanel.module.css";

/**
 * 手机当摄像头面板。
 *
 * 自包含实现（只跟 main 的 phone-link IPC 打交道，不接任何 props），因此同一份组件
 * 可以挂在录制 HUD 的浮层里，也可以挂在编辑器顶栏的下拉里。**全应用同一时刻只应
 * 打开一份**：两处同时 start 会各自建立一条 desk 信令，后连的会把先连的挤掉。
 */
export function PhoneLinkPanel({ onClose }: { onClose?: () => void }) {
	const link = usePhoneLink();
	const [open, setOpen] = useState(false);
	const [copied, setCopied] = useState(false);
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
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		} catch {
			// 剪贴板不可用时地址仍然显示在面板上，可以手抄。
		}
	};

	const statusTone =
		link.status === "streaming" ? "live" : link.status === "error" ? "error" : "wait";
	const statusText =
		link.status === "streaming"
			? "已连接"
			: link.status === "error"
				? "连接异常"
				: link.retrying
					? "重连中"
					: link.status === "idle"
						? "未连接"
						: "等待手机";

	// 二维码与配对码等价：扫码直接打开同一个地址，手动输入则走配对码。
	// 二维码直接带配对码：扫码打开就是连着，不用再敲数字；手输配对码走另一条路。
	const qrUrl = link.info ? `${link.info.urls[0]}?code=${link.info.code}` : "";
	const qrSvg = qrCodeSvg(qrUrl);

	const cameraOptions: { id: PhoneCameraMode; label: string; hint: string }[] = [
		{ id: "phone-only", label: "单机位", hint: "录制只取手机画面" },
		{ id: "dual", label: "两机位", hint: "电脑＋手机合成一张画面" },
	];
	const layoutOptions: { id: PhoneCameraLayout; label: string; hint: string }[] = [
		{ id: "side-by-side", label: "并排", hint: "左电脑、右手机" },
		{ id: "pip", label: "画中画", hint: "电脑铺满，手机小窗在左下" },
	];
	const micOptions: { id: PhoneMicMode; label: string; hint: string }[] = [
		{ id: "phone-only", label: "手机麦", hint: "电脑麦克风关掉，只用手机的" },
		{ id: "mix", label: "两路混音", hint: "电脑＋手机两路叠成一路" },
	];

	const hasPhoneAudio = (link.stream?.getAudioTracks().length ?? 0) > 0;

	return (
		<section className={styles.panel} role="dialog" aria-label="手机当摄像头">
			<header className={styles.header}>
				<span className={styles.headerGlow} aria-hidden />
				<div className={styles.titleRow}>
					<span className={styles.phoneGlyph}>
						<Smartphone size={16} />
					</span>
					<div style={{ minWidth: 0 }}>
						<div className={styles.title}>手机当摄像头</div>
						<div className={styles.subtitle}>
							{link.stats && link.status === "streaming"
								? `${link.stats.width}×${link.stats.height} · ${link.stats.fps}fps · ${link.stats.rtt}ms`
								: "手机拍人像、顺便收音"}
						</div>
					</div>
				</div>
				<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
					<span className={styles.status} data-tone={statusTone}>
						<span className={styles.dot} style={{ display: "inline-block", marginRight: 5 }} />
						{statusText}
					</span>
					{onClose ? (
						<button type="button" className={styles.closeBtn} aria-label="关闭" onClick={onClose}>
							<X size={13} />
						</button>
					) : null}
				</div>
			</header>

			<div className={styles.stage}>
				{link.stream ? (
					<video ref={videoRef} autoPlay muted playsInline />
				) : (
					<div className={styles.stagePlaceholder}>
						<Phone size={26} />
						<span>{open ? "手机还没回传画面" : "点下方「连接手机」开始配对"}</span>
					</div>
				)}
				<span className={styles.stageBadge} data-live={link.status === "streaming"}>
					<span className={styles.dot} />
					{link.status === "streaming" ? "LIVE" : "STANDBY"}
				</span>
			</div>

			{open ? (
				<>
					<div className={styles.pairCard}>
						<div className={styles.pairHead}>
							<span>手机扫码，或手动输入配对码</span>
							<span className={styles.pairOr}>二选一</span>
						</div>
						<div className={styles.qrWrap}>
							{qrSvg ? (
								<div
									className={styles.qrImage}
									// 自绘 SVG（见 lib/qr.ts），不加载任何外部图片资源。
									dangerouslySetInnerHTML={{ __html: qrSvg }}
								/>
							) : (
								<div className={styles.qrFallback}>二维码生成中…</div>
							)}
							<div className={styles.qrSide}>
								<span className={styles.qrTip}>
									手机相机/微信扫一扫打开；也可以打开下面地址后输入配对码。
								</span>
								<button
									type="button"
									className={styles.qrCopy}
									onClick={() => void copy(link.info?.urls[0] ?? "")}
								>
									<Copy size={11} /> 复制网址
								</button>
							</div>
						</div>
						<div className={styles.pairRow}>
							<span className={styles.pairLabel}>
								配对码
								{copied ? <span className={styles.copied}>　已复制地址</span> : null}
							</span>
							<span style={{ display: "flex", alignItems: "center", gap: 8 }}>
								<span className={styles.pairCode}>{link.info?.code ?? "····"}</span>
								<button
									type="button"
									className={styles.iconBtn}
									title="换一个配对码"
									aria-label="换一个配对码"
									onClick={() => void link.regenerateCode()}
								>
									<RefreshCw size={12} />
								</button>
							</span>
						</div>
						<div
							className={styles.urlRow}
							role="button"
							tabIndex={0}
							title="点击复制"
							onClick={() => void copy(link.info?.urls[0] ?? "")}
							onKeyDown={(event) => {
								if (event.key === "Enter" || event.key === " ") {
									event.preventDefault();
									void copy(link.info?.urls[0] ?? "");
								}
							}}
						>
							<code>{link.info?.urls[0] ?? "正在启动连接服务…"}</code>
							<Copy size={12} style={{ flexShrink: 0, opacity: 0.75 }} />
						</div>
					</div>

					<div className={styles.segGroup}>
						<div className={styles.segTitle}>
							<span>机位</span>
							<span>{link.settings.cameraMode === "dual" ? "电脑＋手机" : "只用手机"}</span>
						</div>
						<div className={styles.segTrack} role="group" aria-label="机位">
							{cameraOptions.map((option) => (
								<button
									key={option.id}
									type="button"
									className={styles.segBtn}
									data-on={link.settings.cameraMode === option.id}
									title={option.hint}
									onClick={() => link.updateSettings({ cameraMode: option.id })}
								>
									{link.settings.cameraMode === option.id ? <Check size={11} /> : null}
									{option.label}
								</button>
							))}
						</div>
						{link.settings.cameraMode === "dual" ? (
							<div className={styles.segTrack} role="group" aria-label="排布">
								{layoutOptions.map((option) => (
									<button
										key={option.id}
										type="button"
										className={styles.segBtn}
										data-on={link.settings.cameraLayout === option.id}
										title={option.hint}
										onClick={() => link.updateSettings({ cameraLayout: option.id })}
									>
										{option.label}
									</button>
								))}
							</div>
						) : null}
					</div>

					<div className={styles.segGroup}>
						<div className={styles.segTitle}>
							<span>麦克风</span>
							<span>{link.micMuted ? "手机麦已静音" : link.settings.micMode === "mix" ? "两路混音" : "手机麦"}</span>
						</div>
						<div className={styles.segTrack} role="group" aria-label="麦克风">
							{micOptions.map((option) => (
								<button
									key={option.id}
									type="button"
									className={styles.segBtn}
									data-on={link.settings.micMode === option.id}
									title={option.hint}
									onClick={() => link.updateSettings({ micMode: option.id })}
								>
									{option.label}
								</button>
							))}
						</div>
					</div>

					<div className={styles.hint}>
						扫码或打开上面地址、输入配对码。没有 WiFi：手机开热点，地址改用
						<b>{link.info?.lanIps[0] ?? "本机局域网 IP"}</b>。
						<div className={styles.hintFine}>
							证书提示「不安全」点继续访问；iPhone 需在「证书信任设置」里信任本机。
						</div>
					</div>

					{link.status === "error" && link.message ? (
						<div className={styles.hint} data-tone="warn">
							{link.message}
						</div>
					) : null}

					{link.stats && link.stats.packetsLost > 20 ? (
						<div className={styles.hint} data-tone="warn">
							丢包 {link.stats.packetsLost}：手机离电脑远或信号差会掉帧，靠近一点，或换 5G 频段热点。
						</div>
					) : null}
				</>
			) : null}

			<footer className={styles.footer}>
				<button
					type="button"
					className={styles.cta}
					data-on={open}
					onClick={() => {
						if (open) {
							setOpen(false);
							void link.stop();
							return;
						}
						setOpen(true);
						void link.start();
					}}
				>
					{open ? (
						<>
							<X size={14} /> 关闭连接
						</>
					) : (
						<>
							<Smartphone size={14} /> 连接手机
						</>
					)}
				</button>
				{hasPhoneAudio ? (
					<button
						type="button"
						className={styles.ghost}
						data-on={link.micMuted}
						aria-pressed={link.micMuted}
						title={link.micMuted ? "手机麦克风已静音，点击恢复" : "静音手机麦克风"}
						onClick={link.toggleMicMuted}
					>
						{link.micMuted ? <MicOff size={13} /> : <Mic size={13} />}
					</button>
				) : null}
			</footer>
		</section>
	);
}
