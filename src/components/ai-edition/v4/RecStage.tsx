import {
	Camera,
	CameraOff,
	ChevronDown,
	FolderOpen,
	LayoutGrid,
	Loader2,
	MicOff,
	Mic as MicOn,
	Monitor,
	MonitorSmartphone,
	MousePointer2,
	Sparkles,
	Timer,
	Volume2,
	VolumeX,
	ZoomIn,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { AudioLevelMeter } from "@/components/ui/audio-level-meter";
import { Tooltip } from "@/components/ui/tooltip";
import { useScopedT } from "@/contexts/I18nContext";
import { useAudioLevelMeter } from "@/hooks/useAudioLevelMeter";
import { type CameraDevice, useCameraDevices } from "@/hooks/useCameraDevices";
import { useCameraPreviewStream } from "@/hooks/useCameraPreviewStream";
import { useEditableCursorAvailable } from "@/hooks/useEditableCursorAvailable";
import { useMicrophoneDevices } from "@/hooks/useMicrophoneDevices";
import { usePortalOwnsSource } from "@/hooks/usePortalOwnsSource";
import { canTurnCameraOn } from "@/lib/cameraAvailability";
import { canTurnMicrophoneOn } from "@/lib/microphoneAvailability";
import { isPhoneCameraId, PHONE_CAMERA_DUAL_ID, PHONE_CAMERA_ID } from "@/lib/phoneLinkDevices";
import { subscribePhoneStream } from "@/lib/phoneLinkStream";
import { canRecordMicrophone, getPlatform } from "@/utils/platformUtils";
import styles from "./EditorShellV4.module.css";

interface RecordingPrefsState {
	micEnabled: boolean;
	micDeviceId: string | null;
	micDeviceName: string | null;
	camEnabled: boolean;
	camDeviceId: string | null;
	camDeviceName: string | null;
	systemAudioEnabled: boolean;
	cursorCaptureMode: "editable-overlay" | "system";
	hideDesktopIcons: boolean;
	autoZoomEnabled: boolean;
	micDenoise: boolean;
	micAutoGain: boolean;
	countdownSeconds: number;
	/** 成片尺寸：`"hd"` = 16:9 1080p（比例不同从源头裁边），`"native"` 跟屏幕。 */
	videoTarget: "native" | "hd";
}

const DEFAULT_PREFS: RecordingPrefsState = {
	micEnabled: false,
	micDeviceId: null,
	micDeviceName: null,
	camEnabled: false,
	camDeviceId: null,
	camDeviceName: null,
	systemAudioEnabled: false,
	cursorCaptureMode: "editable-overlay",
	hideDesktopIcons: false,
	autoZoomEnabled: true,
	micDenoise: true,
	micAutoGain: false,
	countdownSeconds: 3,
	videoTarget: "native",
};

/** The last segment of a Windows or POSIX path; a drive root keeps its letter. */
function folderName(folderPath: string): string {
	return folderPath.split(/[\\/]/).filter(Boolean).pop() ?? folderPath;
}

function normalizedRecordingPrefs(prefs: Partial<RecordingPrefsState>): RecordingPrefsState {
	const next = { ...DEFAULT_PREFS, ...prefs };
	// A saved microphone is not applied where a take cannot record it (#700): no
	// meter holding the microphone open for a take that will not have it.
	return { ...next, micEnabled: next.micEnabled && canRecordMicrophone() };
}

/**
 * Rec-mode stage. The real capture pipeline lives in the standalone recorder
 * HUD window (`electronAPI.startNewRecording`); this stage is a pre-flight
 * config panel — source/mic/camera/cursor — that hands off to the HUD when
 * the user hits record. It shares state with the HUD through the same
 * cross-window bridges the rest of the app uses (main-process recording
 * prefs + selected-source IPC, useMicrophoneDevices/useCameraDevices for
 * enumeration) rather than owning an invented copy — and, unlike the HUD's
 * own floating pill toolbar, it lays that state out as a normal settings
 * panel sized for the editor's real estate, with a live camera/mic preview
 * so device selection is verifiably wired to real hardware instead of just
 * flipping a boolean.
 */
export function RecStage({
	onStartRecording,
	onClose,
}: {
	onStartRecording: () => void;
	onClose?: () => void;
}) {
	const t = useScopedT("editor");
	const [prefs, setPrefsState] = useState<RecordingPrefsState>(DEFAULT_PREFS);
	// Bumped by every local change and every pushed snapshot, so the re-read after a
	// failed write can tell that something newer has landed since.
	const prefsRevision = useRef(0);
	useEffect(() => {
		let cancelled = false;
		let receivedNewerSnapshot = false;
		const unsubscribe = window.electronAPI?.onRecordingPrefsChanged?.((next) => {
			receivedNewerSnapshot = true;
			prefsRevision.current += 1;
			if (!cancelled) setPrefsState(normalizedRecordingPrefs(next));
		});
		void window.electronAPI
			?.getRecordingPrefs?.()
			.then((p) => {
				if (!cancelled && !receivedNewerSnapshot && p) {
					setPrefsState(normalizedRecordingPrefs(p));
				}
			})
			.catch((err) => {
				// Bare ipcRenderer.invoke — rejects if the main handler throws. Keeping
				// DEFAULT_PREFS is a fine outcome; an unhandled rejection is not.
				console.warn("[rec-stage] failed to read the recording prefs:", err);
			});
		return () => {
			cancelled = true;
			unsubscribe?.();
		};
	}, []);
	const updatePrefs = (patch: Partial<RecordingPrefsState>) => {
		const revision = ++prefsRevision.current;
		// The write is fired beside the optimistic patch rather than inside the updater:
		// an updater is expected to be pure, and React re-invokes it under StrictMode,
		// which sent every preference change twice.
		setPrefsState((prev) => ({ ...prev, ...patch }));
		void window.electronAPI?.setRecordingPrefs?.(patch).catch(async (err) => {
			console.warn("[rec-stage] failed to persist the recording prefs:", err);
			// Optimistic, then reconciled. The durable value is what the fresh-recording
			// import reads back when it decides whether to place zooms, so a rejected
			// write that left the patch on screen would have the user looking at Off
			// while the next take still gets decorated. Re-read rather than invert the
			// patch, and drop the answer if a pushed snapshot or a later change landed
			// meanwhile: either is newer than what this re-read can say.
			try {
				const current = await window.electronAPI?.getRecordingPrefs?.();
				if (current && revision === prefsRevision.current) {
					setPrefsState(normalizedRecordingPrefs(current));
				}
			} catch (readErr) {
				console.warn("[rec-stage] failed to re-read the recording prefs:", readErr);
			}
		});
	};

	// Through the HUD toggle's own check: a camera that cannot be opened is never stored as on.
	const toggleCamera = () => {
		if (prefs.camEnabled) {
			updatePrefs({ camEnabled: false });
			return;
		}
		void canTurnCameraOn(t)
			.then((ok) => {
				if (ok) updatePrefs({ camEnabled: true });
			})
			.catch((err) => {
				console.warn("[rec-stage] camera check failed:", err);
			});
	};

	// The same check as the HUD toggle: no input listed, never stored as on (#995).
	// A second click while the check runs takes the first one back: the last click wins.
	const micTurningOn = useRef(false);
	const toggleMicrophone = () => {
		if (prefs.micEnabled) {
			updatePrefs({ micEnabled: false });
			return;
		}
		if (micTurningOn.current) {
			micTurningOn.current = false;
			return;
		}
		micTurningOn.current = true;
		void canTurnMicrophoneOn(t)
			.then((ok) => {
				const wanted = micTurningOn.current;
				micTurningOn.current = false;
				if (ok && wanted) updatePrefs({ micEnabled: true });
			})
			.catch((err) => {
				micTurningOn.current = false;
				console.warn("[rec-stage] microphone check failed:", err);
			});
	};

	const micDevices = useMicrophoneDevices(
		prefs.micEnabled,
		prefs.micDeviceId ?? undefined,
		prefs.micDeviceName ?? undefined,
	);
	const camDevices = useCameraDevices(
		true,
		prefs.camDeviceId ?? undefined,
		prefs.camDeviceName ?? undefined,
	);

	// Seed the device hooks' local "selected" state from the persisted prefs
	// once devices are enumerated, so the dropdown reflects the last real
	// choice instead of the hook's own "first device" default.
	useEffect(() => {
		if (prefs.micDeviceId && micDevices.devices.some((d) => d.deviceId === prefs.micDeviceId)) {
			micDevices.setSelectedDeviceId(prefs.micDeviceId);
		}
	}, [prefs.micDeviceId, micDevices.devices, micDevices.setSelectedDeviceId]);
	useEffect(() => {
		if (prefs.camDeviceId && camDevices.devices.some((d) => d.deviceId === prefs.camDeviceId)) {
			camDevices.setSelectedDeviceId(prefs.camDeviceId);
		}
	}, [prefs.camDeviceId, camDevices.devices, camDevices.setSelectedDeviceId]);

	// Live proof the selected devices actually work — a level meter for mic,
	// a real <video> feed for camera — instead of just toggling a pref flag.
	const { level: micLevel } = useAudioLevelMeter({
		enabled: prefs.micEnabled && micDevices.isReady && micDevices.devices.length > 0,
		deviceId:
			micDevices.selectedDeviceId && micDevices.selectedDeviceId !== "default"
				? micDevices.selectedDeviceId
				: undefined,
	});
	// 手机回传的是 WebRTC 流，系统枚举里永远看不到它 —— 编辑器自己也得把它列出来，
	// 否则「用手机摄像头」这个入口只存在于录制窗口的齿轮里，用户在录制页找不到。
	const [phoneStream, setPhoneStream] = useState<MediaStream | null>(null);
	useEffect(() => subscribePhoneStream(setPhoneStream), []);
	const phoneLive = phoneStream !== null;
	// 条目常驻：没连上时标「未连接」，而不是整条藏起来 —— 藏起来就等于没有入口。
	const phoneSuffix = phoneLive ? "" : " · 未连接";
	const cameraOptions: CameraDevice[] = [
		{ deviceId: PHONE_CAMERA_ID, label: `手机摄像头（无线）${phoneSuffix}`, groupId: "phone" },
		{
			deviceId: PHONE_CAMERA_DUAL_ID,
			label: `手机＋电脑（双机位）${phoneSuffix}`,
			groupId: "phone",
		},
		...camDevices.devices.filter((d) => !isPhoneCameraId(d.deviceId)),
	];
	const usingPhone = isPhoneCameraId(camDevices.selectedDeviceId);

	// 电脑一个摄像头都没有（多数教室机）而手机正在回传：默认就选手机。
	// 不选的话预览是黑的，用户还得从下拉框里自己猜要选哪一条。
	useEffect(() => {
		if (!phoneLive || camDevices.isLoading || camDevices.devices.length > 0) return;
		if (isPhoneCameraId(camDevices.selectedDeviceId)) return;
		camDevices.setSelectedDeviceId(PHONE_CAMERA_ID);
	}, [
		phoneLive,
		camDevices.isLoading,
		camDevices.devices,
		camDevices.selectedDeviceId,
		camDevices.setSelectedDeviceId,
	]);
	// 手机连上了、电脑又没有摄像头，但人像开关还关着：这一场录下来就是纯屏幕，用户
	// 回头一定以为「手机都连上了怎么没有人像」（真机：session.json 里只有 screenVideoPath）。
	// 所以手机画面一到就替他把开关打开，并说一句话，而不是让他录完才发现。
	const autoEnabledCameraFor = useRef<MediaStream | null>(null);
	useEffect(() => {
		if (!phoneStream || autoEnabledCameraFor.current === phoneStream) return;
		// 有电脑摄像头的人不该被替做决定：他们关掉开关可能是为了只用屏幕。
		if (camDevices.isLoading || camDevices.devices.length > 0) return;
		autoEnabledCameraFor.current = phoneStream;
		if (prefs.camEnabled) return;
		updatePrefs({ camEnabled: true });
		toast.info("手机已连接，已自动打开人像；只想要屏幕的话点一下开关关掉即可。");
	}, [phoneStream, prefs.camEnabled, camDevices.isLoading, camDevices.devices.length]);

	const { stream: cameraStream, error: cameraError } = useCameraPreviewStream({
		enabled: prefs.camEnabled && !usingPhone,
		deviceId: usingPhone ? undefined : camDevices.selectedDeviceId || undefined,
	});
	// 摄像头开关关着的时候不能显示手机画面：否则用户看着画面以为「录了手机」，
	// 实际这一条根本没有摄像头（真机：录完主界面没有摄像头、布局面板全灰）。
	const previewStream = usingPhone ? (prefs.camEnabled ? phoneStream : null) : cameraStream;
	const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
	useEffect(() => {
		if (cameraVideoRef.current) cameraVideoRef.current.srcObject = previewStream;
	}, [previewStream]);

	// ── capture source (screen/window) ──────────────────────────────
	const [source, setSource] = useState<ProcessedDesktopSource | null>(null);
	useEffect(() => {
		let cancelled = false;
		let receivedNewerSource = false;
		const unsubscribe = window.electronAPI?.onSelectedSourceChanged?.((next) => {
			receivedNewerSource = true;
			if (!cancelled) setSource(next);
		});
		void window.electronAPI
			?.getSelectedSource?.()
			.then((next) => {
				if (!cancelled && !receivedNewerSource) setSource(next ?? null);
			})
			.catch((err) => {
				console.warn("[rec-stage] failed to read the selected source:", err);
			});
		return () => {
			cancelled = true;
			unsubscribe?.();
		};
	}, []);
	const [sourceModalOpen, setSourceModalOpen] = useState(false);
	const [sourceTab, setSourceTab] = useState<"screen" | "window">("screen");
	const [sources, setSources] = useState<ProcessedDesktopSource[]>([]);
	const [loadingSources, setLoadingSources] = useState(false);
	const [systemSourcePicker, setSystemSourcePicker] = useState(false);
	useEffect(() => {
		let active = true;
		void window.electronAPI
			?.usesSystemSourcePicker?.()
			.then((uses) => {
				if (active) {
					setSystemSourcePicker(uses === true);
				}
			})
			.catch(() => undefined);
		return () => {
			active = false;
		};
	}, []);
	const openSourceModal = async () => {
		// With Apple's system picker (macOS 15.2+) the choice is made there, and the pick
		// comes back through `onSelectedSourceChanged` like any other. Listing sources here
		// would go through the Screen Recording grant the picker makes unnecessary.
		if (systemSourcePicker) {
			await window.electronAPI?.openSourceSelector?.();
			return;
		}
		setSourceModalOpen(true);
		setLoadingSources(true);
		try {
			const list = await window.electronAPI?.getSources?.({
				types: ["screen", "window"],
				thumbnailSize: { width: 320, height: 180 },
				fetchWindowIcons: true,
			});
			setSources(list ?? []);
		} finally {
			setLoadingSources(false);
		}
	};
	const chooseSource = async (candidate: ProcessedDesktopSource) => {
		const result = await window.electronAPI?.selectSource?.(candidate);
		setSource(result ?? null);
		setSourceModalOpen(false);
	};
	// ── recordings folder ───────────────────────────────────────────
	// Unknown without a main process to ask (browser mode): the row is then left out.
	const [recordingsDir, setRecordingsDir] = useState<{ path: string; isDefault: boolean } | null>(
		null,
	);
	useEffect(() => {
		let cancelled = false;
		void window.electronAPI
			?.getRecordingsDir?.()
			.then((info) => {
				if (!cancelled && info) setRecordingsDir(info);
			})
			.catch((err) => {
				console.warn("[rec-stage] failed to read the recordings folder:", err);
			});
		return () => {
			cancelled = true;
		};
	}, []);
	const [changingRecordingsDir, setChangingRecordingsDir] = useState(false);
	const changeRecordingsDir = async (
		change: () => Promise<{ success: boolean; canceled?: boolean }>,
	) => {
		setChangingRecordingsDir(true);
		try {
			const result = await change();
			if (result.success) {
				setRecordingsDir(await window.electronAPI.getRecordingsDir());
			} else if (!result.canceled) {
				toast.error(t("rec.recordingsFolderFailed"));
			}
		} catch (err) {
			console.warn("[rec-stage] failed to change the recordings folder:", err);
			toast.error(t("rec.recordingsFolderFailed"));
		} finally {
			setChangingRecordingsDir(false);
		}
	};

	const screenSources = sources.filter((s) => s.id.startsWith("screen:"));
	const windowSources = sources.filter((s) => s.id.startsWith("window:"));
	const visibleSources = sourceTab === "screen" ? screenSources : windowSources;

	const editableCursor = prefs.cursorCaptureMode === "editable-overlay";
	const editableCursorAvailable = useEditableCursorAvailable();
	// Names for the On/Off pills: the row label is the accessible name, and `aria-pressed` says
	// which state it is in. A pill named "On" or "Off" says which control it is nowhere.
	const rowLabels = useId();
	const rowLabelId = (row: string) => `${rowLabels}-${row}`;
	// macOS leaves the icons out of the capture; Windows covers them for the take. Linux
	// records through the portal, which offers neither, so the row would do nothing there.
	const platform = getPlatform();
	const desktopIconsHint =
		platform === "darwin"
			? t("rec.hideDesktopIconsHintMac")
			: platform === "win32"
				? t("rec.hideDesktopIconsHintWindows")
				: null;
	// Same answer as the HUD, from the same place. This stage used to decide for
	// itself and always showed a picker, so the same build hid the choice on the
	// HUD and demanded it here.
	// 分页面板上点了「重录这一页」：录制页最上面一直挂着是第几页，
	// 补录时最容易错的就是页——录完对错了页只能再补一次。
	const [armedRetakePage, setArmedRetakePage] = useState<number | null>(null);
	useEffect(() => {
		let alive = true;
		const probe = () => {
			void window.electronAPI
				?.getPageRetake?.()
				.then((answer) => {
					if (alive)
						setArmedRetakePage(answer?.success && answer.retake ? answer.retake.pageIndex : null);
				})
				.catch(() => undefined);
		};
		probe();
		const poll = setInterval(probe, 2000);
		return () => {
			alive = false;
			clearInterval(poll);
		};
	}, []);

	const portalOwnsSource = usePortalOwnsSource();
	const sourceLabel = portalOwnsSource
		? t("rec.systemPicker")
		: (source?.name ?? t("rec.selectSource"));

	return (
		<div className={styles.recStage}>
			{armedRetakePage ? (
				<div
					data-testid="rec-page-retake-banner"
					style={{
						display: "flex",
						alignItems: "center",
						gap: 8,
						alignSelf: "center",
						margin: "-6px 0 -2px",
						padding: "5px 12px",
						borderRadius: 9999,
						border: "1px solid rgba(245,146,11,.5)",
						background: "rgba(245,146,11,.10)",
						color: "#a85a02",
						font: "600 13px/1.2 var(--font-body)",
					}}
				>
					<span
						aria-hidden
						style={{
							width: 7,
							height: 7,
							borderRadius: "50%",
							background: "#f5920b",
						}}
					/>
					正在补录第 {armedRetakePage} 页 · 录完自动替换原来那一页
				</div>
			) : null}
			<div className={styles.recCols}>
				<div className={styles.recPreviewCol}>
					<div
						className={[
							styles.recPreviewFrame,
							// 手机是竖屏 9:16 的取景，套进 16:9 的框里只会左右裁掉大半张脸；
							// 选了手机就把预览框换成竖的。
							usingPhone ? styles.recPreviewFramePortrait : "",
						]
							.filter(Boolean)
							.join(" ")}
					>
						{prefs.camEnabled ? (
							previewStream ? (
								<video
									ref={cameraVideoRef}
									autoPlay
									muted
									playsInline
									className={[
										styles.recCameraVideo,
										// 电脑摄像头是镜像预览（自己看自己顺眼），手机画面不镜像。
										usingPhone ? styles.recCameraVideoPlain : "",
									]
										.filter(Boolean)
										.join(" ")}
								/>
							) : usingPhone ? (
								<div className={styles.recPreviewPlaceholder}>
									<MonitorSmartphone size={28} />
									<span>手机还没连上，先在「手机当摄像头」面板里连接</span>
								</div>
							) : cameraError ? (
								<div className={styles.recPreviewPlaceholder}>
									<CameraOff size={28} />
									<span>{t("rec.cameraAccessError")}</span>
								</div>
							) : (
								<div className={styles.recPreviewPlaceholder}>
									<Loader2 size={28} className="animate-spin" />
									<span>{t("rec.startingCamera")}</span>
								</div>
							)
						) : (
							<div className={styles.recPreviewPlaceholder}>
								<MonitorSmartphone size={28} />
								<span>{sourceLabel}</span>
								{/* 这一支是「摄像头没开」的预览位；真机上一进来摄像头默认是关的，
								    所以这里要指的是「去选录什么」，写「开启摄像头」会把人引到错的开关上。 */}
								<span className={styles.recPreviewHint}>{t("rec.chooseSourceHint")}</span>
							</div>
						)}
						<div className={styles.recBadge}>
							<span className={styles.recDot} aria-hidden />
							<span>{sourceLabel}</span>
						</div>
						{prefs.micEnabled && (
							<div className={styles.recMicMeter}>
								<MicOn size={13} />
								<AudioLevelMeter level={micLevel} className={styles.recLevelMeter} />
							</div>
						)}
					</div>
				</div>

				<div className={styles.recPanel}>
					<div className={styles.recGroup}>录什么</div>
					{/* No source row on Linux: `SelectSources` has no parameter naming
					    a source, so this picker could not steer the capture — it only
					    raised a second portal dialog, via `desktopCapturer.getSources()`,
					    whose grant was discarded. The compositor's own picker decides,
					    and it appears when recording starts. */}
					{portalOwnsSource ? (
						<div className={styles.recRow}>
							<div className={styles.recRowLabel}>
								<MonitorSmartphone size={15} />
								{t("rec.source")}
							</div>
							{/* Muted TEXT, not a styled-down button. Keeping the button's
							    class on a span left it looking pressable — border, pill,
							    hover state — which promises an interaction that cannot
							    exist here. This row states what will happen; it is not a
							    control. */}
							<span className={styles.recRowMuted}>{sourceLabel}</span>
						</div>
					) : (
						<div className={styles.recRow}>
							<div className={styles.recRowLabel}>
								<MonitorSmartphone size={15} />
								{t("rec.source")}
							</div>
							<button
								type="button"
								className={styles.recRowSourceBtn}
								onClick={() => void openSourceModal()}
							>
								{sourceLabel}
								<ChevronDown size={13} style={{ opacity: 0.6 }} />
							</button>
						</div>
					)}

					<div className={styles.recGroup}>声音</div>
					<div className={styles.recRow}>
						<div id={rowLabelId("systemAudio")} className={styles.recRowLabel}>
							{prefs.systemAudioEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
							{t("rec.systemAudio")}
						</div>
						{/* "System audio" is jargon for what the computer plays: the one row whose label
						    alone does not say what it records. The row tooltips open above their pill: to
						    the left they would sit on the label being read, and below the last row they
						    would cover Start recording. */}
						<Tooltip content={t("rec.systemAudioTip")} side="top">
							<button
								type="button"
								className={`${styles.recToggleBtn}${prefs.systemAudioEnabled ? ` ${styles.on}` : ""}`}
								aria-labelledby={rowLabelId("systemAudio")}
								aria-pressed={prefs.systemAudioEnabled}
								onClick={() => updatePrefs({ systemAudioEnabled: !prefs.systemAudioEnabled })}
							>
								{prefs.systemAudioEnabled ? t("rec.on") : t("rec.off")}
							</button>
						</Tooltip>
					</div>

					{canRecordMicrophone() ? (
						<div className={styles.recRow}>
							<div id={rowLabelId("microphone")} className={styles.recRowLabel}>
								{prefs.micEnabled ? <MicOn size={15} /> : <MicOff size={15} />}
								{t("rec.microphone")}
							</div>
							<div className={styles.recRowControl}>
								{prefs.micEnabled ? (
									micDevices.isLoading || !micDevices.isReady ? (
										<span className={styles.recRowMuted}>
											<Loader2 size={13} className="animate-spin" />
											{t("rec.loading")}
										</span>
									) : micDevices.error ? (
										<span className={styles.recRowMuted} title={micDevices.error}>
											{t("rec.microphoneUnavailable")}
										</span>
									) : micDevices.devices.length === 0 ? (
										<span className={styles.recRowMuted}>{t("rec.noMicrophoneFound")}</span>
									) : (
										<select
											className={styles.recSelect}
											value={micDevices.selectedDeviceId}
											onChange={(e) => {
												const deviceId = e.target.value;
												micDevices.setSelectedDeviceId(deviceId);
												// The label travels with the id: the native Windows
												// helper selects a microphone by NAME, and records the
												// Windows default endpoint when it is missing.
												updatePrefs({
													micDeviceId: deviceId,
													micDeviceName:
														micDevices.devices.find((d) => d.deviceId === deviceId)?.label ?? null,
												});
											}}
										>
											{micDevices.devices.map((d) => (
												<option key={d.deviceId} value={d.deviceId}>
													{d.label}
												</option>
											))}
										</select>
									)
								) : null}
								<button
									type="button"
									className={`${styles.recToggleBtn}${prefs.micEnabled ? ` ${styles.on}` : ""}`}
									aria-labelledby={rowLabelId("microphone")}
									aria-pressed={prefs.micEnabled}
									onClick={toggleMicrophone}
								>
									{prefs.micEnabled ? t("rec.on") : t("rec.off")}
								</button>
							</div>
						</div>
					) : null}

					{canRecordMicrophone() ? (
						<div className={styles.recRow}>
							<div id={rowLabelId("denoise")} className={styles.recRowLabel}>
								<Sparkles size={15} />
								{t("rec.smartDenoise")}
							</div>
							<div className={styles.recRowControl}>
								<span className={styles.recRowMuted}>{t("rec.smartDenoiseShort")}</span>
								<Tooltip content={t("rec.smartDenoiseTip")} side="top">
									<button
										type="button"
										className={`${styles.recToggleBtn}${prefs.micDenoise ? ` ${styles.on}` : ""}`}
										aria-labelledby={rowLabelId("denoise")}
										aria-pressed={prefs.micDenoise}
										onClick={() => {
											const next = !prefs.micDenoise;
											updatePrefs({ micDenoise: next });
											toast.info(next ? t("rec.smartDenoiseOn") : t("rec.smartDenoiseOff"));
										}}
									>
										{prefs.micDenoise ? t("rec.on") : t("rec.off")}
									</button>
								</Tooltip>
							</div>
						</div>
					) : null}

					<div className={styles.recGroup}>画面</div>
					<div className={styles.recRow}>
						<div id={rowLabelId("camera")} className={styles.recRowLabel}>
							{prefs.camEnabled ? <Camera size={15} /> : <CameraOff size={15} />}
							{t("rec.camera")}
						</div>
						<div className={styles.recRowControl}>
							{prefs.camEnabled ? (
								camDevices.isLoading ? (
									<span className={styles.recRowMuted}>
										<Loader2 size={13} className="animate-spin" />
										{t("rec.loading")}
									</span>
								) : cameraOptions.length === 0 ? (
									<span className={styles.recRowMuted}>{t("rec.noCameraFound")}</span>
								) : (
									<select
										className={styles.recSelect}
										value={camDevices.selectedDeviceId}
										onChange={(e) => {
											const deviceId = e.target.value;
											camDevices.setSelectedDeviceId(deviceId);
											updatePrefs({
												camDeviceId: deviceId,
												camDeviceName:
													cameraOptions.find((d) => d.deviceId === deviceId)?.label ?? null,
											});
											// 选了手机但还没连上：给一句去向，而不是让人对着黑框猜。
											if (isPhoneCameraId(deviceId) && !phoneLive) {
												toast.info(
													"手机摄像头还没连上：打开顶栏「手机」面板扫码连接，连上画面会自动出现。",
												);
											}
										}}
									>
										{cameraOptions.map((d) => (
											<option key={d.deviceId} value={d.deviceId}>
												{d.label}
											</option>
										))}
									</select>
								)
							) : null}
							<button
								type="button"
								className={`${styles.recToggleBtn}${prefs.camEnabled ? ` ${styles.on}` : ""}`}
								aria-labelledby={rowLabelId("camera")}
								aria-pressed={prefs.camEnabled}
								onClick={toggleCamera}
							>
								{prefs.camEnabled ? t("rec.on") : t("rec.off")}
							</button>
						</div>
					</div>

					{/* Without its native helper the browser records, and it always draws the system cursor
					    into the video: there is nothing to switch, so neither this row nor Auto-zoom, which
					    reads what the editable cursor records, is shown. Same rule as the HUD's button. */}
					{editableCursorAvailable ? (
						<div className={styles.recRow}>
							<div id={rowLabelId("cursor")} className={styles.recRowLabel}>
								<MousePointer2 size={15} />
								{t("rec.editableCursor")}
							</div>
							<Tooltip content={t("rec.editableCursorTip")} side="top">
								<button
									type="button"
									className={`${styles.recToggleBtn}${editableCursor ? ` ${styles.on}` : ""}`}
									aria-labelledby={rowLabelId("cursor")}
									aria-pressed={editableCursor}
									onClick={() =>
										updatePrefs({
											cursorCaptureMode: editableCursor ? "system" : "editable-overlay",
										})
									}
								>
									{editableCursor ? t("rec.on") : t("rec.off")}
								</button>
							</Tooltip>
						</div>
					) : null}

					{/* Auto-zoom places zooms from the cursor telemetry the editable-overlay mode
					    writes. The system cursor writes none, so the row is not offered there. */}
					{editableCursorAvailable && editableCursor ? (
						<div className={styles.recRow}>
							<div id={rowLabelId("autoZoom")} className={styles.recRowLabel}>
								<ZoomIn size={15} />
								{t("rec.autoZoom")}
							</div>
							<button
								type="button"
								data-testid="rec-auto-zoom-button"
								className={`${styles.recToggleBtn}${prefs.autoZoomEnabled ? ` ${styles.on}` : ""}`}
								aria-labelledby={rowLabelId("autoZoom")}
								aria-pressed={prefs.autoZoomEnabled}
								onClick={() => updatePrefs({ autoZoomEnabled: !prefs.autoZoomEnabled })}
							>
								{prefs.autoZoomEnabled ? t("rec.on") : t("rec.off")}
							</button>
						</div>
					) : null}

					{desktopIconsHint ? (
						<div className={styles.recRow}>
							<div id={rowLabelId("hideDesktopIcons")} className={styles.recRowLabel}>
								<LayoutGrid size={15} />
								{t("rec.hideDesktopIcons")}
							</div>
							<Tooltip content={desktopIconsHint} side="top">
								<button
									type="button"
									className={`${styles.recToggleBtn}${prefs.hideDesktopIcons ? ` ${styles.on}` : ""}`}
									aria-labelledby={rowLabelId("hideDesktopIcons")}
									aria-pressed={prefs.hideDesktopIcons}
									onClick={() => updatePrefs({ hideDesktopIcons: !prefs.hideDesktopIcons })}
								>
									{prefs.hideDesktopIcons ? t("rec.on") : t("rec.off")}
								</button>
							</Tooltip>
						</div>
					) : null}

					<div className={styles.recGroup}>开始与存放</div>
					<div className={styles.recRow}>
						<div className={styles.recRowLabel}>
							<Timer size={15} />
							开录前倒数
						</div>
						<div className={styles.recRowControl} style={{ display: "flex", gap: 6 }}>
							{[0, 3, 5].map((value) => (
								<button
									key={value}
									type="button"
									className={`${styles.recToggleBtn}${
										prefs.countdownSeconds === value ? ` ${styles.on}` : ""
									}`}
									aria-pressed={prefs.countdownSeconds === value}
									title={
										value === 0
											? "点了立刻开始录，没有准备时间"
											: `点完按钮等 ${value} 秒再开始，够切到 PPT`
									}
									onClick={() => updatePrefs({ countdownSeconds: value })}
								>
									{value === 0 ? "不要" : `${value} 秒`}
								</button>
							))}
						</div>
					</div>
					<div className={styles.recRow}>
						<div className={styles.recRowLabel}>
							<Monitor size={15} />
							成片尺寸
						</div>
						<div className={styles.recRowControl} style={{ display: "flex", gap: 6 }}>
							{(["native", "hd"] as const).map((value) => (
								<button
									key={value}
									type="button"
									className={`${styles.recToggleBtn}${
										prefs.videoTarget === value ? ` ${styles.on}` : ""
									}`}
									aria-pressed={prefs.videoTarget === value}
									title={
										value === "hd"
											? "一律出 1920×1080 的 16:9；屏幕是 16:10 就裁掉上下多余的一条，画面不变形"
											: "跟屏幕一样大，屏幕是 16:10 就录成 16:10"
									}
									onClick={() => updatePrefs({ videoTarget: value })}
								>
									{value === "hd" ? "16:9 1080p" : "跟屏幕一致"}
								</button>
							))}
						</div>
					</div>
					{recordingsDir ? (
						<div className={styles.recRow}>
							<div className={styles.recRowLabel}>
								<FolderOpen size={15} />
								{t("rec.recordingsFolder")}
							</div>
							<div className={styles.recRowControl}>
								{/* The folder's own name, which is what tells two folders apart; the
								    full path is one hover away. */}
								<button
									type="button"
									className={styles.recRowSourceBtn}
									title={recordingsDir.path}
									disabled={changingRecordingsDir}
									onClick={() =>
										void changeRecordingsDir(() => window.electronAPI.chooseRecordingsDir())
									}
								>
									<span>{folderName(recordingsDir.path)}</span>
									<ChevronDown size={13} style={{ opacity: 0.6 }} />
								</button>
								{recordingsDir.isDefault ? null : (
									<button
										type="button"
										className={styles.recToggleBtn}
										disabled={changingRecordingsDir}
										onClick={() =>
											void changeRecordingsDir(() => window.electronAPI.resetRecordingsDir())
										}
									>
										{t("rec.resetRecordingsFolder")}
									</button>
								)}
							</div>
						</div>
					) : null}
				</div>
			</div>

			{/* 录前自检：把「录完才发现没声/没摄像头/盘满了」的三个坑摊在按钮上面。
			    只提示、不拦人——想直接录就点，红了也能按。 */}
			{(() => {
				const chips: Array<{ label: string; ok: boolean; hint: string }> = [];
				chips.push({
					label: prefs.micEnabled
						? micLevel > 0.02
							? "麦克风 · 有声音"
							: "麦克风 · 已开待出声"
						: "麦克风 · 未开",
					ok: prefs.micEnabled && micLevel > 0.02,
					hint: prefs.micEnabled
						? "对着麦克风说一句话，这个方块会变成绿色"
						: "没开麦克风，录出来只有画面和系统声音，没有你的讲解",
				});
				chips.push({
					label: prefs.camEnabled
						? camDevices.devices.length > 0
							? "人像 · 就绪"
							: "人像 · 没有设备"
						: "人像 · 未开",
					ok: prefs.camEnabled && camDevices.devices.length > 0,
					hint: prefs.camEnabled
						? "摄像头已经识别到"
						: "只录屏幕，成片里没有人像（可以手机上用手机当摄像头）",
				});
				chips.push({
					label: phoneLive ? "手机 · 已连接" : "手机 · 未连",
					ok: phoneLive,
					hint: phoneLive ? "手机画面已经在电脑这边" : "想用手机当摄像头，在「手机」面板扫码",
				});
				chips.push({
					label: recordingsDir ? "存储 · 目录已设" : "存储 · 未设目录",
					ok: !!recordingsDir,
					hint: recordingsDir ? recordingsDir.path : "还没指定录音存放目录",
				});
				return (
					<div
						style={{
							display: "flex",
							flexWrap: "wrap",
							justifyContent: "center",
							gap: 6,
							margin: "0 0 10px",
						}}
					>
						{chips.map((chip) => (
							<span
								key={chip.label}
								title={chip.hint}
								style={{
									display: "inline-flex",
									alignItems: "center",
									gap: 6,
									padding: "4px 9px",
									borderRadius: 8,
									font: "500 12px/1.2 var(--font-body)",
									border: `1px solid ${chip.ok ? "var(--accent-border)" : "var(--border)"}`,
									background: chip.ok ? "var(--accent-soft)" : "var(--surface-2)",
									color: chip.ok ? "var(--accent)" : "var(--muted)",
								}}
							>
								<span
									aria-hidden
									style={{
										width: 7,
										height: 7,
										borderRadius: "50%",
										background: chip.ok ? "var(--accent)" : "var(--border-strong, #c9d2e0)",
									}}
								/>
								{chip.label}
							</span>
						))}
					</div>
				);
			})()}

			<div className={styles.recActions}>
				{onClose ? (
					<button type="button" className={styles.recCancelBtn} onClick={onClose}>
						{t("rec.cancel")}
					</button>
				) : null}
				<button
					type="button"
					className={styles.bigRecBtn}
					onClick={() => {
						// The take is decided now: a microphone check still running must not turn it on.
						micTurningOn.current = false;
						// 手机在回传、人像开关却是关的：这一条只有屏幕。先开、开不了就明说，
						// 别让用户录完半小时才发现主界面没有人像。
						if (!prefs.camEnabled) {
							if (phoneLive && camDevices.devices.length === 0) {
								updatePrefs({ camEnabled: true });
								toast.info("手机已连接，已自动打开人像");
							} else {
								toast.warning("人像开关是关的，这条只会录到屏幕，录完不会有人像。");
							}
						}
						onStartRecording();
					}}
				>
					<span className={styles.bigRecDot} aria-hidden />
					{t("rec.startRecording")}
				</button>
			</div>
			<p className={styles.recActionsHint}>{t("rec.startRecordingHint")}</p>
			{(() => {
				// 屏幕不是 16:9（常见 16:10 的轻薄本、超宽屏）时，录下来也是那个比例：
				// 成片统一按 16:9 出，所以这里先把「会裁掉多少」说到前面，别等录完才
				// 发现两边被切。超宽屏同理，只是裁的是上下。
				const sw = typeof window === "undefined" ? 0 : (window.screen?.width ?? 0);
				const sh = typeof window === "undefined" ? 0 : (window.screen?.height ?? 0);
				if (!sw || !sh) return null;
				const ratio = sw / sh;
				const target = 16 / 9;
				if (Math.abs(ratio - target) < 0.01) return null;
				const keep = ratio > target ? target / ratio : ratio / target;
				const cut = Math.round((1 - keep) * 100);
				const edge = ratio > target ? "左右" : "上下";
				return (
					<p
						className={styles.recActionsHint}
						style={{
							color: "var(--warn)",
							margin: "2px auto 0",
							maxWidth: 620,
							padding: "6px 12px",
							borderRadius: 9,
							background: "color-mix(in oklab, var(--warn) 9%, transparent)",
							lineHeight: 1.55,
						}}
					>
						这块屏幕是 {sw}×{sh}，成片按 16:9 · 1080p 出：录完用「画面合成 → 填满画面」裁掉{edge}{" "}
						{cut}%（鼠标通常就停在中间的板书上，不会切到字）。
					</p>
				);
			})()}

			{sourceModalOpen ? (
				<SourceModal
					loading={loadingSources}
					tab={sourceTab}
					onTabChange={setSourceTab}
					screenCount={screenSources.length}
					windowCount={windowSources.length}
					sources={visibleSources}
					selectedId={source?.id ?? null}
					onSelect={(s) => void chooseSource(s)}
					onClose={() => setSourceModalOpen(false)}
				/>
			) : null}
		</div>
	);
}

function SourceModal({
	loading,
	tab,
	onTabChange,
	screenCount,
	windowCount,
	sources,
	selectedId,
	onSelect,
	onClose,
}: {
	loading: boolean;
	tab: "screen" | "window";
	onTabChange: (tab: "screen" | "window") => void;
	screenCount: number;
	windowCount: number;
	sources: ProcessedDesktopSource[];
	selectedId: string | null;
	onSelect: (source: ProcessedDesktopSource) => void;
	onClose: () => void;
}) {
	const t = useScopedT("editor");
	return (
		<div className={styles.sourceModalOverlay} onClick={onClose}>
			<div className={styles.sourceModalCard} onClick={(e) => e.stopPropagation()}>
				<div className={styles.sourceModalTabs}>
					<button
						type="button"
						className={`${styles.sourceModalTab}${tab === "screen" ? ` ${styles.active}` : ""}`}
						onClick={() => onTabChange("screen")}
					>
						{t("rec.sourceModal.screens", { count: screenCount })}
					</button>
					<button
						type="button"
						className={`${styles.sourceModalTab}${tab === "window" ? ` ${styles.active}` : ""}`}
						onClick={() => onTabChange("window")}
					>
						{t("rec.sourceModal.windows", { count: windowCount })}
					</button>
				</div>
				<div className={styles.sourceGrid}>
					{loading ? (
						<div className={styles.sourceModalEmpty}>
							<Loader2 size={20} className="animate-spin" />
							{t("rec.sourceModal.loadingSources")}
						</div>
					) : sources.length === 0 ? (
						<div className={styles.sourceModalEmpty}>
							{tab === "screen"
								? t("rec.sourceModal.noScreensFound")
								: t("rec.sourceModal.noWindowsFound")}
						</div>
					) : (
						sources.map((s) => (
							<button
								key={s.id}
								type="button"
								className={`${styles.sourceCard}${s.id === selectedId ? ` ${styles.active}` : ""}`}
								onClick={() => onSelect(s)}
							>
								<div className={styles.sourceCardThumb}>
									{s.thumbnail ? <img src={s.thumbnail} alt="" /> : <MonitorSmartphone size={22} />}
								</div>
								<span className={styles.sourceCardName}>{s.name}</span>
							</button>
						))
					)}
				</div>
				<div className={styles.sourceModalFooter}>
					<button type="button" className={styles.sourceModalCancelBtn} onClick={onClose}>
						{t("rec.sourceModal.cancel")}
					</button>
				</div>
			</div>
		</div>
	);
}
