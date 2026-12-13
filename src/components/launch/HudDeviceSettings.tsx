import { Check, X } from "lucide-react";
import { memo, useEffect, useRef } from "react";
import { useAudioLevelMeter } from "../../hooks/useAudioLevelMeter";
import type { CameraDevice } from "../../hooks/useCameraDevices";
import { useCameraPreviewStream } from "../../hooks/useCameraPreviewStream";
import type { MicrophoneDevice } from "../../hooks/useMicrophoneDevices";
import {
	WEBCAM_QUALITY_IDS,
	WEBCAM_QUALITY_PRESETS,
	type WebcamQualityId,
} from "../../hooks/webcamCaptureTarget";
import { isPhoneCameraId, isPhoneMicId } from "@/lib/phoneLinkDevices";
import { Tooltip } from "../ui/tooltip";
import styles from "./LaunchWindow.module.css";

const LEVEL_SEGMENTS = 12;
const LEVEL_SEGMENT_KEYS = Array.from({ length: LEVEL_SEGMENTS }, (_, i) => `segment-${i}`);

export interface HudDeviceSettingsLabels {
	title: string;
	close: string;
	microphone: string;
	camera: string;
	micLevel: string;
	micHint: string;
	noMicrophones: string;
	searching: string;
	noCameras: string;
	cameraUnavailable: string;
	preview: string;
	previewUnavailable: string;
	about: string;
	checkForUpdates: string;
	checkingForUpdates: string;
	cameraQuality: string;
	cameraQualityOptions: Record<WebcamQualityId, string>;
}

/** Segmented input-level bar, driven by the live analyser. */
const LevelMeter = memo(function LevelMeter({ level }: { level: number }) {
	const lit = Math.round((Math.min(100, Math.max(0, level)) / 100) * LEVEL_SEGMENTS);
	return (
		<div className={styles.levelMeter} role="meter" aria-valuenow={Math.round(level)}>
			{LEVEL_SEGMENT_KEYS.map((key, index) => (
				<span
					key={key}
					className={`${styles.levelSegment} ${index < lit ? styles.levelSegmentOn : ""}`}
				/>
			))}
		</div>
	);
});

function CameraPreview({
	stream,
	error,
	unavailableLabel,
	portrait = false,
}: {
	stream: MediaStream | null;
	error: string | null;
	unavailableLabel: string;
	/** 选了手机机位：画面是 9:16 的竖屏，框跟着变窄，别拿 16:9 横向裁掉半张脸。 */
	portrait?: boolean;
}) {
	// 手机自拍画面不镜像：镜像会让人以为手机在左右反着拍。
	const frameClass = [styles.cameraPreview, portrait ? styles.cameraPreviewPortrait : ""]
		.filter(Boolean)
		.join(" ");
	const videoRef = useRef<HTMLVideoElement | null>(null);

	useEffect(() => {
		const video = videoRef.current;
		if (!video) return;
		video.srcObject = stream;
		return () => {
			video.srcObject = null;
		};
	}, [stream]);

	if (error || !stream) {
		return (
			<div className={frameClass}>
				<span className={styles.cameraPreviewFallback}>{error ? unavailableLabel : ""}</span>
			</div>
		);
	}

	// No <track>: this is a live self-view with no audio and nothing to caption.
	return (
		<video
			ref={videoRef}
			className={`${frameClass}${portrait ? ` ${styles.cameraPreviewPlain}` : ""}`}
			autoPlay
			muted
			playsInline
		/>
	);
}

/**
 * Device selection *and* verification in one place.
 *
 * Picking a device here never turns anything on: the HUD's mic and camera
 * buttons are plain on/off toggles that use whatever is selected here, which is
 * what separates "choose my hardware" from "start capturing it". While this
 * panel is open it holds its own preview stream and analyser so the user can
 * confirm the device actually works before recording — those are torn down with
 * the panel and are entirely separate from the recorder's capture streams.
 */
export const HudDeviceSettings = memo(function HudDeviceSettings({
	detached = false,
	showMicrophone,
	micDevices,
	cameraDevices,
	activeMicId,
	activeCameraId,
	cameraLoading,
	cameraError,
	labels,
	versionLabel,
	canCheckForUpdates,
	checkingForUpdates,
	cameraQuality,
	onSelectCameraQuality,
	onSelectMic,
	onSelectCamera,
	onCheckForUpdates,
	onClose,
	onOpenPhoneLink,
	captureActive = false,
	phoneStream = null,
	panelRef,
}: {
	detached?: boolean;
	/** False where a take cannot record the microphone (see `canRecordMicrophone`). */
	showMicrophone: boolean;
	micDevices: MicrophoneDevice[];
	cameraDevices: CameraDevice[];
	activeMicId: string | undefined;
	activeCameraId: string | undefined;
	cameraLoading: boolean;
	cameraError: string | null;
	labels: HudDeviceSettingsLabels;
	/** Already interpolated ("Version 1.9.6"), or null while the main process has not
	 *  answered — the About block stays out rather than reading "Version undefined". */
	versionLabel: string | null;
	canCheckForUpdates: boolean;
	checkingForUpdates: boolean;
	cameraQuality: WebcamQualityId;
	onSelectCameraQuality: (quality: WebcamQualityId) => void;
	onSelectMic: (device: MicrophoneDevice) => void;
	onSelectCamera: (device: CameraDevice) => void;
	onCheckForUpdates: () => void;
	onClose: () => void;
	/** 手机连接现在是工具栏上的独立入口；这里只留一条跳转，不再重复挂面板。 */
	onOpenPhoneLink?: () => void;
	/**
	 * 录制进行中。Windows 原生采集由 helper 独占摄像头，这里的自检预览必须让位：
	 * 面板开着预览同时录制，Chromium 会先把设备抓在手里，helper 打开成功却一帧
	 * 都拿不到，最后落一个 0 字节的 webcam 文件（`the webcam file is empty`）。
	 */
	captureActive?: boolean;
	/** 手机回传的画面（选了「手机摄像头」时用它做预览，不去动硬件）。 */
	phoneStream?: MediaStream | null;
	panelRef: (el: HTMLDivElement | null) => void;
}) {
	// Only reach for hardware that is actually there — otherwise opening the panel
	// on a machine with no webcam fires a getUserMedia that can only fail.
	const phoneCameraSelected = isPhoneCameraId(activeCameraId);
	const hasCamera = cameraDevices.length > 0 && !cameraError && !cameraLoading;
	const phoneMicSelected = isPhoneMicId(activeMicId);
	const { level } = useAudioLevelMeter({
		// 手机麦克风不是系统设备，交给系统采只会失败；电平条在面板里另说。
		enabled: showMicrophone && micDevices.length > 0 && !phoneMicSelected,
		deviceId: activeMicId && activeMicId !== "default" && !phoneMicSelected ? activeMicId : undefined,
	});
	const { stream: hardwareStream, error: previewError } = useCameraPreviewStream({
		enabled: hasCamera && !captureActive && !phoneCameraSelected,
		deviceId: phoneCameraSelected ? undefined : activeCameraId,
	});
	// 选了手机机位就直接预览手机回传，不去抢硬件摄像头（抢了就会和录制端打架）。
	const stream = phoneCameraSelected ? phoneStream : hardwareStream;
	// 摄像头真实上限：预设高于它的那几档选中也只是「请求」，用来提前说清楚。
	const cameraMax = stream?.getVideoTracks()[0]?.getCapabilities?.() as
		| { width?: { max?: number } }
		| undefined;
	const cameraMaxWidth = typeof cameraMax?.width?.max === "number" ? cameraMax.width.max : undefined;

	const controls = (
		<>
			{/* 手机当摄像头是录制里最常用的一路机位，所以在面板第一行给入口，而不是
			    让用户一路滚到底去发现。真正的面板由工具栏按钮打开（HudPhoneButton）。 */}
			{onOpenPhoneLink ? (
				<button
					type="button"
					data-testid="device-settings-open-phone-link"
					onClick={onOpenPhoneLink}
					style={{
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						gap: 10,
						width: "100%",
						marginBottom: 10,
						padding: "9px 12px",
						borderRadius: 10,
						border: "1px solid rgba(16,185,129,0.45)",
						background: "rgba(16,185,129,0.10)",
						color: "#eaf7f1",
						cursor: "pointer",
						fontSize: 12.5,
					}}
				>
					<span>📱 手机当摄像头 · 用手机拍人像、收声</span>
					<span style={{ color: "#10b981", fontWeight: 600 }}>打开 ›</span>
				</button>
			) : null}
			{showMicrophone ? (
				<>
					<div className={styles.hudMenuSectionLabel}>{labels.microphone}</div>
					{micDevices.length === 0 ? (
						<div className={styles.hudModalEmpty}>{labels.noMicrophones}</div>
					) : (
						micDevices.map((device) => {
							const isActive = device.deviceId === activeMicId;
							return (
								<button
									key={device.deviceId}
									type="button"
									role="menuitemradio"
									aria-checked={isActive}
									onClick={() => onSelectMic(device)}
									className={`${styles.languageMenuItem} ${isActive ? styles.languageMenuItemActive : ""}`}
								>
									<span className="truncate">{device.label}</span>
									{isActive ? <Check size={14} className="text-white/85" /> : null}
								</button>
							);
						})
					)}
					<div className={styles.hudModalMeterRow}>
						<span className={styles.hudModalMeterLabel}>{labels.micLevel}</span>
						<LevelMeter level={level} />
					</div>
					<div className={styles.hudModalHint}>{labels.micHint}</div>
				</>
			) : null}

			<div className={styles.hudMenuSectionLabel}>{labels.camera}</div>
			{cameraLoading ? (
				<div className={styles.hudModalEmpty}>{labels.searching}</div>
			) : cameraError ? (
				<div className={styles.hudModalEmpty}>{labels.cameraUnavailable}</div>
			) : cameraDevices.length === 0 ? (
				<div className={styles.hudModalEmpty}>{labels.noCameras}</div>
			) : (
				cameraDevices.map((device) => {
					const isActive = device.deviceId === activeCameraId;
					return (
						<button
							key={device.deviceId}
							type="button"
							role="menuitemradio"
							aria-checked={isActive}
							onClick={() => onSelectCamera(device)}
							className={`${styles.languageMenuItem} ${isActive ? styles.languageMenuItemActive : ""}`}
						>
							<span className="truncate">{device.label}</span>
							{isActive ? <Check size={14} className="text-white/85" /> : null}
						</button>
					);
				})
			)}
			{hasCamera ? (
				<>
					{/* Below the device list, because it qualifies the camera picked
					    above. Hidden with no camera present -- a resolution control
					    over "No camera found" cannot do anything. */}
					<div className={styles.hudModalMeterRow}>
						<span className={styles.hudModalMeterLabel}>{labels.cameraQuality}</span>
					</div>
					{WEBCAM_QUALITY_IDS.map((quality) => {
						const isActive = quality === cameraQuality;
						return (
							<button
								key={quality}
								type="button"
								role="menuitemradio"
								aria-checked={isActive}
								data-testid={`camera-quality-${quality}`}
								onClick={() => onSelectCameraQuality(quality)}
								className={`${styles.languageMenuItem} ${isActive ? styles.languageMenuItemActive : ""}`}
							>
								<span className="truncate">
									{labels.cameraQualityOptions[quality]}
									{cameraMaxWidth !== undefined &&
										WEBCAM_QUALITY_PRESETS[quality].width > cameraMaxWidth ? (
										<span style={{ opacity: 0.6, fontSize: 11 }}>
											（本机摄像头不支持）
										</span>
									) : null}
								</span>
								{isActive ? <Check size={11} className="text-white/85" /> : null}
							</button>
						);
					})}
					<div className={styles.hudModalMeterRow}>
						<span className={styles.hudModalMeterLabel}>{labels.preview}</span>
					</div>
					{captureActive ? (
						<div style={{ fontSize: 12, opacity: 0.75, lineHeight: 1.6 }}>
							录制进行中：摄像头已交给采集端独占，这里暂停自检预览（否则采集端会拿不到画面）。
						</div>
					) : (
						<CameraPreview
							stream={stream}
							error={previewError}
							unavailableLabel={labels.previewUnavailable}
							portrait={phoneCameraSelected}
						/>
					)}
				</>
			) : null}

			{/* The HUD has no other settings surface, and an app the user cannot ask "which
			    version am I running?" is an app whose bug reports arrive without one. The
			    update button is absent — not disabled — where a package manager owns the
			    update; see electron/install-channel.ts. */}
			{versionLabel ? (
				<>
					<div className={styles.hudMenuSectionLabel}>{labels.about}</div>
					<div className={styles.hudModalAboutRow}>
						<span className={styles.hudModalVersion}>{versionLabel}</span>
						{canCheckForUpdates ? (
							<button
								type="button"
								data-testid="hud-check-for-updates"
								onClick={onCheckForUpdates}
								disabled={checkingForUpdates}
								className={styles.hudModalAboutAction}
							>
								{checkingForUpdates ? labels.checkingForUpdates : labels.checkForUpdates}
							</button>
						) : null}
					</div>
				</>
			) : null}
		</>
	);

	return (
		<div
			ref={panelRef}
			data-hud-interactive="true"
			data-testid="hud-device-settings"
			role="dialog"
			aria-label={labels.title}
			className={`${styles.hudModal} ${styles.electronNoDrag} ${detached ? styles.hudModalDetached : `${styles.hudScrollbar} animate-mic-panel-in`}`}
		>
			<div className={styles.hudModalHeader}>
				<span className={styles.hudModalTitle}>{labels.title}</span>
				{/* Beside the X, not above it: the inline panel may have little space over its header. */}
				<Tooltip content={labels.close} side="left">
					<button
						type="button"
						aria-label={labels.close}
						onClick={onClose}
						className={styles.hudModalClose}
					>
						<X size={16} />
					</button>
				</Tooltip>
			</div>
			{detached ? (
				<div className={`${styles.hudModalBody} ${styles.hudScrollbar}`}>{controls}</div>
			) : (
				controls
			)}
		</div>
	);
});
