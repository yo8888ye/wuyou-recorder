import {
	ChevronDown,
	CircleArrowDown,
	Download,
	FolderOpen,
	FolderPlus,
	HardDrive,
	Info,
	Keyboard,
	Languages,
	LifeBuoy,
	MessageSquarePlus,
	Moon,
	Redo2,
	RefreshCw,
	Save,
	Smartphone,
	Sun,
	Undo2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import logoMark from "@/assets/openscreen-mark.png";
import { Tooltip } from "@/components/ui/tooltip";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { useShortcuts } from "@/contexts/ShortcutsContext";
import { useTheme } from "@/hooks/useTheme";
import { useUpdateBadge } from "@/hooks/useUpdateBadge";
import { getAvailableLocales, getLocaleName } from "@/i18n/loader";
import { getBrandLogo, loadBrandLogo, subscribeBrandLogo } from "@/lib/brandLogo";
import { cachedLogoInvert, measureLogoInvert } from "@/lib/logoContrast";
import { moveMenuFocus } from "@/lib/menuKeyboard";
import { formatFirstFixedBinding } from "@/lib/shortcuts";
import { StylePresetsMenu } from "../StylePresetsMenu";
import styles from "./EditorShellV4.module.css";
import { FEEDBACK_REQUEST_EVENT } from "./FeedbackDialog";
import { ACCOUNT_CHANGED_EVENT, LOGIN_REQUEST_EVENT } from "./LoginDialog";

export type EditorMode = "media" | "edit" | "rec";

export interface TopBarActions {
	openProject: () => void;
	manageRecordings: () => void;
	newProject: () => void;
	save: () => void;
	export: () => void;
	openSettings: () => void;
	renameProject: (title: string) => void;
	openProviderSettings: () => void;
	showAbout: () => void;
	checkForUpdates: () => void;
	undo: () => void;
	redo: () => void;
}

interface EditorTopBarProps {
	mode: EditorMode;
	onModeChange: (mode: EditorMode) => void;
	projectTitle: string | null;
	dirty: boolean;
	canExport: boolean;
	canUndo: boolean;
	canRedo: boolean;
	actions: TopBarActions;
	/** 手机当摄像头：设备归设备，模式归模式。它落在右上角动作簇里的一枚胶囊上，
	 *  带状态点（灰没连 / 蓝正在连 / 绿连上 / 红断线），点开是面板而不是切模式。 */
	phoneLinkOpen?: boolean;
	onTogglePhoneLink?: () => void;
	/** 由 usePhoneLink 的四态压成胶囊配色：waiting → connecting，error → offline。 */
	phoneState?: "idle" | "connecting" | "online" | "offline";
	/** 录制中且画面在手机上：胶囊转橙并写「手机录制中」。 */
	phoneRecording?: boolean;
}

/** The update button's click. The main process answers at once; the dialogs or the restart that
 *  follow are its own. */
function requestUpdate() {
	return window.electronAPI?.applyUpdate?.();
}

const MODES: Array<{ id: EditorMode; labelKey: string }> = [
	{ id: "media", labelKey: "topbar.modes.media" },
	{ id: "edit", labelKey: "topbar.modes.edit" },
	{ id: "rec", labelKey: "topbar.modes.rec" },
];

export function EditorTopBar({
	mode,
	onModeChange,
	projectTitle,
	dirty,
	canExport,
	canUndo,
	canRedo,
	actions,
	phoneLinkOpen = false,
	onTogglePhoneLink,
	phoneState = "idle",
	phoneRecording = false,
}: EditorTopBarProps) {
	const t = useScopedT("editor");
	const tShortcuts = useScopedT("shortcuts");
	const tCommon = useScopedT("common");
	const { isMac } = useShortcuts();
	const savedLabel = dirty ? t("topbar.unsaved") : t("topbar.saved");
	const updateBadge = useUpdateBadge();
	// 点「更新」到系统对话框之间有一段空窗（per-machine 安装还要过一次 UAC），此前这一段
	// 屏幕上看不到任何反应，像点了个死按钮。这里先给一句应用内的确认。
	const [updateBusy, setUpdateBusy] = useState(false);
	const installUpdate = () => {
		if (updateBusy) return;
		setUpdateBusy(true);
		toast.info("正在准备更新", {
			id: "app-update-start",
			description: "马上会弹出系统提示，请点「是」允许安装；装好后程序会自动重启。",
			duration: 8000,
		});
		void requestUpdate()
			?.catch(() => {
				toast.error("更新没能启动，请稍后再试一次");
			})
			.finally(() => setUpdateBusy(false));
	};

	// The AI agent panel (and its left-hand toggle) is gone: the bar opens on the
	// brand now, so no fixed-width lead slot is reserved for a control that no
	// longer exists in any mode.
	return (
		<header className={styles.topbar}>
			<AppMenu actions={actions} />
			{/* 顺序照设计稿：标 / 模式 / 作品名 /（留白）/ 动作簇。
			    模式是工作区，落在标右边；手机这类设备不进模式条，去右上角动作簇。 */}
			<div className={styles.modeSwitch} role="tablist" aria-label={t("topbar.editorMode")}>
				{MODES.map((m) => (
					<button
						key={m.id}
						type="button"
						role="tab"
						aria-selected={mode === m.id}
						// Feeds the hidden bold copy that reserves the selected width — see
						// .modeSwitch button::before.
						data-label={t(m.labelKey)}
						onClick={() => onModeChange(m.id)}
					>
						<span className={styles.modeLabel}>{t(m.labelKey)}</span>
					</button>
				))}
			</div>
			<span className={styles.sep} aria-hidden />
			<span className={styles.projectSlot}>
				<ProjectNameField title={projectTitle} onRename={actions.renameProject} />
				{/* The saved state, as one dot right after the name it is about. Mounted with no
				    project too, hidden, so loading one moves nothing. Save itself is in the
				    OpenScreen menu, and on Ctrl+S. */}
				<Tooltip content={savedLabel} open={!projectTitle ? false : undefined}>
					<span className={styles.saveDot} data-dirty={dirty} data-hidden={!projectTitle}>
						<span className="sr-only">{savedLabel}</span>
					</span>
				</Tooltip>
			</span>
			<span className={styles.topbarSpring} aria-hidden />

			{/* A preset is the whole look the right panel's panes edit — Composition, camera,
			    cursor — so its entry sits in the bar, reachable from every pane and mode,
			    rather than in any one pane's header. */}
			{/* Always mounted, disabled when there is nothing to step to: the bar keeps its width
			    and the pair reads as the history it is. Same handlers as Ctrl+Z / Ctrl+Shift+Z. */}
			{/* `aria-disabled`, not `disabled`: a natively disabled button takes no pointer events,
			    so the tooltip could never open on it. The click does nothing while it is set. */}
			<Tooltip
				content={tShortcuts("fixedActions.undo")}
				shortcut={formatFirstFixedBinding("undo", isMac)}
			>
				<button
					type="button"
					className={styles.iconBtn}
					aria-label={tShortcuts("fixedActions.undo")}
					aria-disabled={!canUndo || undefined}
					onClick={canUndo ? actions.undo : undefined}
				>
					<Undo2 size={16} />
				</button>
			</Tooltip>
			<Tooltip
				content={tShortcuts("fixedActions.redo")}
				shortcut={formatFirstFixedBinding("redo", isMac)}
			>
				<button
					type="button"
					className={styles.iconBtn}
					aria-label={tShortcuts("fixedActions.redo")}
					aria-disabled={!canRedo || undefined}
					onClick={canRedo ? actions.redo : undefined}
				>
					<Redo2 size={16} />
				</button>
			</Tooltip>
			<StylePresetsMenu />
			{/* 设备胶囊：手机是输入源，不是第四个工作区。状态点常驻，点开是面板。 */}
			<Tooltip content="手机当摄像头：点开连接、看状态">
				<button
					type="button"
					className={styles.phoneCapsule}
					data-state={phoneState}
					data-open={phoneLinkOpen}
					data-recording={phoneRecording || undefined}
					aria-label="手机当摄像头"
					aria-expanded={phoneLinkOpen}
					aria-haspopup="dialog"
					onClick={onTogglePhoneLink}
				>
					<span className={styles.phoneDot} aria-hidden />
					<Smartphone size={13} />
					<span className={styles.phoneCapsuleLabel}>
						{phoneRecording
							? "手机录制中"
							: phoneState === "connecting"
								? "连接中"
								: phoneState === "offline"
									? "已断开"
									: "手机"}
					</span>
				</button>
			</Tooltip>
			{updateBadge ? (
				<Tooltip content={tCommon("actions.updateTo", { version: updateBadge.version })}>
					<button
						type="button"
						className={styles.updateBtn}
						aria-label={tCommon("actions.updateTo", { version: updateBadge.version })}
						onClick={installUpdate}
						disabled={updateBusy}
					>
						<CircleArrowDown size={15} />
						<span className={styles.updateLabel}>
							{updateBusy ? "准备更新…" : tCommon("actions.update")}
						</span>
					</button>
				</Tooltip>
			) : null}
			<button
				type="button"
				className={styles.exportBtn}
				aria-label={t("topbar.export")}
				onClick={actions.export}
				disabled={!canExport}
			>
				<Download size={15} />
				<span className={styles.exportLabel}>{t("topbar.export")}</span>
			</button>
			<AccountMenu />
		</header>
	);
}

function ProjectNameField({
	title,
	onRename,
}: {
	title: string | null;
	onRename: (title: string) => void;
}) {
	const t = useScopedT("editor");
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(title ?? "");

	const startEditing = () => {
		setDraft(title ?? "");
		setEditing(true);
	};

	const commit = () => {
		setEditing(false);
		const next = draft.trim();
		if (next) onRename(next);
	};

	if (editing) {
		return (
			<input
				className={styles.projectNameInput}
				autoFocus
				value={draft}
				onFocus={(e) => e.currentTarget.select()}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={commit}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						commit();
					} else if (e.key === "Escape") {
						setEditing(false);
					}
				}}
			/>
		);
	}

	return (
		<button
			type="button"
			className={`${styles.ghostBtn} ${styles.projectNameBtn}`}
			aria-label={t("topbar.renameProject")}
			// The label is truncated to keep the slot fixed, so the full name has to
			// stay reachable on hover.
			title={title ?? undefined}
			disabled={!title}
			onClick={startEditing}
		>
			<span className={styles.projectNameLabel}>{title ?? t("topbar.noProject")}</span>
		</button>
	);
}

/** The brand doubles as the application menu.
 *
 *  Windows and Linux have no visible menu bar to put About, the update check and Save
 *  Diagnostics in: this bar
 *  IS the titlebar (createEditorWindow passes titleBarStyle:"hidden"), and the native menu is
 *  behind setAutoHideMenuBar(true) — so those items were reachable only from the tray, or
 *  by holding Alt, which is to say not reachable. Hanging them off the wordmark is what Figma,
 *  Linear and Slack do under the same constraint.
 *
 *  It costs the bar no width, which is the reason it is the wordmark and not a new button:
 *  .modeSwitch is the only flex-shrink:1 element in the topbar, so any control added here is
 *  paid for out of the mode labels, in the most verbose of 13 locales, at the 800px minimum
 *  window width.
 *
 *  No row invents a label. Each one reuses the key of the thing it opens: `common.actions.*`
 *  for the rows electron/main.ts also builds native menu items from (About, Check for
 *  Updates, Save Diagnostics), and the dialog's own title key for the rows that open a dialog (`shortcuts.title`,
 *  `editor.providerSettings.title`). That is what stops this menu from drifting away from the
 *  native menu on one side and from what its rows actually open on the other — and it is why
 *  this component adds no translation work. */
/** Shared by the mount seed and the per-open refresh below. A rejection — no preload, browser
 *  mode — resolves to "no", which hides the item rather than shipping a button whose click the
 *  main process would refuse without saying so. */
async function readUpdateVeto(cancelled: () => boolean, apply: (allowed: boolean) => void) {
	try {
		const allowed = await window.electronAPI?.canCheckForUpdatesNow?.();
		if (!cancelled()) apply(allowed === true);
	} catch {
		if (!cancelled()) apply(false);
	}
}

function AppMenu({ actions }: { actions: TopBarActions }) {
	const tCommon = useScopedT("common");
	const tEditor = useScopedT("editor");
	const tShortcuts = useScopedT("shortcuts");
	const { theme, toggle: toggleTheme } = useTheme();
	const { locale, setLocale } = useI18n();
	const [open, setOpen] = useState(false);
	// The language list unfolds inside the menu rather than in a second popover: the menu is
	// anchored inline for the no-drag reason above, and a nested surface would need the same.
	const [languagesOpen, setLanguagesOpen] = useState(false);
	const [version, setVersion] = useState<string | null>(null);
	const [canUpdate, setCanUpdate] = useState(false);
	const ref = useRef<HTMLDivElement | null>(null);
	const menuRef = useRef<HTMLDivElement | null>(null);
	const triggerRef = useRef<HTMLButtonElement | null>(null);

	// 站点 LOGO 以后台设置为准，拉不到时用内置标
	const [mark, setMark] = useState<string>(getBrandLogo());
	useEffect(() => {
		const off = subscribeBrandLogo(setMark);
		loadBrandLogo();
		return off;
	}, []);

	// 顶栏是深蓝底：标本身够暗就反白成纯白剪影（src/lib/logoContrast.ts 判亮度）。
	const resolvedMark = mark || logoMark;
	const [invertMark, setInvertMark] = useState<boolean>(
		() => cachedLogoInvert(resolvedMark) ?? false,
	);
	useEffect(() => {
		let alive = true;
		const known = cachedLogoInvert(resolvedMark);
		if (known !== undefined) {
			setInvertMark(known);
			return;
		}
		void measureLogoInvert(resolvedMark).then((v) => {
			if (alive) setInvertMark(v);
		});
		return () => {
			alive = false;
		};
	}, [resolvedMark]);

	// At mount: the version, which never changes while the process lives, and a first read of
	// the update veto so the item does not pop in a frame late on the first open and shove the
	// row under the pointer.
	useEffect(() => {
		let cancelled = false;
		window.electronAPI
			?.getAppInfo?.()
			.then((info) => {
				if (!cancelled) setVersion(info.version);
			})
			.catch(() => {
				// Leaves the version off the About row. The row itself still works, and the tray
				// and native menu still reach the same box, so there is nothing to report.
			});
		void readUpdateVeto(() => cancelled, setCanUpdate);
		return () => {
			cancelled = true;
		};
	}, []);

	// And again on every open, unlike the version: this answer includes the transient veto —
	// no update check mid-take — so the seed above goes stale the moment a recording starts.
	// A cached "yes" would offer a check that the main process then silently refuses.
	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		void readUpdateVeto(() => cancelled, setCanUpdate);
		return () => {
			cancelled = true;
		};
	}, [open]);

	useEffect(() => {
		if (!open) setLanguagesOpen(false);
	}, [open]);

	useEffect(() => {
		if (!open) return;
		const onDocMouseDown = (e: MouseEvent) => {
			if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
		};
		// On the document, as the dialogs do (Modals.tsx), not on the menu: a press on the menu's
		// padding or a separator drops focus to <body>, where a listener on the menu never hears
		// the key (#1015). Escape hands focus back to the trigger, and goes no further, so nothing
		// else bound to it acts on the same press.
		const onDocKeyDown = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			e.stopPropagation();
			setOpen(false);
			triggerRef.current?.focus();
		};
		document.addEventListener("mousedown", onDocMouseDown);
		document.addEventListener("keydown", onDocKeyDown);
		return () => {
			document.removeEventListener("mousedown", onDocMouseDown);
			document.removeEventListener("keydown", onDocKeyDown);
		};
	}, [open]);

	// Focus the first item as the menu appears, so it is operable from the keyboard without a
	// Tab through the whole bar first.
	useEffect(() => {
		if (!open) return;
		menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
	}, [open]);

	const run = (action: () => void) => () => {
		// Unlike Escape, a click does not hand focus back to the trigger: the pointer user did not
		// come from there, and a focus ring appearing under the cursor reads as a bug.
		setOpen(false);
		action();
	};

	return (
		<div ref={ref} className={styles.appMenuAnchor}>
			<button
				ref={triggerRef}
				type="button"
				className={`${styles.brand} ${styles.brandBtn}`}
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label="无忧录课"
				onClick={() => setOpen((v) => !v)}
			>
				{/* Decorative: the wordmark beside it already names the app — and, being the
				    button's only text, is also its accessible name. */}
				<img
					src={resolvedMark}
					alt=""
					draggable={false}
					className={invertMark ? styles.brandMarkOnDark : undefined}
				/>
				<span className={styles.name}>无忧录课</span>
				<ChevronDown size={13} className={styles.brandChevron} aria-hidden />
			</button>
			{open ? (
				<div ref={menuRef} className={styles.appMenu} role="menu" onKeyDown={moveMenuFocus}>
					{/* The file actions that used to be three icons in the bar. Their labels are the
					    keys those icons carried as tooltips; Ctrl+N / Ctrl+O / Ctrl+S still reach them
					    through the native menu's accelerators. */}
					<button
						type="button"
						role="menuitem"
						className={styles.appMenuRow}
						onClick={run(actions.newProject)}
					>
						<FolderPlus size={15} />
						{tEditor("topbar.newProject")}
					</button>
					<button
						type="button"
						role="menuitem"
						className={styles.appMenuRow}
						onClick={run(actions.openProject)}
					>
						<FolderOpen size={15} />
						{tEditor("topbar.openProject")}
					</button>
					<button
						type="button"
						role="menuitem"
						className={styles.appMenuRow}
						onClick={run(actions.manageRecordings)}
					>
						<HardDrive size={15} />
						{tEditor("recordingsDialog.title")}
					</button>
					<button
						type="button"
						role="menuitem"
						className={styles.appMenuRow}
						onClick={run(actions.save)}
					>
						<Save size={15} />
						{tEditor("topbar.saveProject")}
					</button>
					<div className={styles.appMenuSep} aria-hidden />
					<button
						type="button"
						role="menuitem"
						className={styles.appMenuRow}
						onClick={run(actions.openSettings)}
					>
						<Keyboard size={15} />
						{tShortcuts("title")}
					</button>
					{/* The model-provider entry used to sit here. The AI panel is gone from the
					    editor (2.8.4) and its settings row went with it (2.8.5); the provider
					    dialog and its whole implementation stay in the repo behind the
					    `openProviderSettings` action, so this row can come back unchanged. */}
					<button
						type="button"
						role="menuitem"
						className={styles.appMenuRow}
						onClick={run(toggleTheme)}
					>
						{theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
						{theme === "dark"
							? tEditor("topbar.switchToLightTheme")
							: tEditor("topbar.switchToDarkTheme")}
					</button>
					<button
						type="button"
						role="menuitem"
						className={styles.appMenuRow}
						aria-expanded={languagesOpen}
						onClick={() => setLanguagesOpen((v) => !v)}
					>
						<Languages size={15} />
						{tEditor("topbar.changeLanguage")}
						<span className={styles.appMenuVersion}>{getLocaleName(locale)}</span>
						<ChevronDown size={14} className={styles.appMenuChevron} aria-hidden />
					</button>
					{languagesOpen ? (
						<div
							className={styles.appMenuSub}
							role="group"
							aria-label={tEditor("topbar.changeLanguage")}
						>
							{getAvailableLocales().map((code) => (
								<button
									key={code}
									type="button"
									role="menuitemradio"
									aria-checked={code === locale}
									className={styles.appMenuRow}
									onClick={run(() => setLocale(code))}
								>
									{getLocaleName(code)}
								</button>
							))}
						</div>
					) : null}
					<div className={styles.appMenuSep} aria-hidden />
					{/* Only the PERMANENT half of the veto is applied here. A Store/Flathub/Snap/Nix
					    copy never offers the check at all; the transient half — not during a take —
					    stays with the main process, which re-checks it on the IPC, because this
					    window is not the one that knows a recording is running. */}
					{canUpdate ? (
						<button
							type="button"
							role="menuitem"
							className={styles.appMenuRow}
							onClick={run(actions.checkForUpdates)}
						>
							<RefreshCw size={15} />
							{tCommon("actions.checkForUpdates")}
						</button>
					) : null}
					<button
						type="button"
						role="menuitem"
						className={styles.appMenuRow}
						onClick={run(actions.showAbout)}
					>
						<Info size={15} />
						{tCommon("actions.about")}
						{version ? <span className={styles.appMenuVersion}>{version}</span> : null}
					</button>
					<button
						type="button"
						role="menuitem"
						className={styles.appMenuRow}
						onClick={run(() => window.dispatchEvent(new Event(FEEDBACK_REQUEST_EVENT)))}
					>
						<MessageSquarePlus size={15} />
						问题反馈
					</button>
					<button
						type="button"
						role="menuitem"
						className={styles.appMenuRow}
						onClick={run(() => {
							void window.electronAPI
								?.saveDiagnostics?.()
								.catch((err) => console.warn("[diagnostics] could not save:", err));
						})}
					>
						<LifeBuoy size={15} />
						{tCommon("actions.saveDiagnostics")}
					</button>
				</div>
			) : null}
		</div>
	);
}

/**
 * 顶栏右上角的账号头像：点开才显示昵称 / 会员等级 / 剩余天数 / 到期日，
 * 附「充值续费」与「退出登录」。账号信息的唯一入口，菜单里不再重复一份。
 */
function AccountMenu() {
	const [account, setAccount] = useState<{
		loggedIn: boolean;
		email?: string;
		nickname?: string;
		level?: string;
		daysLeft?: number | null;
		expiresAt?: string;
	} | null>(null);
	const [open, setOpen] = useState(false);
	const anchorRef = useRef<HTMLDivElement | null>(null);

	const load = () => {
		window.electronAPI
			?.wuyouAccount?.()
			.then((a) => setAccount({ ...a, loggedIn: !!a.loggedIn }))
			.catch(() => {});
	};
	useEffect(load, []);
	// 登录卡登录成功后刷新头像与会员信息（退出登录仍走主进程重启，不需要这里处理）
	useEffect(() => {
		const onChange = () => load();
		window.addEventListener(ACCOUNT_CHANGED_EVENT, onChange);
		return () => window.removeEventListener(ACCOUNT_CHANGED_EVENT, onChange);
	}, []);

	useEffect(() => {
		if (!open) return;
		const onDown = (e: MouseEvent) => {
			if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) setOpen(false);
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setOpen(false);
		};
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onDown);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	const loggedIn = account?.loggedIn !== false;
	const name = loggedIn ? account?.nickname || account?.email || "已登录" : "未登录";
	const letter = loggedIn ? (name.trim()[0] ?? "无").toUpperCase() : "?";
	const isMember = (account?.level ?? "").length > 0;

	return (
		<div ref={anchorRef} className={styles.accountAnchor}>
			<Tooltip content="账号">
				<button
					type="button"
					className={styles.accountBtn}
					aria-haspopup="menu"
					aria-expanded={open}
					aria-label={"账号：" + name}
					onClick={() => {
						load();
						if (!loggedIn) {
							window.dispatchEvent(new Event(LOGIN_REQUEST_EVENT));
							return;
						}
						setOpen((v) => !v);
					}}
				>
					<span className={styles.accountAvatar}>{letter}</span>
				</button>
			</Tooltip>
			{open ? (
				<div className={styles.accountPop} role="menu">
					<div className={styles.accountHead}>
						<span className={styles.accountBig}>{letter}</span>
						<div style={{ minWidth: 0 }}>
							<div className={styles.accountName}>{name}</div>
							<div className={styles.accountSub}>{account?.email ?? ""}</div>
						</div>
						<span className={styles.accountBadge}>{isMember ? account?.level : "未开通"}</span>
					</div>
					<div className={styles.accountRows}>
						<div className={styles.accountCell}>
							<b>
								{typeof account?.daysLeft === "number" && account.daysLeft > 0
									? account.daysLeft
									: 0}
							</b>
							<span>剩余天数</span>
						</div>
						<div className={styles.accountCell}>
							<b style={{ fontSize: 13, paddingTop: 4 }}>
								{account?.expiresAt ? String(account.expiresAt).slice(0, 10) : "—"}
							</b>
							<span>到期日</span>
						</div>
					</div>
					<div className={styles.accountActions}>
						{loggedIn ? (
							<button
								type="button"
								className={styles.accountPrimary}
								onClick={() => {
									setOpen(false);
									void window.electronAPI?.wuyouOpenMember?.();
								}}
							>
								充值 / 续费
							</button>
						) : (
							<button
								type="button"
								className={styles.accountPrimary}
								onClick={() => {
									setOpen(false);
									window.dispatchEvent(new Event(LOGIN_REQUEST_EVENT));
								}}
							>
								登录
							</button>
						)}
						{loggedIn ? (
							<button
								type="button"
								className={styles.accountGhost}
								onClick={() => {
									setOpen(false);
									void window.electronAPI?.wuyouLogout?.();
								}}
							>
								退出登录
							</button>
						) : (
							<button
								type="button"
								className={styles.accountGhost}
								onClick={() => {
									setOpen(false);
									void window.electronAPI?.wuyouOpenMember?.();
								}}
							>
								去网页端注册
							</button>
						)}
					</div>
				</div>
			) : null}
		</div>
	);
}
