import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	app,
	BrowserWindow,
	clipboard,
	ipcMain,
	Menu,
	nativeImage,
	session,
	shell,
	Tray,
} from "electron";
import { ShortcutBinding } from "../src/lib/shortcuts";
import {
	type AboutFacts,
	COPYRIGHT,
	formatAboutDetail,
	PRODUCT_NAME,
	usesNativeAboutPanel,
} from "./about";
import { flushChatPersistence } from "./ai-edition/chat-service";
import { ensureToolErrorLog } from "./ai-edition/tool-error-log";
import { AppSettingsStore } from "./app-settings";
import {
	blockedFromInstalling,
	checkForSelfUpdate,
	downloadSelfUpdate,
	installSelfUpdate,
	type UpdateOutcome,
	watchDownloadProgress,
} from "./auto-updater";
import {
	BACKGROUND_UPDATE_FIRST_CHECK_MS,
	BACKGROUND_UPDATE_INTERVAL_MS,
	runUnblockedDownloadAndInstall,
	shouldStartBackgroundUpdateTimer,
	type UpdateBadge,
} from "./background-update";
import { bringToFront } from "./bringToFront";
import { parseCliArgs } from "./cli/args";
import { runCli } from "./cli/cliMain";
import { disableHttpCacheForDevServer } from "./dev-http-cache";
import { mainLogFile } from "./diagnostics/main-log-file";
import { buildEditMenuSubmenu, type EditorUndoRedoChannel, routeEditorUndoRedo } from "./edit-menu";
import {
	isGlobalShortcutAvailable,
	loadAndRegisterGlobalShortcut,
	registerOpenAppShortcut,
	unregisterAllGlobalShortcuts,
} from "./globalShortcut";
import { mainT, setMainLocale } from "./i18n";
import {
	getInstallChannel,
	offersUpdateCheck,
	ownsItsUpdates,
	platformOwnsUpdates,
} from "./install-channel";
import {
	exportDiagnosticFile,
	getSelectedDesktopSource,
	registerIpcHandlers,
} from "./ipc/handlers";
import { isOnlyLingeringOverlay } from "./lingeringOverlay";
import { installMainProcessErrorGuards } from "./main-process-errors";
import { serveAppChannel } from "./mcp/app-channel";
import { showMessageBoxOver } from "./messageBox";
import {
	registerPermissionsIpc,
	showPermissionsWindow,
	showPermissionsWindowIfNeeded,
} from "./permissions";
import { registerPhoneLinkIpc } from "./phone-link";
import { describeChildProcessGone, describeRenderProcessGone } from "./processGoneLog";
import { setDisplaySleepBlocked } from "./recording/displaySleepBlocker";
import { RecordingsDirManager } from "./recording/recordingsDirManager";
import { registerSlidesIpc } from "./slides";
import { offersStarPrompt, REPO_URL, storeReviewUrl } from "./star-prompt";
import { registerSttIpc, shutdownStt } from "./stt";
import {
	doNotTrack,
	loadUsagePingState,
	sendUsagePing,
	setUsagePingEnabled,
	USAGE_PING_INTERVAL_MS,
} from "./usage-ping";
import { configureWaylandSupport } from "./wayland";
import {
	createCountdownOverlayWindow,
	createEditorWindow,
	createHudOverlayWindow,
	createInkOverlayWindow,
	createNotesWindow,
	createSourceSelectorWindow,
	getCameraPreviewWindow,
} from "./windows";
import { isWindowsUpdatePending } from "./windows-update";
import { startWuyouAppStats } from "./wuyou/app-stats";
import { hasValidWuyouSession, registerWuyouAccountIpc, registerWuyouLoginIpc } from "./wuyou/auth";
import { syncWuyouCloudLlm } from "./wuyou/cloudLlm";
import { registerWuyouFeedbackIpc } from "./wuyou/feedback";
import { installWuyouTrustedFetch } from "./wuyou/trustedFetch";
import { fetchUpdatePolicy, isVersionBelow } from "./wuyou/update-policy";
import {
	bindUpdateProgressIpc,
	closeUpdateProgressWindow,
	createUpdateProgressWindow,
	sendUpdateProgress,
} from "./wuyou/updateProgress";

// 在任何 AI 请求之前把本站证书装进主进程 fetch 的信任链（见 wuyou/trustedFetch.ts）。
installWuyouTrustedFetch();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// —— 与 OpenScreen 共存 ——————————————————————————————————————————————
// Electron 的 userData 默认取 package.json 的 name（这里沿用了上游的 "openscreen"），
// 单实例锁也是按 userData 划分的。两个软件共用同一个目录时：后启动的一方抢不到锁会直接退出，
// 而且「上次打开的项目 / 最近文件」也混在一起——表现就是装了无忧备课后打开的是 OpenScreen
// 的老项目，或者先开了 OpenScreen 无忧备课就起不来。这里把 userData 隔离开，并做一次
// 小文件迁移（会话、模型配置、窗口位置），录屏录课的大文件不搬。
const WUYOU_USER_DATA_DIR = "WuyouBeike";
function migrateWuyouUserData(legacyDir: string, targetDir: string): void {
	if (legacyDir === targetDir) return;
	try {
		if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
		const smallFiles = [
			"wuyou-session.json",
			"llm-config.json",
			"editor-window.json",
			"app-settings.json",
			"usage-ping.json",
		];
		for (const name of smallFiles) {
			const from = path.join(legacyDir, name);
			const to = path.join(targetDir, name);
			if (fs.existsSync(to)) continue;
			if (!fs.existsSync(from)) continue;
			fs.copyFileSync(from, to);
		}
	} catch {
		/* 迁移失败不该阻断启动：用户重新登录即可 */
	}
}
(function isolateWuyouUserData() {
	try {
		const target = path.join(app.getPath("appData"), WUYOU_USER_DATA_DIR);
		const legacy = path.join(app.getPath("appData"), "openscreen");
		if (app.getPath("userData") === target) return;
		migrateWuyouUserData(legacy, target);
		app.setPath("userData", target);
	} catch {
		/* 保持默认目录也能启动 */
	}
})();

// CLI mode: `openscreen export|record|info|help ...` runs headless without
// HUD/tray/menu. Parsed before any GUI side effects; see electron/cli/.
const cliCommand = parseCliArgs(process.argv, app.isPackaged ? 1 : 2);

// This CLI flag selects a source index, not the X server GTK should connect to.
if (process.platform === "linux" && cliCommand?.kind === "record") {
	app.commandLine.removeSwitch("display");
}

// CLI runs skip the single-instance lock so `openscreen export/record` works
// while the GUI app is open. They share its userData, but not its Chromium
// profile: runCli gives each run its own sessionData (see cli/sessionData.ts).
const hasSingleInstanceLock = cliCommand ? false : app.requestSingleInstanceLock();

// On every app launch, not only under OPENSCREEN_DIAGNOSTIC: a user who saves a
// bundle from the tray started the app where no such variable can be set. Installed
// here, before anything below logs. Only the instance holding the lock writes, so a
// second launch never rotates the file under the running one, and never in a CLI run,
// whose stdout is its own protocol.
if (hasSingleInstanceLock) {
	// The lock is per userData, but macOS's default logs folder is per app name: an
	// instance on another userData gets its own folder, or two would share one file.
	const userData = app.getPath("userData");
	if (userData === path.join(app.getPath("appData"), app.getName())) {
		app.setAppLogsPath();
	} else {
		app.setAppLogsPath(path.join(userData, "logs"));
	}
	mainLogFile.install(app.getPath("logs"), `launch ${app.getVersion()} pid ${process.pid}`);
}

// Use Screen & System Audio Recording permissions instead of the CoreAudio Tap API on macOS.
// Tap needs NSAudioCaptureUsageDescription in the parent app's Info.plist, which breaks when
// running from a terminal/IDE during dev.
if (process.platform === "darwin") {
	app.commandLine.appendSwitch("disable-features", "MacCatapLoopbackAudioForScreenShare");
}

// Keep the session default while allowing explicit Xwayland launches.
if (process.platform === "linux") {
	configureWaylandSupport(app.commandLine, process.env);
}

disableHttpCacheForDevServer(app.commandLine, process.env);

installMainProcessErrorGuards();

const recordingsDirManager = new RecordingsDirManager(app.getPath("userData"), () => isRecording);

export const DEFAULT_RECORDINGS_DIR = recordingsDirManager.defaultDir;

// Mutable: reassigned by setRecordingsDir() when the user picks another folder.
// `handlers.ts` imports this as a live named binding, so every call site there
// sees the change immediately, with no restart.
export let RECORDINGS_DIR = recordingsDirManager.dir;

async function ensureRecordingsDir() {
	try {
		await recordingsDirManager.ensureExists();
		console.log("RECORDINGS_DIR:", RECORDINGS_DIR);
		console.log("User Data Path:", app.getPath("userData"));
	} catch (error) {
		console.error("Failed to create recordings directory:", error);
	}
}

/**
 * Switches where new recordings are written. `null` resets to the default
 * (userData/recordings). Existing files stay where they are. Refused while a
 * recording is active; see RecordingsDirManager.setDir.
 */
export async function setRecordingsDir(customDir: string | null): Promise<string> {
	RECORDINGS_DIR = await recordingsDirManager.setDir(customDir);
	return RECORDINGS_DIR;
}

export function getRecordingsDirInfo() {
	return recordingsDirManager.getInfo();
}

// The built directory structure
//
// ├─┬─┬ dist
// │ │ └── index.html
// │ │
// │ ├─┬ dist-electron
// │ │ ├── main.js
// │ │ └── preload.mjs
// │
process.env.APP_ROOT = path.join(__dirname, "..");

// Use ['ENV_NAME'] avoid vite:define plugin - Vite@2.x
export const VITE_DEV_SERVER_URL = process.env["VITE_DEV_SERVER_URL"];
export const MAIN_DIST = path.join(process.env.APP_ROOT, "dist-electron");
export const RENDERER_DIST = path.join(process.env.APP_ROOT, "dist");

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
	? path.join(process.env.APP_ROOT, "public")
	: RENDERER_DIST;

// Window references
let mainWindow: BrowserWindow | null = null;

/**
 * 双击 `.wybk` / `.openscreen` 打开程序时，路径就在 argv 里。
 *
 * Windows 把文件路径作为普通参数交过来（`WuyouBeike.exe "C:\…\录课.wybk"`）；
 * 已经开着程序时会把同样一条 argv 交给 `second-instance`。这里只做一件事：
 * 认出来，交给渲染层走「打开工程文件」那条既有流程，而不是自己另开一套载入逻辑。
 */
const EXTERNAL_PROJECT_EXTENSIONS = [".wybk", ".openscreen"];

function pickExternalProjectPath(argv: string[] | undefined): string | null {
	for (const arg of argv ?? []) {
		if (typeof arg !== "string" || !arg || arg.startsWith("-")) continue;
		const lower = arg.toLowerCase();
		if (EXTERNAL_PROJECT_EXTENSIONS.some((ext) => lower.endsWith(ext))) return arg;
	}
	return null;
}

let pendingExternalProjectPath: string | null = pickExternalProjectPath(process.argv);

/** 把「双击打开的那个文件」交给编辑器；窗口还没加载完就等它加载完再给。 */
function deliverPendingExternalProject(preferred?: BrowserWindow | null): void {
	const filePath = pendingExternalProjectPath;
	if (!filePath) return;
	const candidates = [preferred, mainWindow, ...BrowserWindow.getAllWindows()].filter(
		(candidate): candidate is BrowserWindow => Boolean(candidate) && !candidate?.isDestroyed(),
	);
	// 只发给编辑器窗口：录制条/HUD 窗口没有这条事件的处理方，发过去也是白发。
	const target = candidates.find((window) => isEditorWindow(window)) ?? null;
	if (!target) {
		// 桌面上只剩录制条时（用户把编辑器关了），先开编辑器窗口，加载完再交文件。
		createEditorWindowWrapper();
		const opened = mainWindow;
		if (!opened || opened.isDestroyed()) return;
		opened.webContents.once("did-finish-load", () => deliverPendingExternalProject(opened));
		return;
	}
	// 刻意不清空 pendingExternalProjectPath：事件若早于渲染层订阅而丢掉，渲染层
	// 挂载时还会主动 take 一次。只有 take 成功时才算处理掉，两边都按路径去重。
	const send = () => {
		if (!target.isDestroyed()) target.webContents.send("open-project-path", filePath);
	};
	if (target.webContents.isLoading()) target.webContents.once("did-finish-load", send);
	else send();
}
let sourceSelectorWindow: BrowserWindow | null = null;
let countdownOverlayWindow: BrowserWindow | null = null;
/** 录制中画笔的全屏透明层：懒建，off 时只是 hide。 */
let inkOverlayWindow: BrowserWindow | null = null;
let notesWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let selectedSourceName = "";
const isMac = process.platform === "darwin";
const trayIconSize = isMac ? 16 : 24;

// Tray Icons
const defaultTrayIcon = getTrayIcon(isMac ? "trayTemplate.png" : "openscreen.png", trayIconSize);
if (isMac) defaultTrayIcon.setTemplateImage(true);
const recordingTrayIcon = getTrayIcon("rec-button.png", trayIconSize);

function createWindow() {
	if (isWindowsUpdatePending()) return;
	if (mainWindow && !mainWindow.isDestroyed()) {
		return;
	}

	mainWindow = createHudOverlayWindow();
}

function showMainWindow() {
	if (mainWindow && !mainWindow.isDestroyed()) {
		bringToFront(mainWindow);
		return;
	}

	createWindow();
}

// 渲染层挂载时来取一次：兜住「事件早于订阅」的那一小段时间。
ipcMain.handle("take-external-project-path", () => {
	const filePath = pendingExternalProjectPath;
	pendingExternalProjectPath = null;
	return filePath;
});

// 窗口一建好、加载完，就把双击打开的那个工程文件交给编辑器（见 deliverPendingExternalProject）。
app.on("browser-window-created", (_event, window) => {
	if (!pendingExternalProjectPath || !isEditorWindow(window)) return;
	window.webContents.once("did-finish-load", () => deliverPendingExternalProject(window));
});

if (cliCommand) {
	runCli(cliCommand);
} else if (hasSingleInstanceLock) {
	app.on("second-instance", (_event, argv) => {
		const opensPath = pickExternalProjectPath(argv);
		if (opensPath) pendingExternalProjectPath = opensPath;
		showMainWindow();
		deliverPendingExternalProject();
	});
} else {
	app.quit();
}

function isEditorWindow(window: BrowserWindow) {
	return window.webContents.getURL().includes("windowType=editor");
}

function sendEditorMenuAction(
	channel: "menu-load-project" | "menu-save-project" | "menu-save-project-as" | "menu-new-project",
) {
	let targetWindow = BrowserWindow.getFocusedWindow() ?? mainWindow;

	if (!targetWindow || targetWindow.isDestroyed() || !isEditorWindow(targetWindow)) {
		createEditorWindowWrapper();
		targetWindow = mainWindow;
		if (!targetWindow || targetWindow.isDestroyed()) return;

		targetWindow.webContents.once("did-finish-load", () => {
			if (!targetWindow || targetWindow.isDestroyed()) return;
			targetWindow.webContents.send(channel);
		});
		return;
	}

	targetWindow.webContents.send(channel);
}

/**
 * Resolve which window the Edit menu's Undo/Redo is aimed at. The routing itself
 * is `routeEditorUndoRedo`, in `edit-menu.ts`, where a test can reach it.
 */
function sendEditorUndoRedo(channel: EditorUndoRedoChannel) {
	const targetWindow = BrowserWindow.getFocusedWindow() ?? mainWindow;
	routeEditorUndoRedo(channel, targetWindow, () => !!targetWindow && isEditorWindow(targetWindow));
}

function setupApplicationMenu() {
	const isMac = process.platform === "darwin";
	const template: Electron.MenuItemConstructorOptions[] = [];

	if (isMac) {
		template.push({
			label: app.name,
			submenu: [
				{
					label: mainT("common", "actions.permissions") || "Permissions…",
					click: showPermissionsWindow,
				},
				{ type: "separator" as const },
				{
					label: mainT("common", "actions.saveDiagnostics") || "Save Diagnostics",
					click: () => runSaveDiagnostics(),
				},
				// Omitted entirely — here, in the Help menu and in the tray — where a package
				// manager owns the update. See `canOfferUpdateCheck`.
				...(canOfferUpdateCheck()
					? [
							{ type: "separator" as const },
							{
								label: mainT("common", "actions.checkForUpdates") || "Check for Updates",
								click: runUpdateCheck,
							},
						]
					: []),
				{ type: "separator" },
				{
					role: "services",
					label: mainT("common", "actions.services") || "Services",
				},
				{ type: "separator" },
				{
					role: "hide",
					label: mainT("common", "actions.hide") || "Hide OpenScreen",
				},
				{
					role: "hideOthers",
					label: mainT("common", "actions.hideOthers") || "Hide Others",
				},
				{
					role: "unhide",
					label: mainT("common", "actions.unhide") || "Show All",
				},
				{ type: "separator" },
				{ role: "quit", label: mainT("common", "actions.quit") || "Quit" },
			],
		});
	}

	template.push(
		{
			label: mainT("common", "actions.file") || "File",
			submenu: [
				{
					label: mainT("dialogs", "unsavedChanges.newProject") || "New Project",
					accelerator: "CmdOrCtrl+N",
					click: () => sendEditorMenuAction("menu-new-project"),
				},
				{ type: "separator" as const },
				{
					label: mainT("dialogs", "unsavedChanges.loadProject") || "Load Project…",
					accelerator: "CmdOrCtrl+O",
					click: () => sendEditorMenuAction("menu-load-project"),
				},
				{
					label: mainT("dialogs", "unsavedChanges.saveProject") || "Save Project…",
					accelerator: "CmdOrCtrl+S",
					click: () => sendEditorMenuAction("menu-save-project"),
				},
				{
					label: mainT("dialogs", "unsavedChanges.saveProjectAs") || "Save Project As…",
					accelerator: "CmdOrCtrl+Shift+S",
					click: () => sendEditorMenuAction("menu-save-project-as"),
				},
				...(isMac
					? []
					: [
							{ type: "separator" as const },
							{
								role: "quit" as const,
								label: mainT("common", "actions.quit") || "Quit",
							},
						]),
			],
		},
		{
			label: mainT("common", "actions.edit") || "Edit",
			// Built in `edit-menu.ts` — read its header for why Undo/Redo are not roles.
			submenu: buildEditMenuSubmenu({
				label: (key, fallback) => mainT("common", key) || fallback,
				dispatch: sendEditorUndoRedo,
			}),
		},
		{
			label: mainT("common", "actions.view") || "View",
			submenu: [
				{
					role: "reload",
					label: mainT("common", "actions.reload") || "Reload",
				},
				{
					role: "forceReload",
					label: mainT("common", "actions.forceReload") || "Force Reload",
				},
				{
					role: "toggleDevTools",
					label: mainT("common", "actions.toggleDevTools") || "Toggle Developer Tools",
				},
				{ type: "separator" },
				{
					role: "resetZoom",
					label: mainT("common", "actions.actualSize") || "Actual Size",
				},
				{
					role: "zoomIn",
					label: mainT("common", "actions.zoomIn") || "Zoom In",
				},
				{
					role: "zoomOut",
					label: mainT("common", "actions.zoomOut") || "Zoom Out",
				},
				{ type: "separator" },
				{
					role: "togglefullscreen",
					label: mainT("common", "actions.toggleFullScreen") || "Toggle Full Screen",
				},
			],
		},
		{
			label: mainT("common", "actions.window") || "Window",
			submenu: isMac
				? [
						{
							role: "minimize",
							label: mainT("common", "actions.minimize") || "Minimize",
						},
						{ role: "zoom" },
						{ type: "separator" },
						{ role: "front" },
					]
				: [
						{
							role: "minimize",
							label: mainT("common", "actions.minimize") || "Minimize",
						},
						{
							role: "close",
							label: mainT("common", "actions.close") || "Close",
						},
					],
		},
	);

	// Windows and Linux have no app menu, so the two items macOS keeps there — About and the
	// update check — live under Help, which is where those platforms look for them.
	if (!isMac) {
		template.push({
			label: mainT("common", "actions.help") || "Help",
			submenu: [
				...(canOfferUpdateCheck()
					? [
							{
								label: mainT("common", "actions.checkForUpdates") || "Check for Updates",
								click: runUpdateCheck,
							},
							{ type: "separator" as const },
						]
					: []),
				{
					label: mainT("common", "actions.about") || "About OpenScreen",
					click: runAboutDialog,
				},
				{ type: "separator" as const },
				{
					label: mainT("common", "actions.saveDiagnostics") || "Save Diagnostics",
					click: () => runSaveDiagnostics(),
				},
			],
		});
	}

	const menu = Menu.buildFromTemplate(template);
	Menu.setApplicationMenu(menu);
}

function createTray() {
	tray = new Tray(defaultTrayIcon);
	tray.on("click", () => {
		showMainWindow();
	});
	tray.on("double-click", () => {
		showMainWindow();
	});
}

function getTrayIcon(filename: string, size: number) {
	return nativeImage
		.createFromPath(path.join(process.env.VITE_PUBLIC || RENDERER_DIST, filename))
		.resize({
			width: size,
			height: size,
			quality: "best",
		});
}

let updateCheckInFlight = false;
/** Aborted on quit so a pending check cannot outlive the app and pop a dialog on the way out —
 *  or reject into `main-process-errors`, which re-throws and would take the process with it. */
let updateCheckAbort: AbortController | null = null;

/** Every update affordance in the app keys off this one answer, so that the rule in
 *  install-channel.ts — a Store/Flathub/Snap/Nix copy is offered nothing at all, not even a
 *  disabled item — cannot be asked two different ways by the menu, the tray and the HUD.
 *
 *  Recording is part of the same answer. The tray used to enforce it structurally — its
 *  recording template holds nothing but "Stop Recording" — but the app and Help menus are
 *  built once and would otherwise stay live mid-take, and `blockedFromInstalling` only vetoes
 *  the install, i.e. after a 240 MB download has already competed with the encoder. Every
 *  surface is rebuilt when the flag flips (see `setupApplicationMenu`/`updateTrayMenu`). */
function canOfferUpdateCheck(): boolean {
	return offersUpdateCheck(getInstallChannel(), {
		recording: isRecording || recordingStartPending,
	});
}

/** What the HUD is told at mount, and only the permanent half of the veto. The recording half
 *  is transient and the renderer already knows whether it is recording, so folding it into a
 *  once-per-mount answer would strand the button off for the rest of a HUD that happened to
 *  mount mid-take — and the HUD is rebuilt for every recording. The renderer applies the
 *  transient half itself; `check-for-updates` still enforces both. */
function channelAllowsUpdateCheck(): boolean {
	return !platformOwnsUpdates(getInstallChannel());
}

/** Message boxes must be owned by a window. The HUD is `alwaysOnTop` and `skipTaskbar`
 *  (electron/windows.ts), so an unowned dialog opens *behind* it on Windows and most Linux
 *  WMs, with no taskbar entry to recover it — the user sees a button flash and nothing else.
 *  Mirrors what ipc/handlers.ts already does for its own dialogs. On macOS the HUD is
 *  skipped as an owner (see messageBox.ts). */
function showMessageBox(options: Electron.MessageBoxOptions) {
	return showMessageBoxOver(dialogParent(), options);
}

function dialogParent() {
	const visible = (win: BrowserWindow | null) =>
		win && !win.isDestroyed() && win.isVisible() ? win : null;
	// A modal owned by a hidden window may never be drawn, so an unowned dialog is the safer
	// fallback when the HUD has been closed to the tray.
	return visible(BrowserWindow.getFocusedWindow()) ?? visible(mainWindow);
}

function aboutFacts(): AboutFacts {
	return {
		version: app.getVersion(),
		channel: getInstallChannel(),
		platform: process.platform,
		arch: process.arch,
		electron: process.versions.electron,
		chrome: process.versions.chrome,
		node: process.versions.node,
	};
}

/** macOS gets its native About panel (the app menu's `role: "about"` opens it) because that
 *  is the window its users expect; this is the only chance to put our facts in it. Nothing
 *  here is translated, so it needs no re-run when the locale changes. */
function configureAboutPanel() {
	if (!usesNativeAboutPanel(process.platform)) return;
	const facts = aboutFacts();
	app.setAboutPanelOptions({
		applicationName: PRODUCT_NAME,
		applicationVersion: facts.version,
		// Rendered in parentheses after the version, where a build number would go. The install
		// channel is worth more there than a second copy of the version.
		version: facts.channel,
		copyright: COPYRIGHT,
		credits: formatAboutDetail(facts),
	});
}

/** Mirrors `updateCheckInFlight`. A menu item cannot fire twice — the menu closes on the
 *  click — but the in-app menu reaches the same box from a renderer, where a double click or
 *  a held Enter can, and every one of those would stack another modal on the same parent. */
let aboutDialogOpen = false;

/** The About box for the platforms with no native panel worth opening. The "Copy" button is
 *  the point of building it ourselves: version, runtime and install channel are exactly what
 *  a bug report needs, and retyping them off a screenshot is how they arrive wrong. */
async function showAboutDialog() {
	if (aboutDialogOpen) return;
	aboutDialogOpen = true;
	try {
		await presentAboutDialog();
	} finally {
		aboutDialogOpen = false;
	}
}

async function presentAboutDialog() {
	const facts = aboutFacts();
	const detail = `${formatAboutDetail(facts)}\n${COPYRIGHT}`;
	const heading = `${PRODUCT_NAME} ${facts.version}`;
	const choice = await showMessageBox({
		type: "info",
		title: mainT("common", "actions.about") || "About OpenScreen",
		message: heading,
		detail,
		buttons: [
			mainT("common", "actions.close") || "Close",
			mainT("common", "actions.copy") || "Copy",
		],
		defaultId: 0,
		cancelId: 0,
		noLink: true,
	});
	if (choice.response === 1) clipboard.writeText(`${heading}\n${detail}`);
}

/** Menu entry point. Not `void showAboutDialog()`: an unhandled rejection here is re-thrown
 *  by main-process-errors and would take the main process with it. */
function runAboutDialog() {
	showAboutDialog().catch((error) => {
		console.error("[about] dialog failed", error);
	});
}

/** Menu, tray and renderer all end up here, so the link cannot drift between them. */
function runStarOnGithub() {
	shell.openExternal(REPO_URL).catch((error) => {
		console.error("[star] could not open the repo page", error);
	});
}

/** Menu and tray entry point, for the same reason `runAboutDialog` exists. */
function runUpdateCheck() {
	checkForUpdates().catch((error) => {
		console.error("[updates] check failed", error);
	});
}

function runApplyUpdate() {
	applyUpdate().catch((error) => {
		console.error("[updates] update failed", error);
	});
}

/**
 * Menu and tray entry point for exporting a diagnostic bundle. The backend
 * (`exportDiagnosticFile`) and its "Save Diagnostics" label already existed —
 * nothing in the app ever called it (getopenscreen/openscreen#460). Reveals
 * the written file on success, the same confirmation the export flow's "Show
 * in folder" gives, so there is no need for a second dialog on top of the
 * native Save dialog the user already went through.
 *
 * No renderer `projectState`/`logs` to attach from here, unlike the in-app
 * crash path this shares a payload shape with — the diagnostic value for a
 * capture bug is almost entirely `helperOutput`/`mainProcessLogs`, which
 * `exportDiagnosticFile` reads straight from the main process regardless. The
 * open project is left out on purpose: a bundle may be attached to a public
 * issue, and a project carries its transcripts.
 */
function runSaveDiagnostics(parent: BrowserWindow | null = dialogParent()) {
	exportDiagnosticFile({ error: "Manual diagnostic export", projectState: null, logs: [] }, parent)
		.then((result) => {
			if (result.canceled) return;
			if (!result.success) {
				// exportDiagnosticFile resolves rather than rejects on a write
				// failure, so this is the branch that turns "user picked a save
				// location and got silence" into a visible error instead of a
				// menu action that looks like it did nothing.
				showMessageBox({
					type: "error",
					title: PRODUCT_NAME,
					message: mainT("dialogs", "export.failed") || "Export Failed",
					detail: result.error,
				}).catch((error) => {
					console.error("[diagnostics] failure dialog failed", error);
				});
				return;
			}
			if (result.path) {
				shell.showItemInFolder(result.path);
			}
		})
		.catch((error) => {
			console.error("[diagnostics] save failed", error);
		});
}

/** Mirrors the flag that already drives the tray icon. An update must never interrupt a take —
 *  and on Windows it physically cannot, because the capture helpers spawn from inside the
 *  install directory and NSIS cannot overwrite a running .exe. */
let isRecording = false;
let recordingStartPending = false;
/** 刚结束的这一段录制的时间戳：HUD 的 X 在这之后一段时间里是「回工作台」而不是退出。 */
const TAKE_ENDED_EDITOR_GRACE_MS = 3 * 60 * 1000;
let lastTakeEndedAt = 0;
let backgroundUpdateTimer: ReturnType<typeof setInterval> | null = null;
/** The update button, shown by the HUD, the editor and the tray; null hides it. Only a background
 *  check and the downloads it leads to set it: the manual check keeps its own dialogs. */
const WUYOU_DOWNLOAD_PAGE = "https://117.72.113.2/tools/wuyou-beike/";
/** 登录 / 退出时的窗口交接：期间允许「零窗口」存在，window-all-closed 不当成用户退出。 */
let authTransition = false;
/** 原地重走登录流程（退出登录 / 换账号）：不杀进程，窗口不会凭空消失。
 *  3.5.36 起不再单独弹登录窗：把编辑器重建出来，未登录时渲染层自己会在主界面上
 *  弹那张登录卡（LoginDialog）。 */
async function restartSessionFlow(): Promise<void> {
	if (authTransition) return;
	authTransition = true;
	try {
		for (const w of BrowserWindow.getAllWindows()) {
			if (!w.isDestroyed()) w.destroy();
		}
		if (await hasValidWuyouSession()) await syncWuyouCloudLlm(app.getPath("userData"));
		createEditorWindowWrapper();
	} catch (error) {
		console.error("[wuyou] restart after session change failed", error);
	} finally {
		authTransition = false;
	}
}
let updateBadge: UpdateBadge | null = null;
/** Set when the self-updater failed and only the release lookup found the version: the button
 *  then opens this page, the one way out a broken updater leaves. */
let updateReleasePage: string | null = null;
let applyUpdateInFlight = false;

function setUpdateBadge(badge: UpdateBadge | null, releasePage: string | null = null) {
	updateBadge = badge;
	updateReleasePage = releasePage;
	for (const window of BrowserWindow.getAllWindows()) {
		if (!window.isDestroyed()) window.webContents.send("update-badge-changed", badge);
	}
	updateTrayMenu(isRecording);
}

function installBlock(): string | null {
	return blockedFromInstalling({
		recording: isRecording || recordingStartPending,
		editorHasUnsavedChanges,
		inApplicationsFolder:
			process.platform === "darwin" ? (app.isInApplicationsFolder?.() ?? true) : true,
		platform: process.platform,
	});
}

async function showBlockedInstall(blocked: string) {
	await showMessageBox({
		type: "info",
		title: PRODUCT_NAME,
		message:
			blocked === "unsaved-changes"
				? mainT("dialogs", "unsavedChanges.message")
				: mainT(
						"common",
						blocked === "recording" ? "updates.blockedRecording" : "updates.blockedLocation",
					),
	});
}

async function installWhenReady() {
	let blocked: string | null = null;
	await installSelfUpdate(() => {
		blocked = installBlock();
		return blocked === null;
	});
	if (blocked) await showBlockedInstall(blocked);
}

/** 后台把某版本设为最低要求后，启动时执行一次强制更新。
 *  三个放行条件写死在这里：拉不到策略、正在录制/有未保存工程、商店托管的安装。 */
async function enforceUpdatePolicy() {
	if (!app.isPackaged) return;
	if (!ownsItsUpdates(getInstallChannel())) return;
	const policy = await fetchUpdatePolicy();
	if (!policy.enforce || !policy.min_version) return;
	if (!isVersionBelow(app.getVersion(), policy.min_version)) return;
	// 录制中或工程还没保存：这次先放行，等他下次干净启动时再拦，别毁掉正在录的课。
	if (installBlock()) return;
	for (let attempt = 0; attempt < 3; attempt++) {
		const ask = await showMessageBox({
			type: "warning",
			title: PRODUCT_NAME,
			message: `需要更新到 ${policy.min_version} 或更高版本才能继续使用`,
			detail:
				(policy.message ? `${policy.message}\n\n` : "") +
				`当前版本 ${app.getVersion()}。点「立即更新」会自动下载安装，装完自动重新打开，录制文件不受影响。`,
			buttons: ["立即更新", "退出软件"],
			defaultId: 0,
			cancelId: 1,
			noLink: true,
		});
		if (ask.response !== 0) {
			app.quit();
			return;
		}
		try {
			await installSelfUpdate(() => installBlock() === null);
			return;
		} catch (error) {
			const retry = await showMessageBox({
				type: "error",
				title: PRODUCT_NAME,
				message: "更新没有装成功",
				detail: String((error as Error)?.message || error),
				buttons: ["重试", "打开下载页手动安装", "退出"],
				defaultId: 0,
				cancelId: 2,
				noLink: true,
			});
			if (retry.response === 1) {
				await shell.openExternal(WUYOU_DOWNLOAD_PAGE);
				return;
			}
			if (retry.response === 2) {
				app.quit();
				return;
			}
		}
	}
}

let usagePingEnabled = true;

/** Hidden where the ping never runs anyway: a dev build, or DO_NOT_TRACK set. */
function showUsagePingToggle(): boolean {
	return getInstallChannel() !== "dev" && !doNotTrack(process.env);
}

/** The box shows a choice once it is stored: one the disk refused leaves it as it was. */
async function persistUsagePingEnabled(enabled: boolean) {
	const userData = app.getPath("userData");
	while (!setUsagePingEnabled(userData, enabled)) {
		const choice = await showMessageBox({
			type: "warning",
			title: PRODUCT_NAME,
			message:
				mainT("common", "usagePing.notSaved") ||
				"OpenScreen could not save this choice, so it is unchanged.",
			buttons: [
				mainT("common", "actions.tryAgain") || "Try Again",
				mainT("common", "actions.cancel") || "Cancel",
			],
			defaultId: 0,
			cancelId: 1,
		});
		if (choice.response !== 0) break;
	}
	usagePingEnabled = loadUsagePingState(userData).enabled;
	updateTrayMenu(isRecording);
}

function runUsagePing() {
	void sendUsagePing(app.getPath("userData"), {
		version: app.getVersion(),
		os: process.platform,
		arch: process.arch,
		channel: getInstallChannel(),
		surface: "app",
	});
}

async function downloadAndInstall(latestVersion: string) {
	// 下载期间给一个能看到进度的独立小窗：170MB 的包，只有一个「下载中」的模态框
	// 会让人以为程序卡住了。窗口可折叠成右下角胶囊（upd-minimize / upd-restore）。
	createUpdateProgressWindow(latestVersion);
	bindUpdateProgressIpc();
	const unwatch = await watchDownloadProgress((info) =>
		sendUpdateProgress({
			percent: info.percent,
			transferred: info.transferred,
			total: info.total,
			bytesPerSecond: info.bytesPerSecond,
		}),
	).catch(() => () => {});
	let result: Awaited<ReturnType<typeof runUnblockedDownloadAndInstall>> | undefined;
	try {
		result = await runUnblockedDownloadAndInstall({
			download: downloadSelfUpdate,
			blocked: installBlock,
			confirmRestart: async () => {
				// 进度窗是置顶的，先收起来再弹「重启安装」，否则系统弹窗被它整块盖住。
				closeUpdateProgressWindow();
				const restart = await showMessageBox({
					type: "info",
					title: PRODUCT_NAME,
					message: mainT("common", "updates.readyToInstall", { latestVersion }),
					buttons: [
						mainT("common", "actions.restartNow") || "Restart Now",
						mainT("common", "actions.cancel") || "Cancel",
					],
					defaultId: 0,
					cancelId: 1,
				});
				return restart.response;
			},
			install: installWhenReady,
		});
	} finally {
		unwatch();
		if (result && result.status !== "failed") {
			// 收尾停一下 100%：下载完直接弹「重启安装」会把进度条闪没，
			// 用户看不到「已经下载完成」这一步。
			sendUpdateProgress({ percent: 100, transferred: 0, total: 0, bytesPerSecond: 0, done: true });
			await new Promise((r) => setTimeout(r, 700));
		}
		closeUpdateProgressWindow();
	}
	if (result.status === "failed") {
		await showMessageBox({
			type: "error",
			title: PRODUCT_NAME,
			// Not `updates.failed`: the CHECK succeeded — that is how we got here — and telling
			// the user we could not check for updates sends them looking in the wrong place.
			message: mainT("common", "updates.downloadFailed"),
			detail: result.error.message,
		});
		return;
	}
	// Downloaded, then left for later: the button now restarts straight into it.
	if (result.status === "blocked" || result.status === "cancelled") {
		setUpdateBadge({ state: "ready", version: latestVersion });
	}
	if (result.status === "blocked") {
		const blocked = installBlock();
		if (blocked) await showBlockedInstall(blocked);
	}
}

/** Never a dialog: a background find becomes the update button, and a failure is only logged. */
async function runBackgroundUpdateCheck() {
	if (updateCheckInFlight || !canOfferUpdateCheck()) return;
	updateCheckInFlight = true;
	try {
		const outcome = await probeSelfUpdate();
		if (outcome.kind === "failed") {
			// A broken updater or a missing feed. The release lookup does not go through
			// electron-updater, so the user is still pointed at the release page instead of being
			// left on this version for good.
			console.warn("[updates] background self-update probe failed", outcome.error.message);
			// 更新源是我们自己的下载站；拿不到就什么都不推，绝不回落到上游 GitHub 发行页
			return;
		}
		if (outcome.kind !== "downloaded") {
			// The release it advertised was pulled, or this copy got there another way. A ready
			// badge stays: its installer is on disk and still installs.
			if (outcome.kind === "current" && updateBadge?.state === "available") setUpdateBadge(null);
			return;
		}
		const { version } = outcome;
		if (updateBadge?.state === "ready" && updateBadge.version === version) return;
		// A translocated Mac cannot install, so there is no point fetching: it gets the button
		// alone, whose click says to move the app.
		if (installBlock() === "not-in-applications") {
			setUpdateBadge({ state: "available", version });
			return;
		}
		const downloaded = await downloadSelfUpdate();
		if (downloaded.kind === "failed") {
			console.warn("[updates] background download failed", downloaded.error.message);
			// The click downloads it again, through the dialogs that can report a second failure.
			setUpdateBadge({ state: "available", version });
			return;
		}
		setUpdateBadge({ state: "ready", version });
	} catch (error) {
		console.error("[updates] background check failed", error);
	} finally {
		updateCheckInFlight = false;
	}
}

/** The update button, the only thing that installs an update. A click is the user deciding, so a
 *  live CLI run does not stop it; a take or a translocated Mac does, with the dialog that says why. */
async function applyUpdate() {
	const badge = updateBadge;
	if (!badge || applyUpdateInFlight) return;
	applyUpdateInFlight = true;
	try {
		if (updateReleasePage) {
			await shell.openExternal(updateReleasePage);
			return;
		}
		// Asked before any download: one started mid-take would compete with the encoder, and
		// only be refused once it had finished.
		const blocked = installBlock();
		if (blocked) await showBlockedInstall(blocked);
		else if (badge.state === "available") await downloadAndInstall(badge.version);
		else await installWhenReady();
	} finally {
		applyUpdateInFlight = false;
	}
}

function startBackgroundUpdateTimer() {
	if (backgroundUpdateTimer) return;
	if (
		!shouldStartBackgroundUpdateTimer({
			isPackaged: app.isPackaged,
			ownsItsUpdates: ownsItsUpdates(getInstallChannel()),
		})
	) {
		return;
	}
	setTimeout(() => {
		void runBackgroundUpdateCheck();
	}, BACKGROUND_UPDATE_FIRST_CHECK_MS).unref?.();
	backgroundUpdateTimer = setInterval(() => {
		void runBackgroundUpdateCheck();
	}, BACKGROUND_UPDATE_INTERVAL_MS);
	backgroundUpdateTimer.unref?.();
}

/** `onVerdict` fires as soon as we know whether an update exists — before any of the dialogs
 *  that answer leads to. The HUD's button waits on it to drop its "Checking…" label, and must
 *  not be left spinning behind a dialog the user walked away from, or behind a 240 MB
 *  download they approved. */
/** `checkForSelfUpdate` accepts no signal and no timeout, so a stalled update feed (corporate
 *  proxy, CDN blackhole) hangs it forever. Unbounded, that would leave `checkForUpdates`'
 *  `finally` unreachable and `updateCheckInFlight` latched true for the rest of the session,
 *  silently turning every later check — menu, tray and HUD — into a no-op. */
async function probeSelfUpdate(): Promise<UpdateOutcome> {
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<UpdateOutcome>((resolve) => {
		timer = setTimeout(
			() => resolve({ kind: "failed", error: new Error("self-update probe timed out") }),
			30_000,
		);
		timer.unref?.();
	});
	try {
		return await Promise.race([checkForSelfUpdate(getInstallChannel()), timeout]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

async function checkForUpdates(onVerdict?: () => void) {
	if (updateCheckInFlight) {
		// Another check owns the dialogs; this caller has nothing left to wait for.
		onVerdict?.();
		return;
	}
	updateCheckInFlight = true;
	updateCheckAbort = new AbortController();
	const signal = AbortSignal.any([updateCheckAbort.signal, AbortSignal.timeout(10_000)]);
	try {
		const selfUpdate = await probeSelfUpdate();
		if (selfUpdate.kind === "current") {
			await showMessageBox({
				type: "info",
				title: PRODUCT_NAME,
				message: mainT("common", "updates.current", {
					currentVersion: app.getVersion(),
				}),
			});
			return;
		}
		if (selfUpdate.kind === "failed") {
			const choice = await showMessageBox({
				type: "error",
				title: PRODUCT_NAME,
				message: `检查更新失败：${selfUpdate.error.message}`,
				detail: "可以到下载页手动获取最新安装包。",
				buttons: ["打开下载页", "取消"],
				defaultId: 0,
				cancelId: 1,
			});
			if (choice.response === 0) await shell.openExternal(WUYOU_DOWNLOAD_PAGE);
			return;
		}
		if (selfUpdate.kind === "unsupported") {
			await shell.openExternal(WUYOU_DOWNLOAD_PAGE);
			return;
		}
		const choice = await showMessageBox({
			type: "info",
			title: PRODUCT_NAME,
			message: mainT("common", "updates.available", {
				currentVersion: app.getVersion(),
				latestVersion: selfUpdate.version,
			}),
			buttons: [
				mainT("common", "actions.downloadUpdate") || "Download Update",
				mainT("common", "actions.cancel") || "Cancel",
			],
			defaultId: 0,
			cancelId: 1,
		});
		if (choice.response !== 0) return;
		await downloadAndInstall(selfUpdate.version);
	} catch (error) {
		// Quitting is not a failure, and the app is already on its way out — there is nothing
		// left to show the dialog on.
		if (signal.aborted && updateCheckAbort?.signal.aborted) return;
		await showMessageBox({
			type: "error",
			title: PRODUCT_NAME,
			message: mainT("common", "updates.failed"),
			detail: error instanceof Error ? error.message : String(error),
		});
	} finally {
		updateCheckInFlight = false;
		updateCheckAbort = null;
		// Reported here, not the moment the release lookup returns. Until this point
		// `updateCheckInFlight` is still set, so a caller told "done" early re-enables a
		// button whose very next click hits the guard above and does nothing at all — no
		// dialog, no error, nothing the user can see.
		onVerdict?.();
	}
}

function updateTrayMenu(recording: boolean = false) {
	if (!tray) return;
	const trayIcon = recording ? recordingTrayIcon : defaultTrayIcon;
	const trayToolTip = recording
		? mainT("common", "actions.recordingStatus", {
				source: selectedSourceName,
			}) || `Recording: ${selectedSourceName}`
		: PRODUCT_NAME;
	const menuTemplate = recording
		? [
				{
					label: mainT("common", "actions.stopRecording") || "Stop Recording",
					click: () => {
						if (mainWindow && !mainWindow.isDestroyed()) {
							mainWindow.webContents.send("stop-recording-from-tray");
						}
					},
				},
			]
		: [
				{
					label: mainT("common", "actions.open") || "Open",
					click: () => {
						showMainWindow();
					},
				},
				...(updateBadge
					? [
							{
								label:
									mainT("common", "actions.updateTo", { version: updateBadge.version }) ||
									`Update to ${updateBadge.version}`,
								click: runApplyUpdate,
							},
						]
					: []),
				// Omitted entirely where a package manager owns the update (Microsoft Store,
				// Flathub, Snap, Nix): there the app is already kept current, and offering a
				// GitHub download walks the user into a second, parallel installation.
				...(canOfferUpdateCheck()
					? [
							{
								label: mainT("common", "actions.checkForUpdates") || "Check for Updates",
								click: runUpdateCheck,
							},
						]
					: []),
				...(showUsagePingToggle()
					? [
							{
								label: mainT("common", "actions.usagePing") || "Send Anonymous Usage Count",
								type: "checkbox" as const,
								checked: usagePingEnabled,
								click: (item: Electron.MenuItem) => {
									// Electron ticks the box before this runs: it shows the stored choice
									// until the new one is stored.
									item.checked = usagePingEnabled;
									void persistUsagePingEnabled(!usagePingEnabled);
								},
							},
						]
					: []),
				// The About box's other homes are menu-bar items, and no window this app creates
				// shows a menu bar: the HUD is frameless (electron/windows.ts), and the editor and
				// notes windows call setAutoHideMenuBar(true) on Windows and Linux. Without this
				// entry the box — and the Copy button that is the point of building it ourselves —
				// is reachable there only by opening the editor and holding Alt.
				// Right next to About, and reachable without opening any window: this is the
				// one place in the app most likely to still be usable right after a recording
				// failed to stop, which is exactly when the [stop-timing]/encoder-selection
				// lines this exports are worth the most (getopenscreen/openscreen#460).
				{
					label: mainT("common", "actions.saveDiagnostics") || "Save Diagnostics",
					click: () => runSaveDiagnostics(),
				},
				...(isMac
					? [
							{
								label: mainT("common", "actions.permissions") || "Permissions…",
								click: showPermissionsWindow,
							},
						]
					: []),
				{ type: "separator" as const },
				{
					label: mainT("common", "actions.quit") || "Quit",
					click: () => {
						app.quit();
					},
				},
			];
	tray.setImage(trayIcon);
	tray.setToolTip(trayToolTip);
	tray.setContextMenu(Menu.buildFromTemplate(menuTemplate));
}

let editorHasUnsavedChanges = false;
let isForceClosing = false;
let isCloseConfirmInFlight = false;

/**
 * 录制条（HUD）与编辑器之间是「关了再开」的交接：先关旧的、再开新的，中间必然有一瞬间
 * 一个窗口都没有，而 `window-all-closed` 会把那一刻当成「用户关了最后一个窗口」直接
 * app.quit()。录完一按结束整个程序就没了、只能重新点桌面快捷方式，就是这么来的。
 *
 * 两道防线：交接期间先建新窗口、后关旧窗口（零窗口那一帧根本不会出现）；
 * 万一建窗口抛错或仍有一帧空窗，`window-all-closed` 看到交接未落定就先挂起 400ms 再判，
 * 只有真的一个窗口都没回来才退出。
 */
const WINDOW_HANDOFF_GRACE_MS = 4000;
let windowHandoffUntil = 0;
function beginWindowHandoff() {
	windowHandoffUntil = Date.now() + WINDOW_HANDOFF_GRACE_MS;
}
function windowHandoffPending() {
	return Date.now() < windowHandoffUntil;
}

ipcMain.on("set-has-unsaved-changes", (_, hasChanges: boolean) => {
	editorHasUnsavedChanges = hasChanges;
});

// Quit requested from the editor's in-app File menu. Mirrors the native
// menu's role:"quit" so the unsaved-changes close flow still runs.
ipcMain.on("app-quit", () => {
	app.quit();
});

function forceCloseEditorWindow(windowToClose: BrowserWindow | null) {
	if (!windowToClose || windowToClose.isDestroyed()) return;

	isForceClosing = true;
	setImmediate(() => {
		try {
			if (!windowToClose.isDestroyed()) {
				windowToClose.close();
			}
		} finally {
			isForceClosing = false;
		}
	});
}

/** 关掉上一扇窗。调用点已经先建好了新的那扇，所以这里不会再出现零窗口。 */
function closePreviousWindow(previous: BrowserWindow | null) {
	if (!previous || previous.isDestroyed()) return;
	isForceClosing = true;
	try {
		previous.close();
	} finally {
		isForceClosing = false;
	}
}

function createEditorWindowWrapper() {
	const previous = mainWindow;
	beginWindowHandoff();
	let created: BrowserWindow | null = null;
	try {
		created = createEditorWindow();
	} catch (error) {
		console.error("[wuyou] 打开编辑器窗口失败，退回录制条而不是让程序退出", error);
	}
	// 绝不能「一个窗口都没有」：那会让 window-all-closed 把程序关掉，用户看到的就是界面凭空消失。
	mainWindow = created && !created.isDestroyed() ? created : createHudOverlayWindow();
	editorHasUnsavedChanges = false;

	mainWindow.on("close", (event) => {
		if (isForceClosing || !editorHasUnsavedChanges || isCloseConfirmInFlight) return;

		event.preventDefault();
		isCloseConfirmInFlight = true;

		const windowToClose = mainWindow;
		if (!windowToClose || windowToClose.isDestroyed()) return;

		// Ask renderer to show the in-app close dialog.
		windowToClose.webContents.send("request-close-confirm");

		ipcMain.once("close-confirm-response", (event, choice: "save" | "discard" | "cancel") => {
			if (event.sender.id !== windowToClose?.webContents.id) return;
			isCloseConfirmInFlight = false;
			if (!windowToClose || windowToClose.isDestroyed()) return;

			if (choice === "save") {
				// Save first, then close when the renderer reports done.
				windowToClose.webContents.send("request-save-before-close");
				ipcMain.once("save-before-close-done", (event, shouldClose: boolean) => {
					if (event.sender.id !== windowToClose?.webContents.id) return;
					if (!shouldClose) return;
					forceCloseEditorWindow(windowToClose);
				});
			} else if (choice === "discard") {
				forceCloseEditorWindow(windowToClose);
			}
			// "cancel": flag reset, window stays open
		});
	});

	closePreviousWindow(previous);
}

function createSourceSelectorWindowWrapper() {
	sourceSelectorWindow = createSourceSelectorWindow();
	sourceSelectorWindow.on("closed", () => {
		sourceSelectorWindow = null;
		if (mainWindow && !mainWindow.isDestroyed()) {
			mainWindow.webContents.send("source-selector-closed");
		}
	});
	return sourceSelectorWindow;
}

function createNotesWindowWrapper() {
	{
		notesWindow = createNotesWindow();
		notesWindow.on("closed", () => {
			notesWindow = null;
			if (mainWindow && !mainWindow.isDestroyed()) {
				mainWindow.webContents.send("notes-window-closed");
			}
		});
		return notesWindow;
	}
}

function createCountdownOverlayWindowWrapper() {
	if (countdownOverlayWindow && !countdownOverlayWindow.isDestroyed()) {
		return countdownOverlayWindow;
	}

	countdownOverlayWindow = createCountdownOverlayWindow();
	countdownOverlayWindow.on("closed", () => {
		countdownOverlayWindow = null;
	});
	return countdownOverlayWindow;
}

/**
 * 画笔层是懒建的：没打开过画笔的课，一次也不该多出一扇全屏窗口。
 * 关掉时只是 hide（窗口留着），下次开笔是秒开的。
 */
function createInkOverlayWindowWrapper() {
	if (inkOverlayWindow && !inkOverlayWindow.isDestroyed()) {
		return inkOverlayWindow;
	}
	// 显示器可能在上次之后换过（拔了副屏、改了缩放）：每建一次都按当前的来。
	inkOverlayWindow = createInkOverlayWindow();
	inkOverlayWindow.on("closed", () => {
		inkOverlayWindow = null;
	});
	return inkOverlayWindow;
}

// Closing every window quits the app (tray goes too). The in-app "Return to Recorder"
// button covers the editor-to-HUD round-trip, so closing the last window means "I'm done".
// CLI mode owns its own lifecycle (see electron/cli/cliMain.ts).
if (!cliCommand) {
	app.on("window-all-closed", () => {
		// 登录/退出时的窗口切换是「关了再开」：中间会短暂没有任何窗口，
		// 这时不能当成用户退出，否则登录成功瞬间整个进程就没了（表现为窗口一闪消失）。
		if (authTransition) return;
		// 编辑器与录制条正在交接：这一刻的空窗是过程，不是用户关掉了最后一个窗口。
		if (windowHandoffPending()) {
			console.info("[app] zero windows during a HUD/editor handoff; re-checking in 400ms");
			setTimeout(() => {
				if (authTransition || windowHandoffPending()) return;
				if (BrowserWindow.getAllWindows().length === 0) {
					console.info("[app] the last window closed; quitting");
					app.quit();
				}
			}, 400);
			return;
		}
		// Only when it is what starts the quit: a quit already under way closes every window too.
		if (!sttShutdownPromise) {
			console.info("[app] the last window closed; quitting");
		}
		app.quit();
	});
	// Printed because nothing else is: a renderer or GPU process that dies takes no window
	// with it, and the HUD, being transparent, just vanishes (#1021).
	app.on("render-process-gone", (_event, webContents, details) => {
		console.error(describeRenderProcessGone(webContents.getURL(), details));
	});
	app.on("child-process-gone", (_event, details) => {
		console.error(describeChildProcessGone(details));
	});
	// The countdown overlay hides between takes instead of closing, so it would keep
	// `window-all-closed` from ever firing (#961). Close it with the last other window. Every
	// HUD/editor switch opens the next window before the previous one's `closed` arrives, so
	// this only fires when the user really closed the last one.
	app.on("browser-window-created", (_, win) => {
		win.once("closed", () => {
			const preview = getCameraPreviewWindow();
			if (
				isOnlyLingeringOverlay(BrowserWindow.getAllWindows(), [countdownOverlayWindow, preview])
			) {
				countdownOverlayWindow?.close();
				// destroy(), not close(): the preview turns a close into a hide.
				preview?.destroy();
			}
		});
	});
}

app.on("activate", () => {
	if (cliCommand) return;
	// On macOS, re-open a window when the dock icon is clicked and none are open.
	const hasVisibleWindow = BrowserWindow.getAllWindows().some((window) => {
		if (window.isDestroyed() || !window.isVisible()) {
			return false;
		}

		const url = window.webContents.getURL();
		const isCountdownOverlayWindow = url.includes("windowType=countdown-overlay");
		return !isCountdownOverlayWindow;
	});
	if (!hasVisibleWindow) {
		showMainWindow();
	}
});

let sttShutdownPromise: Promise<void> | null = null;
let sttShutdownFinished = false;

// Electron does not wait for an async event listener. Hold the first quit long
// enough to terminate the long-lived Whisper helper, then re-enter app.quit()
// with a guard so the second before-quit event can proceed normally. Without
// this, a normal Cmd+Q orphaned the helper under launchd with the model and GPU
// resources still resident after every OpenScreen window had gone away.
app.on("before-quit", (event) => {
	// A check started seconds ago must not settle after the app is gone and try to open a
	// dialog on a quitting app. Aborting on the FIRST quit is deliberate even though that
	// quit is deferred below: the user asked to leave, and a check they can re-run from the
	// tray is not worth holding the helper's teardown behind.
	updateCheckAbort?.abort();
	if (sttShutdownFinished) return;
	event.preventDefault();
	if (sttShutdownPromise) return;
	// The one line that tells a quit from a crash in a pasted Terminal log. CLI runs report
	// their own end on their own protocol.
	if (!cliCommand) {
		console.info("[app] quitting");
	}
	sttShutdownPromise = shutdownStt()
		.catch((error) => {
			console.error("[stt] Failed to stop whisper helper during app quit:", error);
		})
		// Chat history is written asynchronously. Flushing after the helper stops also
		// catches a reply that landed meanwhile; a turn still running is not waited for.
		.then(flushChatPersistence)
		.finally(() => {
			sttShutdownFinished = true;
			app.quit();
		});
});

app.on("will-quit", () => {
	unregisterAllGlobalShortcuts();
	mainLogFile.flush();
});

const appReady = !cliCommand && hasSingleInstanceLock ? app.whenReady() : null;

appReady?.then(async () => {
	// 2026-12-31 使用统计心跳：只报设备随机 id / 版本 / 系统，用来统计装机和平均使用时长
	startWuyouAppStats();

	// 2026-12-31 强制更新：等界面先起来再问，避免和登录框抢焦点
	setTimeout(() => {
		void enforceUpdatePolicy();
	}, 12_000).unref?.();

	// Force "regular" activation policy so the Dock icon appears. The HUD overlay
	// (transparent, frameless, skipTaskbar) is the first window, and AppKit would
	// otherwise classify us as an accessory app.
	if (process.platform === "darwin") {
		app.dock?.show();
	}

	session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
		const allowed = [
			"media",
			"audioCapture",
			"microphone",
			"videoCapture",
			"camera",
			"screen",
			"display-capture",
		];
		return allowed.includes(permission);
	});

	session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
		const allowed = [
			"media",
			"audioCapture",
			"microphone",
			"videoCapture",
			"camera",
			"screen",
			"display-capture",
		];
		callback(allowed.includes(permission));
	});

	session.defaultSession.setDisplayMediaRequestHandler(
		(request, callback) => {
			const source = getSelectedDesktopSource();
			// ponytail: diagnostic for the 0-byte screen-recording bug. Log what
			// we're handing to the renderer so we can see if the source is stale
			// or the handler is returning an empty payload.
			console.info(
				`[display-media] videoRequested=${request.videoRequested} ` +
					`audioRequested=${request.audioRequested} ` +
					`source=${source ? `${source.id} (${source.name})` : "(none)"}`,
			);
			if (!request.videoRequested || !source) {
				callback({});
				return;
			}

			callback({
				video: source,
				...(request.audioRequested && process.platform === "win32" ? { audio: "loopback" } : {}),
			});
		},
		{ useSystemPicker: false },
	);

	// ponytail: forward renderer console.warn/error to main-process stdout so
	// recorder diagnostics (which fire in the renderer) show up next to the
	// main-process logs in `npm run dev` output. Without this, the
	// `[recorder:...]` lines from recorderHandle.ts are only visible in
	// DevTools. One-time wire; no per-message cost beyond a single IPC hop.
	const logChannels = ["log", "warn", "error"] as const;
	for (const channel of logChannels) {
		ipcMain.on(`renderer-console-${channel}`, (_event, ...args) => {
			const text = args
				.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg)))
				.join(" ");
			const stream = channel === "error" ? process.stderr : process.stdout;
			stream.write(`[renderer:${channel}] ${text}\n`);
		});
	}

	// No permission is requested at launch. Screen Recording, Accessibility, the microphone
	// and the camera are all gathered in the permissions window (electron/permissions),
	// opened below when recording cannot work yet; the microphone and camera are also
	// requested at the moment a take first uses them.
	registerPermissionsIpc();

	ipcMain.on("hud-overlay-close", () => {
		// 录制条上的 X 曾经=退出整个程序。用户录完一按结束，界面就整片消失、要重新点桌面
		// 快捷方式才回来。刚录完这一小段时间里，X 只当「回工作台」；真要退出走托盘/菜单。
		if (lastTakeEndedAt && Date.now() - lastTakeEndedAt < TAKE_ENDED_EDITOR_GRACE_MS) {
			lastTakeEndedAt = 0;
			createEditorWindowWrapper();
			return;
		}
		app.quit();
	});
	ipcMain.handle("set-locale", (_, locale: string) => {
		setMainLocale(locale);
		setupApplicationMenu();
		updateTrayMenu();
	});

	ipcMain.handle("update-global-shortcut", (_, binding: ShortcutBinding) => {
		const success = registerOpenAppShortcut(binding, showMainWindow);
		return { success };
	});

	ipcMain.handle("is-global-shortcut-available", () => isGlobalShortcutAvailable());

	// The HUD's settings panel shows the running version and, where this copy owns its updates,
	// runs the same check the menu does. Registered here rather than in ipc/handlers.ts because
	// this is where the check and the install channel already live — but inside `appReady`, like
	// every other handler in this file: at module scope they would also be live in the headless
	// CLI boot path and in a losing second instance that is on its way to app.quit().
	ipcMain.handle("get-app-info", () => ({
		version: app.getVersion(),
		canCheckForUpdates: channelAllowsUpdateCheck(),
	}));

	// The FULL veto, permanent and transient, for a caller that can ask again at the moment it
	// needs the answer. `get-app-info` deliberately carries only the permanent half because the
	// HUD reads it once per mount (see 33e19d6e); the editor's app menu has no such excuse — it
	// asks each time it opens, so a stale "yes" cannot outlive the take that invalidated it.
	// Without this, that menu would keep offering a check mid-recording that the handler below
	// then silently refuses.
	ipcMain.handle("can-check-for-updates-now", () => canOfferUpdateCheck());

	// The update button. Pushed as `update-badge-changed`; this is for a window that mounts later.
	ipcMain.handle("get-update-badge", () => updateBadge);
	// Returns at once: whatever follows the click is a native dialog or a quit, owned by this side.
	ipcMain.handle("apply-update", () => {
		runApplyUpdate();
	});

	// The one-time star ask. Decided here, not in the renderer, for the same reason the update
	// check is: the take flag and the install channel live in this file, and a rule enforced in
	// two places is a rule that gets asked two different ways. The renderer learns yes or no —
	// never the counters behind it, which stay on disk and are reported nowhere.
	//
	// Its own store instance: `AppSettingsStore` is a stateless wrapper around one JSON file, so
	// this costs a path string, and the alternative is threading ipc/handlers.ts' instance out
	// through a module that has no other reason to export it.
	const starPromptSettings = new AppSettingsStore(app.getPath("userData"));

	ipcMain.handle("star-prompt:export-finished", () => {
		const { successfulExports, dismissed } = starPromptSettings.recordSuccessfulExport();
		return {
			offer: offersStarPrompt({
				successfulExports,
				dismissed,
				recording: isRecording,
				// Every handler in this file is registered inside `appReady`, which the CLI boot
				// path never reaches, so this is the second lock on a shut door — see the note on
				// `headless` in star-prompt.ts.
				headless: cliCommand !== null,
			}),
			// Drives which links the prompt shows. A Store copy must not be pointed at Releases
			// or at an .exe, so it is offered the repo root and the Store's own review page.
			store: getInstallChannel() === "store",
		};
	});

	// Opening the repo goes through main like the Store link does, so the renderer holds no URL
	// at all and every surface that offers a star opens the same one.
	ipcMain.handle("star-prompt:open-repo", () => {
		runStarOnGithub();
	});

	// Starring and declining are the same answer to this handler: the ask is over either way.
	ipcMain.handle("star-prompt:dismiss", () => {
		starPromptSettings.dismissStarPrompt();
	});

	// The deep link is built in the main process and never crosses the IPC boundary as a string.
	// `open-external-url` allows http/https/mailto only — deliberately, because handing the OS a
	// custom scheme from a renderer that runs with `webSecurity:false` is a launch primitive —
	// and one fixed URL is not a reason to widen that.
	ipcMain.handle("star-prompt:open-store-review", async () => {
		if (getInstallChannel() !== "store") return { success: false };
		await shell.openExternal(storeReviewUrl());
		return { success: true };
	});

	// The editor's app menu opens the SAME About box the native menu and the tray do, rather
	// than rendering its own panel: the version block exists to be pasted into a bug report,
	// and a second React spelling of it is a second thing to keep in step with about.ts.
	//
	// Returns immediately instead of awaiting the box. `check-for-updates` resolves on its
	// verdict because the caller has a spinner to stop; this one has nothing to wait for, and
	// awaiting it would leave the renderer's promise pending for as long as the user leaves
	// the dialog open.
	ipcMain.handle("show-about", () => {
		// macOS asked for its own panel and `configureAboutPanel()` already filled it in.
		// Calling runAboutDialog() here would open a second, differently-shaped box beside the
		// one the app menu's `role: "about"` gives — the exact duplication about.ts:31-33 warns
		// against.
		if (usesNativeAboutPanel(process.platform)) {
			app.showAboutPanel();
			return;
		}
		runAboutDialog();
	});

	// The editor's wordmark menu: the same Save Diagnostics as the tray and the app menu, which
	// the editor has no bar for on Windows and Linux. Not awaited, like About above.
	ipcMain.handle("save-diagnostics", (event) => {
		runSaveDiagnostics(BrowserWindow.fromWebContents(event.sender));
	});

	// Dialogs that leave the screen as dust (the login card's burn/gather transition) need one
	// frozen frame of themselves to scatter. The renderer can't screenshot its own window, so it
	// hands the dialog's client rect over and gets a PNG data URL back. The rect is DIP/CSS px,
	// exactly what getBoundingClientRect reports; capturePage scales it by the display factor.
	ipcMain.handle(
		"capture-rect",
		async (event, rect: { x: number; y: number; width: number; height: number }) => {
			const win = BrowserWindow.fromWebContents(event.sender);
			if (!win || win.isDestroyed()) return "";
			const width = Math.max(1, Math.round(rect.width));
			const height = Math.max(1, Math.round(rect.height));
			try {
				const image = await win.capturePage({
					x: Math.round(rect.x),
					y: Math.round(rect.y),
					width,
					height,
				});
				if (image.isEmpty()) return "";
				return image.toDataURL();
			} catch (error) {
				console.error("[capture-rect] failed", error);
				return "";
			}
		},
	);

	ipcMain.handle("check-for-updates", async () => {
		// The renderer hides the button on a package-manager channel, and while recording. A
		// renderer is not where those rules get to be enforced.
		if (!canOfferUpdateCheck()) return;
		await new Promise<void>((resolve) => {
			checkForUpdates(resolve).catch((error) => {
				console.error("[updates] check failed", error);
				resolve();
			});
		});
	});

	// Deliberately no updater touch here: importing electron-updater costs
	// startup time and the channels that cannot use it must not pay for it at
	// all (see auto-updater.ts getUpdater) — every real update path applies
	// its settings lazily on first use.
	usagePingEnabled = loadUsagePingState(app.getPath("userData")).enabled;
	createTray();
	updateTrayMenu();
	startBackgroundUpdateTimer();
	runUsagePing();
	setInterval(runUsagePing, USAGE_PING_INTERVAL_MS).unref();
	configureAboutPanel();
	setupApplicationMenu();
	await ensureRecordingsDir();

	function switchToHudWrapper() {
		if (isWindowsUpdatePending()) return;
		const previous = mainWindow;
		beginWindowHandoff();
		// 先建录制条，再关编辑器：反过来会有一帧零窗口，window-all-closed 就当成退出了。
		mainWindow = null;
		createWindow();
		if (!mainWindow) mainWindow = createHudOverlayWindow();
		closePreviousWindow(previous);
	}

	const { mcpController, mcpAppChannel } = registerIpcHandlers(
		createEditorWindowWrapper,
		createSourceSelectorWindowWrapper,
		createCountdownOverlayWindowWrapper,
		createNotesWindowWrapper,
		() => mainWindow,
		() => sourceSelectorWindow,
		() => notesWindow,
		() => countdownOverlayWindow,
		(recording: boolean, sourceName: string, preparing = false) => {
			selectedSourceName = sourceName;
			recordingStartPending = recording && preparing;
			const wasRecording = isRecording;
			isRecording = recording && !preparing;
			if (wasRecording && !recording) lastTakeEndedAt = Date.now();
			setDisplaySleepBlocked(recording);
			if (!tray) createTray();
			updateTrayMenu(isRecording);
			// `canOfferUpdateCheck()` now answers "not mid-take" too, and the app/Help menus are
			// built once at startup — without this they keep offering the check during a take.
			setupApplicationMenu();
			if (!recording) {
				showMainWindow();
			}
		},
		switchToHudWrapper,
		() => editorHasUnsavedChanges,
		{ ensure: createInkOverlayWindowWrapper, get: () => inkOverlayWindow },
	);

	// Native STT (whisper.cpp + forced alignment) — single instance per app.
	registerSttIpc(ipcMain);
	// 手机当摄像头：局域网 HTTPS + WebRTC 信令，按需启动（见 electron/phone-link）。
	registerPhoneLinkIpc(ipcMain);
	registerSlidesIpc(ipcMain, RECORDINGS_DIR);

	await loadAndRegisterGlobalShortcut(showMainWindow);

	// --bench=<query>: run the export bench instead of the app. Opens the real
	// editor window (same webPreferences, same preload) pointed at the bench
	// entry, and quits when it reports back. See src/bench/runBench.ts.
	const benchArg = process.argv.find((a) => a.startsWith("--bench="));
	if (benchArg) {
		ipcMain.handle("bench:finished", () => {
			// Let the reply reach the renderer before the process goes away.
			setTimeout(() => app.exit(0), 100);
		});
		const query = Object.fromEntries(new URLSearchParams(benchArg.slice("--bench=".length)));
		mainWindow = createEditorWindow({ ...query, windowType: "bench" });
		return;
	}

	// 3.5.36：先建界面、再提示登录。没登录不再 app.quit()，也不开第二个登录窗口 ——
	// 主窗口照旧建出来，未登录时渲染层在主界面之上弹登录卡（LoginDialog.tsx），
	// 用户点「稍后再说」也能先进界面看看。
	registerWuyouAccountIpc({ restart: () => void restartSessionFlow() });
	registerWuyouLoginIpc({ onLoggedIn: () => syncWuyouCloudLlm(app.getPath("userData")) });
	registerWuyouFeedbackIpc();
	if (await hasValidWuyouSession()) {
		// 已登录：把编辑器的大模型指向本站代理（后台「AI 接口池」统一配置密钥）
		await syncWuyouCloudLlm(app.getPath("userData"));
	}
	createEditorWindowWrapper();
	// Off unless the user turned it on in Settings → AI. Started here rather than
	// in registerIpcHandlers so neither the headless CLI nor a bench run binds it.
	void mcpController.startIfEnabled();
	// 工具失败日志在启动时就建出来：文件在，说明机制跑过；文件不在，说明这一步没跑到——
	// 这本身就是一条可核对的证据，不用再靠猜（2.6.4）。
	ensureToolErrorLog();
	// Always on, unlike the in-app server: `openscreen mcp` forwards its document calls here
	// so the app stays the one writer of its projects (app-channel.ts). Without it, that
	// server works on the files and refuses the project the editor holds.
	serveAppChannel({ userDataDir: app.getPath("userData"), ...mcpAppChannel })
		.then((channel) => app.once("will-quit", () => channel.close()))
		.catch((error) => console.warn("[mcp] could not open the channel for openscreen mcp:", error));
	void showPermissionsWindowIfNeeded().catch((error) =>
		console.warn("[permissions] could not read the permissions at launch:", error),
	);
});
