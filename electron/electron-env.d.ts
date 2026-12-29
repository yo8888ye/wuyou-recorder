/// <reference types="vite-plugin-electron/electron-env" />

declare namespace NodeJS {
	interface ProcessEnv {
		/**
		 * The built directory structure
		 *
		 * ```tree
		 * ├─┬─┬ dist
		 * │ │ └── index.html
		 * │ │
		 * │ ├─┬ dist-electron
		 * │ │ ├── main.js
		 * │ │ └── preload.js
		 * │
		 * ```
		 */
		APP_ROOT: string;
		/** /dist/ or /public/ */
		VITE_PUBLIC: string;
	}
}

// Used in Renderer process, expose in `preload.ts`
interface Window {
	electronAPI: {
		invokeNativeBridge: <TData = unknown>(
			request: import("../src/native/contracts").NativeBridgeRequest,
		) => Promise<import("../src/native/contracts").NativeBridgeResponse<TData>>;
		/** Export bench only (--bench=): tells main the run is over so it can quit. */
		benchFinished?: () => Promise<void>;
		/** Clipboard write via main (issue #738): Electron denies the renderer's
		 *  navigator.clipboard.writeText, so Copy message crosses to main's
		 *  clipboard module. Optional: shim/web contexts have no bridge. */
		copyToClipboard?: (text: string) => Promise<void>;
		/** Frozen frame of a window region (DIP/CSS px rect) as a PNG data URL. Backs the
		 *  dialog "turn to dust" transition; returns "" when it can't capture. */
		captureRect?: (rect: {
			x: number;
			y: number;
			width: number;
			height: number;
		}) => Promise<string>;
		/** Native (D3D) export progress — frames encoded so far, pushed at ~10 Hz max while
		 *  `compositor.export`/`compositor.exportMulti` runs. Distinct from `exportOnFrameAck`,
		 *  the OLD web/CPU pipeline's per-frame ack, not a progress signal. */
		onNativeExportProgress?: (callback: (frames: number, exportId?: string) => void) => () => void;
		/** Preview frames the main process hands over as shared GPU textures (Windows). The
		 *  listener draws `frame` and closes it; one listener at a time. Returns the
		 *  unsubscribe. Optional: shim/web contexts have no bridge. */
		onCompositorFrame?: (
			listener: (
				frame: VideoFrame,
				meta: import("../src/native/contracts").CompositorSharedFrameMeta,
			) => void,
		) => () => void;
		reportRecordingOutcome?: (
			outcome: import("../src/lib/recordingSession").RecordingOutcome,
		) => Promise<{ success: boolean }>;

		getSources: (opts: Electron.SourcesOptions) => Promise<ProcessedDesktopSource[]>;
		switchToEditor: () => Promise<void>;
		switchToHud: () => Promise<void>;
		startNewRecording: () => Promise<{ success: boolean; error?: string }>;
		openSourceSelector: () => Promise<{
			opened: boolean;
			reason?: string;
		}>;
		/** Sources are picked in Apple's system picker (macOS 15.2+), not in an app list. */
		usesSystemSourcePicker?: () => Promise<boolean>;
		/** Name of the last source picked in Apple's picker, for display only: it is not selected. */
		getLastPickedSource?: () => Promise<string | null>;
		/** 录制中画笔：笔/橡皮/关、样式，以及撤销和清空。 */
		setInkMode?: (payload: {
			mode?: import("./ink/state").InkMode;
			style?: Partial<import("./ink/state").InkStyle>;
		}) => Promise<{
			success: boolean;
			mode: import("./ink/state").InkMode;
			style: import("./ink/state").InkStyle;
		}>;
		inkCommand?: (command: "undo" | "clear") => Promise<{ success: boolean }>;
		inkGetState?: () => Promise<{
			success: boolean;
			mode: import("./ink/state").InkMode;
			style: import("./ink/state").InkStyle;
		}>;
		onInkState?: (
			callback: (state: {
				mode: import("./ink/state").InkMode;
				style: import("./ink/state").InkStyle;
			}) => void,
		) => () => void;
		onInkCommand?: (callback: (command: "undo" | "clear") => void) => () => void;
		prepareCameraPreviewCapture?: () => Promise<number | undefined>;
		restoreCameraPreviewCapture?: (token: number) => Promise<void>;
		onCameraPreviewAvailability?: (callback: (available: boolean) => void) => () => void;
		/** 手机当摄像头：开/关局域网配对服务，返回手机要打开的地址与 4 位配对码。 */
		phoneLinkStart?: () => Promise<import("../src/lib/phoneLink").PhoneLinkInfo | null>;
		phoneLinkStop?: () => Promise<boolean>;
		phoneLinkInfo?: () => Promise<import("../src/lib/phoneLink").PhoneLinkInfo | null>;
		phoneLinkNewCode?: () => Promise<string | null>;
		/** 信令（offer/answer/ice…）交给主进程转发给手机，渲染端不再自己开 WebSocket。 */
		phoneLinkSignal?: (message: unknown) => void;
		onPhoneLinkEvent?: (
			callback: (event: import("../src/lib/phoneLink").PhoneLinkEvent) => void,
		) => () => void;
		/** 正在放映的 PPT/WPS：页码、总页数、备注。见 electron/slides。 */
		slidesProbe?: () => Promise<import("../src/lib/slides/slideShow").SlideShowState>;
		slidesStart?: (payload?: { recordingId?: number }) => Promise<{ watching: boolean }>;
		slidesStop?: () => Promise<{
			marks: import("../src/lib/slides/slideShow").SlideMark[];
			path: string | null;
		}>;
		slidesMark?: (payload?: {
			index?: number;
			total?: number;
		}) => Promise<{ marks: import("../src/lib/slides/slideShow").SlideMark[] }>;
		/** 「重来这一页」：从当前页开头到此刻记成作废段（录制中不可回退，只记时间）。 */
		exportProjectPackage?: (payload?: { document?: unknown; suggestedName?: string }) => Promise<{
			success: boolean;
			path?: string;
			bytes?: number;
			files?: number;
			missing?: string[];
			missingCount?: number;
			canceled?: boolean;
			error?: string;
		}>;
		exportTextFile?: (payload?: {
			content?: string;
			defaultName?: string;
			extension?: string;
			filterName?: string;
		}) => Promise<{ success: boolean; path?: string; canceled?: boolean; error?: string }>;
		slidesRetake?: () => Promise<{
			ok: boolean;
			retakes: import("../src/lib/slides/slideShow").RetakeMark[];
			count?: number;
		}>;
		/** 刚结束的一段暂停有多长：后期按它收紧停顿。 */
		slidesPause?: (payload?: { durationMs?: number }) => Promise<{
			ok: boolean;
			pauses: import("../src/lib/slides/slideShow").PauseSpan[];
		}>;
		onSlidesEvent?: (
			callback: (event: import("../src/lib/slides/slideShow").SlideShowEvent) => void,
		) => () => void;
		configureCameraPreview?: (enabled: boolean, visible: boolean) => Promise<void>;
		sendCameraPreviewFrame?: (jpeg: string, aspectRatio: number) => Promise<void>;
		resizeCameraPreview?: (width: number) => Promise<void>;
		hideCameraPreview?: () => Promise<void>;
		onCameraPreviewFrame?: (callback: (jpeg: string) => void) => () => void;
		onCameraPreviewHidden?: (callback: () => void) => () => void;
		openNotes: () => Promise<{
			opened: boolean;
			reason?: string;
		}>;
		selectSource: (
			source: ProcessedDesktopSource,
			options?: { persist?: boolean },
		) => Promise<ProcessedDesktopSource | null>;
		getSelectedSource: () => Promise<ProcessedDesktopSource | null>;
		onSelectedSourceChanged: (
			callback: (source: ProcessedDesktopSource | null) => void,
		) => () => void;
		getRecordingPrefs: () => Promise<import("./ipc/handlers").RecordingPrefs>;
		setRecordingPrefs: (
			prefs: Partial<import("./ipc/handlers").RecordingPrefs>,
		) => Promise<import("./ipc/handlers").RecordingPrefs>;
		onRecordingPrefsChanged: (
			callback: (prefs: import("./ipc/handlers").RecordingPrefs) => void,
		) => () => void;
		onSourceSelectorClosed: (callback: () => void) => () => void;
		onAutoStartRecording: (callback: () => void) => () => void;
		onAppRecordingState: (callback: (recording: boolean) => void) => () => void;
		onAiEditionChatEvent: (
			callback: (event: import("../src/native/contracts").AiEditionChatEvent) => void,
		) => () => void;
		/** Optional: absent in the browser shim and in tests that stub electronAPI. */
		onAiEditionMcpRequest?: (
			callback: (
				request: import("../src/native/contracts").AiEditionMcpHostRequest,
			) => Promise<import("../src/native/contracts").AiEditionMcpHostResponse["result"]>,
		) => () => void;
		/** Optional for the same reason. */
		setAiEditionOpenProject?: (projectId: string | null) => void;
		requestCameraAccess: () => Promise<{
			success: boolean;
			granted: boolean;
			status: string;
			error?: string;
		}>;
		/** macOS privacy permissions; see electron/permissions/macPermissions.ts. */
		permissions: {
			get: () => Promise<import("./permissions/macPermissions").PermissionsSnapshot>;
			request: (kind: import("./permissions/macPermissions").PermissionKind) => Promise<void>;
			openSettings: (kind: import("./permissions/macPermissions").PermissionKind) => Promise<void>;
			relaunch: () => Promise<void>;
			close: () => Promise<void>;
		};
		requestNativeMacCursorAccess: () => Promise<{
			success: boolean;
			granted: boolean;
			// "not-determined" is the only genuine denial; the rest mean the helper
			// never got to ask. See macNativeCursorRecordingSession.ts.
			status: "granted" | "not-determined" | "missing-helper" | "error" | "exited" | "timeout";
			accessibilityTrusted: boolean;
			error?: string;
		}>;
		assetBaseUrl: string;
		storeRecordedVideo: (
			videoData: ArrayBuffer,
			fileName: string,
		) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			error?: string;
		}>;
		storeRecordedSession: (
			payload: import("../src/lib/recordingSession").StoreRecordedSessionInput,
		) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			error?: string;
		}>;
		openRecordingStream: (fileName: string) => Promise<{ success: boolean; error?: string }>;
		appendRecordingChunk: (
			fileName: string,
			chunk: ArrayBuffer,
		) => Promise<{ success: boolean; error?: string }>;
		closeRecordingStream: (fileName: string) => Promise<{ success: boolean; error?: string }>;
		getRecordedVideoPath: () => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		setRecordingState: (
			recording: boolean,
			recordingId?: number,
			cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode,
			reserveOnly?: boolean,
		) => Promise<{ success: boolean; error?: string }>;
		isNativeWindowsCaptureAvailable: () => Promise<{
			success: boolean;
			available: boolean;
			helperPath?: string;
			reason?: string;
			error?: string;
		}>;
		isNativeMacCaptureAvailable: () => Promise<{
			success: boolean;
			available: boolean;
			helperPath?: string;
			reason?: "unsupported-platform" | "missing-helper" | string;
			error?: string;
		}>;
		startNativeWindowsRecording: (
			request: import("../src/lib/nativeWindowsRecording").NativeWindowsRecordingRequest,
		) => Promise<import("../src/lib/nativeWindowsRecording").NativeWindowsRecordingStartResult>;
		stopNativeWindowsRecording: (discard?: boolean) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			discarded?: boolean;
			error?: string;
			/**
			 * A camera was recorded but produced nothing usable, so the session was
			 * saved without it. Still a success — the screen video is intact.
			 */
			webcamDropped?: boolean;
		}>;
		pauseNativeWindowsRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		resumeNativeWindowsRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		startNativeMacRecording: (
			request: import("../src/lib/nativeMacRecording").NativeMacRecordingRequest,
		) => Promise<import("../src/lib/nativeMacRecording").NativeMacRecordingStartResult>;
		onNativeMacPresenterOverlayChanged: (
			callback: (
				event: import("../src/lib/nativeMacRecording").NativeMacPresenterOverlayEvent,
			) => void,
		) => () => void;
		onNativeMacSystemAudioUnavailable: (callback: () => void) => () => void;
		pauseNativeMacRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		resumeNativeMacRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		stopNativeMacRecording: (discard?: boolean) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			discarded?: boolean;
			/** The take ended before it was stopped, but its recording was kept. */
			warning?: string;
			/** The stop failed and the recording was recovered from what was on disk. */
			recovered?: boolean;
			error?: string;
		}>;
		attachNativeMacWebcamRecording: (payload: {
			screenVideoPath: string;
			recordingId: number;
			webcam: import("../src/lib/recordingSession").RecordedVideoAssetInput;
			cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode;
			durationMs?: number;
			webcamOffsetMs?: number;
		}) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			error?: string;
		}>;
		isNativeLinuxCaptureAvailable: () => Promise<{
			success: boolean;
			available: boolean;
			backend?: "x11" | "pipewire";
			helperPath?: string;
			reason?: "unsupported-platform" | "missing-helper" | string;
			error?: string;
		}>;
		/**
		 * Raises the compositor's picker and holds the grant until the recording
		 * actually starts, so a countdown can run AFTER the user has chosen.
		 *
		 * Best-effort: a `success: false` means "start normally", never "fail".
		 */
		prepareNativeLinuxRecording: (
			request: import("../src/lib/nativeLinuxRecording").NativeLinuxRecordingRequest,
		) => Promise<{
			success: boolean;
			recordingId?: number;
			sourceKind?: "monitor" | "window" | "virtual" | null;
			reason?: string;
			error?: string;
		}>;
		/** Drops a prepared session when the countdown was abandoned. */
		cancelNativeLinuxPrepare: () => Promise<{ success: boolean }>;
		startNativeLinuxRecording: (
			request: import("../src/lib/nativeLinuxRecording").NativeLinuxRecordingRequest,
		) => Promise<import("../src/lib/nativeLinuxRecording").NativeLinuxRecordingStartResult>;
		pauseNativeLinuxRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		resumeNativeLinuxRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		stopNativeLinuxRecording: (discard?: boolean) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			discarded?: boolean;
			error?: string;
		}>;
		attachNativeWinWebcamRecording: (payload: {
			screenVideoPath: string;
			recordingId: number;
			webcam: import("../src/lib/recordingSession").RecordedVideoAssetInput;
			cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode;
			durationMs?: number;
			webcamOffsetMs?: number;
		}) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			error?: string;
		}>;
		attachNativeLinuxWebcamRecording: (payload: {
			screenVideoPath: string;
			recordingId: number;
			webcam: import("../src/lib/recordingSession").RecordedVideoAssetInput;
			cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode;
			durationMs?: number;
			webcamOffsetMs?: number;
		}) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			error?: string;
		}>;
		discardCursorTelemetry: (recordingId: number) => Promise<void>;
		getCursorTelemetry: (videoPath?: string) => Promise<{
			success: boolean;
			samples: CursorTelemetryPoint[];
			clicks: number[];
			message?: string;
			error?: string;
		}>;
		onStopRecordingFromTray: (callback: () => void) => () => void;
		openExternalUrl: (url: string) => Promise<{ success: boolean; error?: string }>;
		wuyouFeedback: {
			collectLogs: () => Promise<{ name: string; size: number; path: string }>;
			submit: (payload: {
				content: string;
				category?: string;
				contact?: string;
				email?: string;
				title?: string;
				includeLog?: boolean;
				images?: { name?: string; mime?: string; base64: string }[];
			}) => Promise<{ ok: boolean; status?: number; id?: number; error?: string }>;
		};
		wuyouAccount: () => Promise<{
			ok: boolean;
			loggedIn?: boolean;
			email?: string;
			nickname?: string;
			level?: string;
			daysLeft?: number | null;
			expiresAt?: string;
		}>;
		wuyouLogin: (payload: { email: string; password: string }) => Promise<{
			ok: boolean;
			email?: string;
			nickname?: string;
			error?: string;
		}>;
		wuyouLogout: () => Promise<{ ok: boolean }>;
		wuyouShowLogin: () => Promise<{ ok: boolean }>;
		wuyouOpenMember: () => Promise<{ ok: boolean }>;
		wuyouAiConfig: () => Promise<{ ok: boolean; data?: unknown; error?: string }>;
		openRepoPage: () => Promise<void>;
		starPromptExportFinished: () => Promise<{ offer: boolean; store: boolean }>;
		dismissStarPrompt: () => Promise<void>;
		openStoreReview: () => Promise<{ success: boolean }>;
		pickExportSavePath: (
			fileName: string,
			exportFolder?: string,
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		writeExportToPath: (
			videoData: ArrayBuffer,
			filePath: string,
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		openVideoFilePicker: () => Promise<{
			success: boolean;
			path?: string;
			// Browser-mode shim only: a blob: URL has no meaningful basename, so
			// the shim carries the picked File's real name here for the label. A
			// picked image carries its own name too: `path` is the still made from it.
			name?: string;
			canceled?: boolean;
			message?: string;
		}>;
		// Import an external audio file from the timeline toolbar (issue #350).
		openAudioFilePicker: () => Promise<{
			success: boolean;
			path?: string;
			name?: string;
			canceled?: boolean;
			message?: string;
		}>;
		// Persist an in-editor voiceover take (raw MediaRecorder bytes) under the
		// recordings dir, so it outlives the session like every other asset.
		saveRecordedVoiceover: (data: ArrayBuffer) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		// 后期降噪：把渲染进程处理好的 WAV 合回录像，产物在旁边的 `.post` 文件里。
		muxPostAudio: (
			recordingPath: string,
			data: ArrayBuffer,
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
		}>;
		// Stage one of the two bundled click-sound samples where the compositor can read it
		// by path. Only the two names the app ships are accepted, so nothing is sanitised here.
		stageClickSoundHit: (
			name: string,
			data: ArrayBuffer,
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		setCurrentVideoPath: (path: string) => Promise<{ success: boolean }>;
		setCurrentRecordingSession: (
			session: import("../src/lib/recordingSession").RecordingSession | null,
		) => Promise<{
			success: boolean;
			session?: import("../src/lib/recordingSession").RecordingSession;
		}>;
		getCurrentVideoPath: () => Promise<{ success: boolean; path?: string }>;
		getCurrentRecordingSession: () => Promise<{
			success: boolean;
			session?: RecordingSession | null;
			canceled?: boolean;
			/** Why this recording ended before it was stopped, when it did. */
			warning?: string;
		}>;
		armPageRetake: (input: {
			projectId: string;
			pageIndex: number;
			startSec: number;
			endSec: number;
			kind?: "page" | "sentence";
			label?: string;
		}) => Promise<{ success: boolean; error?: string }>;
		getPageRetake: () => Promise<{
			success: boolean;
			retake?: {
				projectId: string;
				pageIndex: number;
				startSec: number;
				endSec: number;
				kind?: "page" | "sentence";
				label?: string;
			};
		}>;
		clearPageRetake: () => Promise<{ success: boolean }>;
		/** 断电/崩溃后还没进工程的录像（原生录制路径留下的碎片化 MP4）。 */
		listPendingRecordings: () => Promise<{
			success: boolean;
			takes?: (import("./recording/pendingTakes").PendingTake & { sizeBytes: number })[];
			error?: string;
		}>;
		recoverPendingRecording: (recordingId: number) => Promise<{
			success: boolean;
			take?: import("./recording/pendingTakes").PendingTake;
			error?: string;
		}>;
		discardPendingRecording: (recordingId: number) => Promise<{ success: boolean }>;
		readRecordingSlideMarks: (videoPath: string) => Promise<{
			success: boolean;
			file?: import("../src/lib/slides/slideShow").SlideMarksFile | null;
			error?: string;
		}>;
		addRecordingSlideMark: (
			videoPath: string,
			input: { atMs: number; index?: number; total?: number },
		) => Promise<{
			success: boolean;
			file?: import("../src/lib/slides/slideShow").SlideMarksFile;
			error?: string;
		}>;
		removeRecordingSlideMark: (
			videoPath: string,
			input: { atMs: number },
		) => Promise<{
			success: boolean;
			file?: import("../src/lib/slides/slideShow").SlideMarksFile | null;
			error?: string;
		}>;
		findRecordingCamera: (videoPath: string) => Promise<{
			success: boolean;
			webcamVideoPath?: string;
			offsetMs?: number;
			error?: string;
		}>;
		readBinaryFile: (filePath: string) => Promise<{
			success: boolean;
			data?: ArrayBuffer;
			path?: string;
			message?: string;
			error?: string;
		}>;
		getReadableFileInfo: (filePath: string) => Promise<{
			success: boolean;
			size?: number;
			mtimeMs?: number;
			path?: string;
			message?: string;
			error?: string;
		}>;
		getAudioPeaks: (
			filePath: string,
			durationSec: number,
		) => Promise<import("./media/audioPeaks").AudioPeaksResult>;
		readFileChunk: (
			filePath: string,
			offset: number,
			length: number,
		) => Promise<{
			success: boolean;
			data?: ArrayBuffer;
			bytesRead?: number;
			message?: string;
			error?: string;
		}>;
		preparePreviewAudioTrack: (filePath: string) => Promise<{
			success: boolean;
			path?: string | null;
			message?: string;
			error?: string;
		}>;
		getLoudnessGain: (filePath: string) => Promise<{
			success: boolean;
			gainDb: number;
			message?: string;
		}>;
		clearCurrentVideoPath: () => Promise<{ success: boolean }>;
		onOpenProjectPath: (callback: (filePath: string) => void) => () => void;
		takeExternalProjectPath: () => Promise<string | null>;
		saveCoursewarePackage: (
			document: unknown,
			suggestedName?: string,
		) => Promise<{
			success: boolean;
			path?: string;
			sidecars?: number;
			canceled?: boolean;
			error?: string;
		}>;
		saveProjectFile: (
			projectData: unknown,
			suggestedName?: string,
			existingProjectPath?: string,
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		loadProjectFile: (projectFolder?: string) => Promise<{
			success: boolean;
			path?: string;
			project?: unknown;
			storedProjectId?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		loadCurrentProjectFile: () => Promise<{
			success: boolean;
			path?: string;
			project?: unknown;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		getPathForFile: (file: File) => string;
		loadProjectFileFromPath: (filePath: string) => Promise<{
			success: boolean;
			path?: string;
			project?: unknown;
			storedProjectId?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		onMenuNewProject: (callback: () => void) => () => void;
		onMenuImportVideo: (callback: () => void) => () => void;
		onMenuLoadProject: (callback: () => void) => () => void;
		onMenuSaveProject: (callback: () => void) => () => void;
		onMenuSaveProjectAs: (callback: () => void) => () => void;
		/** Edit > Undo / Redo. On macOS the menu is the only route Cmd+Z has to the
		 *  renderer at all — see `electron/edit-menu.ts`. */
		onMenuUndo: (callback: () => void) => () => void;
		onMenuRedo: (callback: () => void) => () => void;
		quitApp: () => void;
		setTitleBarOverlay: (color: string, symbolColor: string) => void;
		getPlatform: () => string;
		getSystemVersion: () => string;
		getAppInfo: () => Promise<{ version: string; canCheckForUpdates: boolean }>;
		checkForUpdates: () => Promise<void>;
		showAbout: () => Promise<void>;
		saveDiagnostics: () => Promise<void>;
		canCheckForUpdatesNow: () => Promise<boolean>;
		getUpdateBadge: () => Promise<import("./background-update").UpdateBadge | null>;
		onUpdateBadgeChanged: (
			callback: (badge: import("./background-update").UpdateBadge | null) => void,
		) => () => void;
		applyUpdate: () => Promise<void>;
		revealInFolder: (
			filePath: string,
		) => Promise<{ success: boolean; error?: string; message?: string }>;
		/** Whether a take can start: refused, with the message to show, when the recordings folder
		 *  cannot be reached or its disk is nearly full. */
		checkRecordingStorage: () => Promise<{ success: true } | { success: false; error: string }>;
		getRecordingsDir: () => Promise<{ path: string; isDefault: boolean }>;
		/** Opens the native folder picker; the main process never takes a path from the renderer. */
		chooseRecordingsDir: () => Promise<
			{ success: true; path: string } | { success: false; canceled?: boolean; message?: string }
		>;
		resetRecordingsDir: () => Promise<
			{ success: true; path: string } | { success: false; message?: string }
		>;
		getShortcuts: () => Promise<Record<string, unknown> | null>;
		saveShortcuts: (shortcuts: unknown) => Promise<{ success: boolean; error?: string }>;
		updateGlobalShortcut: (binding: {
			key: string;
			ctrl?: boolean;
			shift?: boolean;
			alt?: boolean;
		}) => Promise<{ success: boolean }>;
		/** False where the session grants no global shortcut (GNOME Wayland). */
		isGlobalShortcutAvailable: () => Promise<boolean>;
		hudOverlayHide: () => void;
		hudOverlayClose: () => void;
		setHudOverlayIgnoreMouseEvents: (ignore: boolean) => void;
		/** Window-relative cursor position, pushed while the HUD is click-through and
		 *  therefore receiving no pointer events of its own. Returns an unsubscribe. */
		onHudOverlayCursor: (callback: (x: number, y: number) => void) => () => void;
		/** Pins the overlay's current position as the origin for `dragHudOverlayTo`. */
		beginHudOverlayDrag: () => void;
		/** Total pointer travel since `beginHudOverlayDrag`, not a per-frame delta. */
		dragHudOverlayTo: (deltaX: number, deltaY: number) => void;
		endHudOverlayDrag: () => void;
		setHudNotificationHeight?: (height: number) => void;
		onHudNotificationsClosed?: (callback: () => void) => () => void;
		showHudLanguageMenu?: (activeLocale: string, x: number, y: number) => Promise<string | null>;
		/** Resizes the overlay and reports the visible stack's window-relative rect. */
		setHudOverlaySize: (
			width: number,
			height: number,
			content: { x: number; y: number; width: number; height: number },
		) => void;
		/** The visible stack's rect changed without a resize (a popover opened, the bar
		 *  grew into its reserve); the overlay is re-clamped by it. */
		setHudOverlayContent: (content: {
			x: number;
			y: number;
			width: number;
			height: number;
		}) => void;
		showCountdownOverlay: (value: number, runId: number) => Promise<void>;
		setCountdownOverlayValue: (value: number, runId: number) => Promise<void>;
		hideCountdownOverlay: (runId: number) => Promise<void>;
		onCountdownOverlayValue: (
			callback: (value: number | null, runId: number) => void,
		) => () => void;
		/** The overlay painted a frame without the digit; a Linux hide waits for this. */
		notifyCountdownOverlayCleared: (runId: number) => void;
		setMicrophoneExpanded: (expanded: boolean) => void;
		setHasUnsavedChanges: (hasChanges: boolean) => void;
		onRequestSaveBeforeClose: (callback: () => Promise<boolean> | boolean) => () => void;
		onRequestCloseConfirm: (callback: () => void) => () => void;
		sendCloseConfirmResponse: (choice: "save" | "discard" | "cancel") => void;
		stt: {
			transcribe: (
				request: import("./stt/transcriptionContract").SttTranscribeRequest,
			) => Promise<import("./stt/transcriptionContract").SttTranscribeResponse>;
			cancel: () => Promise<void>;
			onStatus: (
				callback: (event: import("./stt/transcriptionContract").SttStatusEvent) => void,
			) => () => void;
		};
		// CLI mode (hidden runner windows; see electron/cli/)
		cliGetRequest: () => Promise<import("../src/lib/cliContracts").CliRequest>;
		cliProgress: (progress: import("../src/lib/cliContracts").CliProgressEvent) => void;
		cliLog: (level: "info" | "error", message: string) => void;
		cliDone: (result: import("../src/lib/cliContracts").CliDoneResult) => Promise<void>;
		cliExportFileSize: (file: import("../src/lib/cliContracts").CliExportFile) => Promise<number>;
		/** At most 64 MiB a call; shorter than asked at the end of the file. */
		cliExportFileRead: (
			file: import("../src/lib/cliContracts").CliExportFile,
			offset: number,
			length: number,
		) => Promise<ArrayBuffer>;
		/** Writes into the export's output, which only exists once committed. */
		cliExportFileWrite: (data: Uint8Array, position: number) => Promise<void>;
		cliExportFileCommit: () => Promise<void>;
		onCliStopRecording: (callback: () => void) => () => void;
		setLocale: (locale: string) => Promise<void>;
		saveDiagnostic: (payload: {
			error: string;
			stack?: string;
			projectState: unknown;
			logs: string[];
		}) => Promise<{ success: boolean; path?: string; canceled?: boolean; error?: string }>;
	};
}

interface ProcessedDesktopSource {
	id: string;
	name: string;
	display_id: string;
	thumbnail: string | null;
	appIcon: string | null;
}

interface CursorTelemetryPoint {
	timeMs: number;
	cx: number;
	cy: number;
}
