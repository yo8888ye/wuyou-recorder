import {
	Check,
	Copy,
	Mic,
	MicOff,
	RefreshCw,
	Smartphone,
	Unplug,
	Video,
	WifiOff,
	X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { usePhoneLink } from "../../hooks/usePhoneLink";
import type { PhoneCameraLayout, PhoneCameraMode, PhoneMicMode } from "../../lib/phoneLink";
import { qrCodeSvg } from "../../lib/qr";
import styles from "./PhoneLinkPanel.module.css";

/**
 * 手机当摄像头面板。
 *
 * 自包含实现（只跟 main 的 phone-link IPC 打交道，不接任何 props），因此同一份组件
 * 可以挂在录制 HUD 的浮层里，也可以挂在编辑器顶栏的胶囊下面。**全应用同一时刻只应
 * 打开一份**：两处同时 start 会各自建立一条 desk 信令，后连的会把先连的挤掉。
 *
 * 一块面板，四种状态：未连接（二维码 + 四位码）→ 连接中（骨架）→ 已连接（设备卡 +
 * 两个开关）→ 断线（重连 / 先用电脑摄像头）。位置不变，只换内容，所以老师不用跟着跳。
 */
export function PhoneLinkPanel({ onClose }: { onClose?: () => void }) {
	const link = usePhoneLink();
	// 会话是模块单例：面板只是它的一个视图，关掉面板不会断连接，重开还在。
	const open = link.info !== null;
	const stage: PhoneStage =
		link.status === "streaming"
			? "online"
			: link.status === "error"
				? "offline"
				: open
					? "connecting"
					: "idle";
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

	const statusTone = stage === "online" ? "live" : stage === "offline" ? "error" : "wait";
	const statusText =
		stage === "online"
			? "已连接"
			: stage === "offline"
				? "已断开"
				: stage === "connecting"
					? link.retrying
						? "重连中"
						: "等待手机"
					: "未连接";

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
	// 画幅按真实读数走：手机竖拍给 9:16，横拍给 16:9，别把横的画面硬塞进竖框里。
	const portrait = link.stats ? link.stats.height > link.stats.width : false;
	const stepIndex = stage === "idle" ? 0 : stage === "connecting" ? 1 : stage === "online" ? 2 : 3;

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
							{link.stats && stage === "online"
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

			{/* 四步状态轨：位置不变，只把当前一步点亮。 */}
			<div className={styles.track} aria-hidden>
				{["未连接", "连接中", "已连接", "断线"].map((label, index) => (
					<span
						key={label}
						className={styles.trackSeg}
						data-on={index <= stepIndex}
						data-cur={index === stepIndex}
						title={label}
					/>
				))}
			</div>

			<div className={styles.body}>
				{stage === "idle" ? (
					<div className={styles.stateCard} data-tone="idle">
						<span className={styles.stateIcon}>
							<WifiOff size={20} />
						</span>
						<div className={styles.stateTitle}>手机还没连上这台电脑</div>
						<div className={styles.stateText}>
							点下面的「连接手机」，电脑会起一个配对服务，生成二维码和四位码。手机上扫一下，或打开地址输码。
						</div>
						<div className={styles.stateFine}>
							没有路由器：手机开热点，在浏览器里打开同一地址也能连。
						</div>
					</div>
				) : null}

				{stage === "connecting" ? (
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
									{/* 配对码用等宽字：8371 不会被念成 8317。 */}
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
						{link.retrying ? (
							<div className={styles.skeleton} aria-hidden>
								<span />
								<span />
								<span />
							</div>
						) : null}
						<div className={styles.hint}>
							手机开热点时，地址改用 <b>{link.info?.lanIps[0] ?? "本机局域网 IP"}</b>。
							<div className={styles.hintFine}>
								证书提示「不安全」点继续访问；iPhone 需在「证书信任设置」里信任本机。
							</div>
						</div>
					</>
				) : null}

				{stage === "online" ? (
					<>
						<div className={styles.stage} data-portrait={portrait || undefined}>
							{link.stream ? (
								<video ref={videoRef} autoPlay muted playsInline />
							) : (
								<div className={styles.stagePlaceholder}>
									<Smartphone size={26} />
									<span>手机还没回传画面</span>
								</div>
							)}
							<span className={styles.stageBadge} data-live={true}>
								<span className={styles.dot} />
								LIVE
							</span>
						</div>

						{/* 设备卡：说清这台手机现在给的是什么画面。 */}
						<div className={styles.deviceCard}>
							<span className={styles.deviceGlyph}>
								<Smartphone size={15} />
							</span>
							<div className={styles.deviceMain}>
								<div className={styles.deviceName}>
									手机画面 · {link.stats ? `${link.stats.width}×${link.stats.height}` : "待读数"}
								</div>
								<div className={styles.deviceMeta}>
									{portrait ? "9:16 竖拍" : "16:9 横拍"} ·{" "}
									{link.stats ? `${link.stats.fps}fps · ${link.stats.rtt}ms` : "延迟待读数"}
									{link.stats && link.stats.packetsLost > 20 ? ` · 丢包 ${link.stats.packetsLost}` : ""}
								</div>
							</div>
							<span className={styles.deviceTag}>已连接</span>
						</div>

						<div className={styles.segGroup}>
							<div className={styles.segTitle}>
								<span>录制时当摄像头</span>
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
								<span>录制时当麦克风</span>
								<span>
									{link.micMuted
										? "手机麦已静音"
										: link.settings.micMode === "mix"
											? "两路混音"
											: "手机麦"}
								</span>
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

						{link.stats && link.stats.packetsLost > 20 ? (
							<div className={styles.hint} data-tone="warn">
								丢包 {link.stats.packetsLost}：手机离电脑远或信号差会掉帧，靠近一点，或换 5G 频段热点。
							</div>
						) : null}
					</>
				) : null}

				{stage === "offline" ? (
					<div className={styles.stateCard} data-tone="error">
						<span className={styles.stateIcon} data-tone="error">
							<Unplug size={20} />
						</span>
						<div className={styles.stateTitle}>手机断开了</div>
						<div className={styles.stateText}>
							{link.message ?? "手机那一端关掉了页面或网络断了。"}
							。现在重连，或者先拿电脑摄像头把这节课录下来。
						</div>
						<div className={styles.stateFine}>重连会沿用原来的配对码；手机端重新打开页面即可。</div>
					</div>
				) : null}
			</div>

			{open ? (
				<div className={styles.promise}>
					<Check size={11} /> 收起面板不会断开连接
				</div>
			) : null}

			<footer className={styles.footer}>
				{stage === "idle" ? (
					<button type="button" className={styles.cta} onClick={() => void link.start()}>
						<Smartphone size={14} /> 连接手机
					</button>
				) : null}

				{stage === "connecting" ? (
					<>
						<button
							type="button"
							className={styles.cta}
							data-on={true}
							onClick={() => onClose?.()}
						>
							我已在手机上打开了
						</button>
						<button type="button" className={styles.ghost} onClick={() => void link.stop()}>
							关闭连接
						</button>
					</>
				) : null}

				{stage === "online" ? (
					<>
						<button type="button" className={styles.cta} onClick={() => onClose?.()}>
							<Video size={14} /> 完成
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
						{/* 断开:先把这台手机摘掉，而不是收面板。收面板是「完成」，连接还留着
						     （面板脚注一直这么承诺）；断开要停配对服务、关 Peer、清画面，
						     手机端随之掉线，重连得重新扫码。断开后回到未连接态，可以再点连接。 */}
						<button
							type="button"
							className={styles.ghost}
							title="断开手机连接：手机会掉线，再连需要重新扫码"
							aria-label="断开手机连接"
							onClick={() => void link.stop()}
						>
							<Unplug size={13} /> 断开连接
						</button>
					</>
				) : null}

				{stage === "offline" ? (
					<>
						<button type="button" className={styles.cta} onClick={() => void link.start()}>
							<RefreshCw size={14} /> 重新连接
						</button>
						<button type="button" className={styles.ghost} onClick={() => void link.stop()}>
							先用电脑摄像头录
						</button>
					</>
				) : null}
			</footer>
		</section>
	);
}

type PhoneStage = "idle" | "connecting" | "online" | "offline";
