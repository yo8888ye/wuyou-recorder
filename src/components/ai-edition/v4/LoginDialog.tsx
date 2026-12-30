import type { CSSProperties } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "./LoginDialog.module.css";
import { LOGIN_SCENES } from "./LoginScenes";
import { useAshDismiss } from "./useAshDismiss";

/* 主界面之上的登录卡。
 *
 * 3.5.36：登录不再单独开一个窗口。软件先把编辑器界面打开，没登录时在这张卡上提示；
 * 点「稍后再说」也能先进界面。登录成功由主进程写会话、同步本站「AI 接口池」配置，
 * 这里只负责关卡片、通知顶栏刷新账号信息。
 *
 * 3.5.38：卡片重做视觉 —— 左栏从深蓝改成浅蓝品牌栏，遮罩由压暗改成淡纱；
 * 密码的显示/隐藏换成框内眼睛图标；补「记住账号」（只记邮箱，不存密码）与网页端注册入口。
 *
 * 两件事走 window 事件，避免为了一张卡把状态提到 shell 里：
 *   wuyou:login-request   顶栏「登录」按钮要求打开卡片
 *   wuyou:account-changed 登录成功后刷新账号信息（退出登录仍走主进程重启） */
export const LOGIN_REQUEST_EVENT = "wuyou:login-request";
export const ACCOUNT_CHANGED_EVENT = "wuyou:account-changed";

const REGISTER_URL = "https://117.72.113.2/register";
const REMEMBER_EMAIL_KEY = "wuyou:remember-email";

function IconClose() {
	return (
		<svg width="14" height="14" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
			<path d="M204.24 68.24a8 8 0 0 0-11.32-11.32L128 122.69 63.08 57.76a8 8 0 1 0-11.32 11.32l64.93 64.92-64.93 64.92a8 8 0 0 0 11.32 11.32L128 145.31l64.92 64.93A8 8 0 0 0 204.24 198.92L139.31 134z" />
		</svg>
	);
}

function IconEye({ open }: { open: boolean }) {
	return open ? (
		<svg width="17" height="17" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
			<path d="M128 48c-35 0-66 13-91 38-9 9-16 18-21 27a9 9 0 0 0 0 9c5 9 12 18 21 27 25 25 56 38 91 38s66-13 91-38c9-9 16-18 21-27a9 9 0 0 0 0-9c-5-9-12-18-21-27C194 61 163 48 128 48zm0 128a48 48 0 1 1 48-48 48 48 0 0 1-48 48zm0-80a32 32 0 1 0 32 32 32 32 0 0 0-32-32zm0 48a16 16 0 1 1 16-16 16 16 0 0 1-16 16z" />
		</svg>
	) : (
		<svg width="17" height="17" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
			<path d="M53 42a8 8 0 0 0-11 11l33 33c-15 10-27 24-35 38a9 9 0 0 0 0 9c5 9 12 18 21 27 25 25 56 38 91 38 24 0 46-6 65-17l26 26a8 8 0 0 0 11-11zm75 166c-31 0-58-11-80-33a134 134 0 0 1-23-31 131 131 0 0 1 24-32l22 22v5a48 48 0 0 0 60 60l24 24a133 133 0 0 1-47 9zm0-128c31 0 58 11 80 33a134 134 0 0 1 23 31 108 108 0 0 1-17 24l12 12a152 152 0 0 0 25-33 9 9 0 0 0 0-9c-5-9-12-18-21-27C194 61 163 48 128 48a131 131 0 0 0-38 6l19 19a140 140 0 0 1 19-1z" />
		</svg>
	);
}

function IconInfo() {
	return (
		<svg width="13" height="13" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
			<path d="M128 24a104 104 0 1 0 104 104A104.11 104.11 0 0 0 128 24zm0 192a88 88 0 1 1 88-88 88.11 88.11 0 0 1-88 88zm-8-120v48a8 8 0 0 0 16 0V96a8 8 0 0 0-16 0zm8 88a12 12 0 1 1 12-12 12 12 0 0 1-12 12z" />
		</svg>
	);
}

/* ---------- 三方扫码（与网页端登录页一致：微信 / 支付宝 / 抖音） ----------
 * 网页端的二维码目前是示意图形（后端未接开放平台），这里同步同一套交互与文案：
 * 选平台 → 弹二维码 → 点「模拟扫码完成」→ 绑定本站账号（邮箱 + 密码）→ 登录。
 * 绑定关系只记在本机，用于在按钮上显示已绑定，不冒充真实 OAuth。 */
type Provider = "wechat" | "alipay" | "douyin";

const PROVIDERS: Record<Provider, { name: string; color: string; seed: number }> = {
	wechat: { name: "微信", color: "#07C160", seed: 7 },
	alipay: { name: "支付宝", color: "#1677FF", seed: 23 },
	douyin: { name: "抖音", color: "#161823", seed: 41 },
};
const PROVIDER_ORDER: Provider[] = ["wechat", "alipay", "douyin"];
const BIND_KEY = "wuyou:oauth-bind";

function loadBinds(): Partial<Record<Provider, string>> {
	try {
		const raw = window.localStorage.getItem(BIND_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as Partial<Record<Provider, string>>;
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

function saveBind(provider: Provider, mail: string) {
	try {
		const cur = loadBinds();
		cur[provider] = mail;
		window.localStorage.setItem(BIND_KEY, JSON.stringify(cur));
	} catch {
		/* 记不住绑定也不影响这次登录 */
	}
}

function ProviderGlyph({ provider }: { provider: Provider }) {
	if (provider === "wechat") {
		return (
			<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
				<path d="M9.4 4C5.7 4 2.7 6.5 2.7 9.6c0 1.8.9 3.3 2.4 4.4l-.6 2 2.2-1.1c.6.2 1.3.3 2 .3a6 6 0 0 1-.3-1.4c0-3 2.9-5.4 6.5-5.4a7 7 0 0 1 .6 0C15 5.6 12.5 4 9.4 4z" />
				<path
					d="M22 13.7c0-2.6-2.5-4.6-5.5-4.6s-5.5 2-5.5 4.6 2.5 4.6 5.5 4.6c.6 0 1.2-.1 1.7-.3l1.9.9-.5-1.7c1.4-.9 2.4-2.2 2.4-3.5z"
					opacity=".86"
				/>
			</svg>
		);
	}
	if (provider === "douyin") {
		return (
			<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
				<path d="M16.6 3h-2.5v11.2a2.6 2.6 0 1 1-2.1-2.6v-2.6a5.2 5.2 0 1 0 4.6 5.2V8.4a6.4 6.4 0 0 0 3.4 1.1V6.9A3.9 3.9 0 0 1 16.6 3z" />
			</svg>
		);
	}
	return (
		<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
			<text x="12" y="17" textAnchor="middle" fontSize="17" fontWeight="700" fontFamily="inherit">
				支
			</text>
		</svg>
	);
}

/** 示意二维码：按平台固定种子生成稳定点阵，四角三个定位块，中间换成平台色圆标 */
function QrArt({ provider }: { provider: Provider }) {
	const n = 25;
	const cell = 5.2;
	const pad = 9.4;
	const meta = PROVIDERS[provider];
	const cells: boolean[] = [];
	let seed = meta.seed * 2654435761;
	for (let i = 0; i < n * n; i += 1) {
		seed = (seed * 1103515245 + 12345) % 2147483648;
		cells.push((seed >>> 9) % 100 < 47);
	}
	const inFinder = (x: number, y: number) =>
		(x < 8 && y < 8) ||
		(x >= n - 8 && y < 8) ||
		(x < 8 && y >= n - 8) ||
		(x >= 9 && x <= 15 && y >= 9 && y <= 15);
	const finders: Array<[number, number]> = [
		[0, 0],
		[n - 7, 0],
		[0, n - 7],
	];
	return (
		<svg viewBox="0 0 148 148" width="148" height="148" role="img" aria-label="示意二维码">
			<rect width="148" height="148" rx="12" fill="#fff" />
			{cells.map((on, i) => {
				if (!on) return null;
				const x = i % n;
				const y = Math.floor(i / n);
				if (inFinder(x, y)) return null;
				return (
					<rect
						key={i}
						x={pad + x * cell}
						y={pad + y * cell}
						width={cell}
						height={cell}
						rx={1.1}
						fill="#1b2a4a"
						opacity={0.8}
					/>
				);
			})}
			{finders.map(([fx, fy]) => (
				<g key={`${fx}-${fy}`}>
					<rect
						x={pad + fx * cell + 1}
						y={pad + fy * cell + 1}
						width={cell * 7 - 2}
						height={cell * 7 - 2}
						rx={4}
						fill="#fff"
						stroke="#1b2a4a"
						strokeWidth={cell - 1.2}
						opacity={0.8}
					/>
					<rect
						x={pad + (fx + 2) * cell}
						y={pad + (fy + 2) * cell}
						width={cell * 3}
						height={cell * 3}
						rx={3}
						fill="#1b2a4a"
						opacity={0.8}
					/>
				</g>
			))}
			<circle cx={74} cy={74} r={14} fill="#fff" />
			<circle cx={74} cy={74} r={11.5} fill={meta.color} />
			<svg x={65} y={65} width={18} height={18} viewBox="0 0 24 24" fill="#fff" aria-hidden="true">
				{provider === "alipay" ? (
					<text x="12" y="17" textAnchor="middle" fontSize="16" fontWeight="700" fill="#fff">
						支
					</text>
				) : provider === "wechat" ? (
					<path
						d="M9.4 4C5.7 4 2.7 6.5 2.7 9.6c0 1.8.9 3.3 2.4 4.4l-.6 2 2.2-1.1c.6.2 1.3.3 2 .3a6 6 0 0 1-.3-1.4c0-3 2.9-5.4 6.5-5.4a7 7 0 0 1 .6 0C15 5.6 12.5 4 9.4 4z"
						fill="#fff"
					/>
				) : (
					<path
						d="M16.6 3h-2.5v11.2a2.6 2.6 0 1 1-2.1-2.6v-2.6a5.2 5.2 0 1 0 4.6 5.2V8.4a6.4 6.4 0 0 0 3.4 1.1V6.9A3.9 3.9 0 0 1 16.6 3z"
						fill="#fff"
					/>
				)}
			</svg>
		</svg>
	);
}

/* 左栏图元：一帧要录出来的画面 —— 16:9 屏幕、右下人像窗、按 PPT 页分段的时间轴 */

export function LoginDialog() {
	const [open, setOpen] = useState(false);
	const cardRef = useRef<HTMLDivElement>(null);
	// 关卡片：先把这一帧截下来，再让整张卡从左侧化灰被风吹走，播完才卸载
	const {
		dismiss: closeCard,
		dismissing,
		overlay: ashOverlay,
		startIntro,
		collecting,
		introOverlay,
	} = useAshDismiss(cardRef, () => setOpen(false), { intro: true });
	// 打开那一帧就把真卡藏起来（layout 阶段，早于绘制），才不会先闪出白卡再长出灰
	useLayoutEffect(() => {
		if (open) startIntro();
	}, [open, startIntro]);
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [reveal, setReveal] = useState(false);
	const [remember, setRemember] = useState(true);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	// 三方扫码：选中平台 → 扫码示意 → 绑定本站账号
	const [binds, setBinds] = useState<Partial<Record<Provider, string>>>({});
	const [qrProvider, setQrProvider] = useState<Provider | null>(null);
	const [qrStage, setQrStage] = useState<"scan" | "bind">("scan");
	const [qrEmail, setQrEmail] = useState("");
	const [qrPassword, setQrPassword] = useState("");
	const [qrError, setQrError] = useState("");
	const [qrBusy, setQrBusy] = useState(false);
	// 3.5.40 左栏六套主题轮播：5 秒一换；换主题时插图散成粒子再重组
	const [scene, setScene] = useState(0);
	const cur = LOGIN_SCENES[scene];
	const stageRef = useRef<HTMLDivElement | null>(null);
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	// 上一套插图的取样点，换主题时拿来当粒子的起点
	const prevPtsRef = useRef<Pt[] | null>(null);
	const morphRef = useRef(0);

	useEffect(() => {
		const timer = setInterval(() => setScene((v) => (v + 1) % LOGIN_SCENES.length), 8000);
		return () => clearInterval(timer);
	}, []);

	// 卡片一打开就先留一套取样点，否则第一次轮播没有旧点可散
	useEffect(() => {
		if (!open) return;
		const id = window.setTimeout(() => {
			const stage = stageRef.current;
			if (!stage) return;
			const pts = sampleScene(stage);
			if (pts.length) prevPtsRef.current = pts;
		}, 300);
		return () => window.clearTimeout(id);
	}, [open]);

	// 每次换主题：把新一套（插图 + 文案）散点取好，用上一套的点炸开再收敛
	useEffect(() => {
		const stage = stageRef.current;
		const canvas = canvasRef.current;
		if (!stage || !canvas) return;
		const sceneEl = stage.querySelector<HTMLElement>("[class*='_scene_']");
		// 先藏掉新内容（opacity 不影响布局与取样），避免散场一开头就闪出下一套文案
		if (sceneEl) sceneEl.style.opacity = "0";
		const to = sampleScene(stage);
		const from = prevPtsRef.current;
		prevPtsRef.current = to;
		if (!from || !from.length || !to.length) {
			if (sceneEl) sceneEl.style.opacity = "";
			return;
		}
		morphRef.current += 1;
		const seq = morphRef.current;
		runParticleMorph({
			canvas,
			from,
			to,
			onStart: () => {
				if (sceneEl) sceneEl.style.opacity = "0";
				canvas.style.opacity = "1";
			},
			onDone: () => {
				if (morphRef.current !== seq) return;
				if (sceneEl) sceneEl.style.opacity = "";
				canvas.style.opacity = "0";
			},
		});
	}, [scene]);

	const emailRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		let saved = "";
		try {
			saved = window.localStorage.getItem(REMEMBER_EMAIL_KEY) ?? "";
		} catch {
			saved = "";
		}
		if (saved) setEmail(saved);

		let cancelled = false;
		window.electronAPI
			?.wuyouAccount?.()
			.then((a) => {
				if (cancelled) return;
				if (!a?.loggedIn) {
					setEmail((prev) => prev || a?.email || "");
					setOpen(true);
				}
			})
			.catch(() => {
				if (!cancelled) setOpen(true);
			});
		return () => {
			cancelled = true;
		};
	}, []);

	useEffect(() => {
		if (open) setBinds(loadBinds());
	}, [open]);

	useEffect(() => {
		const onRequest = () => {
			setError("");
			setOpen(true);
		};
		window.addEventListener(LOGIN_REQUEST_EVENT, onRequest);
		return () => window.removeEventListener(LOGIN_REQUEST_EVENT, onRequest);
	}, []);

	useEffect(() => {
		if (!open) return;
		const focus = setTimeout(() => emailRef.current?.focus(), 60);
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape" && !busy) closeCard();
		};
		document.addEventListener("keydown", onKey);
		return () => {
			clearTimeout(focus);
			document.removeEventListener("keydown", onKey);
		};
	}, [open, busy]);

	const submit = async () => {
		if (busy) return;
		const mail = email.trim();
		if (!mail || !password) {
			setError("请填写邮箱和密码");
			return;
		}
		setBusy(true);
		setError("");
		try {
			const r = await window.electronAPI?.wuyouLogin?.({ email: mail, password });
			if (!r?.ok) {
				setError(r?.error || "登录失败，请检查邮箱和密码");
				return;
			}
			try {
				if (remember) window.localStorage.setItem(REMEMBER_EMAIL_KEY, mail);
				else window.localStorage.removeItem(REMEMBER_EMAIL_KEY);
			} catch {
				/* 存不进就算了，不影响登录 */
			}
			setPassword("");
			closeCard();
			window.dispatchEvent(new Event(ACCOUNT_CHANGED_EVENT));
		} catch {
			setError("登录请求没有发出去，请检查网络后重试");
		} finally {
			setBusy(false);
		}
	};

	const openQr = (provider: Provider) => {
		setQrProvider(provider);
		setQrStage("scan");
		setQrError("");
		setQrEmail(email);
		setQrPassword("");
	};

	const bindAndLogin = async () => {
		if (!qrProvider || qrBusy) return;
		const mail = qrEmail.trim();
		if (!mail || !qrPassword) {
			setQrError("请填写邮箱和密码");
			return;
		}
		setQrBusy(true);
		setQrError("");
		try {
			const r = await window.electronAPI?.wuyouLogin?.({ email: mail, password: qrPassword });
			if (!r?.ok) {
				setQrError(r?.error || "绑定失败，请检查邮箱和密码");
				return;
			}
			saveBind(qrProvider, mail);
			setBinds(loadBinds());
			try {
				window.localStorage.setItem(REMEMBER_EMAIL_KEY, mail);
			} catch {
				/* 记不住账号不影响登录 */
			}
			setQrPassword("");
			setQrProvider(null);
			setPassword("");
			closeCard();
			window.dispatchEvent(new Event(ACCOUNT_CHANGED_EVENT));
		} catch {
			setQrError("绑定请求没有发出去，请检查网络后重试");
		} finally {
			setQrBusy(false);
		}
	};

	if (!open) return null;

	return (
		<>
			<div
				className={dismissing ? `${styles.mask} ${styles.ashing}` : styles.mask}
				role="presentation"
				onMouseDown={(e) => {
					if (e.target === e.currentTarget && !busy) closeCard();
				}}
			>
				<div
					ref={cardRef}
					className={`${styles.card}${dismissing ? ` ${styles.ashingCard}` : ""}${
						collecting ? ` ${styles.gatheringCard}` : ""
					}`}
					role="dialog"
					aria-modal="true"
					aria-labelledby="wybLoginTitle"
				>
					<aside className={styles.stage} ref={stageRef}>
						<div className={styles.grid} />
						<div className={styles.brand}>
							<svg className={styles.mark} viewBox="0 0 32 32" fill="none" aria-hidden="true">
								<rect x="1" y="1" width="13" height="13" rx="3" fill="var(--brand, #2456e6)" />
								<rect
									x="18"
									y="1"
									width="13"
									height="13"
									rx="3"
									fill="var(--brand, #2456e6)"
									opacity=".9"
								/>
								<rect
									x="1"
									y="18"
									width="13"
									height="13"
									rx="3"
									fill="var(--brand, #2456e6)"
									opacity=".45"
								/>
								<rect
									x="18"
									y="18"
									width="13"
									height="13"
									rx="3"
									fill="var(--brand, #2456e6)"
									opacity=".25"
								/>
							</svg>
							<div>
								<b>无忧录课</b>
								<small>RECORDER</small>
							</div>
						</div>

						<div className={styles.scenes}>
							<div className={styles.scene} key={cur.id}>
								<div className={styles.shot} data-art>
									<cur.art />
									<span className={styles.cap}>{cur.cap}</span>
								</div>
								<p className={styles.kicker}>
									{cur.main}
									<em>{cur.sub}</em>
								</p>
								<p className={styles.caps}>
									{cur.caps.map((c) => (
										<span key={c}>{c}</span>
									))}
								</p>
							</div>
						</div>
						<canvas ref={canvasRef} className={styles.particles} aria-hidden="true" />
					</aside>

					<main className={styles.pane}>
						<button
							type="button"
							className={styles.close}
							aria-label="稍后再说"
							onClick={closeCard}
						>
							<IconClose />
						</button>

						<p className={styles.eyebrow}>WORKSPACE · 录课工作台</p>
						<h1 id="wybLoginTitle" className={styles.title}>
							登录
						</h1>
						<p className={styles.sub}>用网页端同一个账号进入录课工作台</p>

						<form
							className={styles.form}
							noValidate
							onSubmit={(e) => {
								e.preventDefault();
								void submit();
							}}
						>
							<div className={styles.field}>
								<label className={styles.label} htmlFor="wybLoginEmail">
									邮箱
								</label>
								<div className={styles.box}>
									<input
										id="wybLoginEmail"
										ref={emailRef}
										className={styles.input}
										type="email"
										autoComplete="username"
										placeholder="you@example.com"
										value={email}
										onChange={(e) => setEmail(e.target.value)}
									/>
								</div>
							</div>

							<div className={styles.field}>
								<label className={styles.label} htmlFor="wybLoginPwd">
									密码
								</label>
								<div className={styles.box}>
									<input
										id="wybLoginPwd"
										className={`${styles.input} ${styles.inputEye} ${error ? styles.inputBad : ""}`}
										type={reveal ? "text" : "password"}
										autoComplete="current-password"
										placeholder="输入密码"
										value={password}
										onChange={(e) => setPassword(e.target.value)}
									/>
									<button
										type="button"
										className={styles.eye}
										aria-label={reveal ? "隐藏密码" : "显示密码"}
										title={reveal ? "隐藏密码" : "显示密码"}
										onClick={() => setReveal((v) => !v)}
									>
										<IconEye open={reveal} />
									</button>
								</div>
								{error ? (
									<p className={styles.err} role="alert">
										<IconInfo />
										<span>{error}</span>
									</p>
								) : null}
							</div>

							<div className={styles.opts}>
								<label className={styles.remember}>
									<input
										className={styles.rememberBox}
										type="checkbox"
										checked={remember}
										onChange={(e) => setRemember(e.target.checked)}
									/>
									<span>记住这个账号</span>
								</label>
							</div>

							<button type="submit" className={styles.go} disabled={busy}>
								{busy ? <span className={styles.spin} /> : null}
								<span>{busy ? "正在登录…" : "登录"}</span>
							</button>
						</form>

						<div className={styles.oauth}>
							<span className={styles.orText}>或扫码登录</span>
							<div className={styles.oauthRow}>
								{PROVIDER_ORDER.map((p) => {
									const meta = PROVIDERS[p];
									const bound = binds[p];
									return (
										<button
											key={p}
											type="button"
											className={styles.oauthBtn}
											style={{ "--pro": meta.color } as CSSProperties}
											title={bound ? `已绑定 ${bound}，点击重新绑定` : `${meta.name}扫码登录`}
											aria-label={`${meta.name}扫码登录`}
											data-bound={bound ? "1" : "0"}
											onClick={() => openQr(p)}
										>
											<span className={styles.oauthIcon}>
												<ProviderGlyph provider={p} />
											</span>
											<span className={styles.oauthName}>{meta.name}</span>
										</button>
									);
								})}
							</div>
						</div>

						<p className={styles.alt}>
							<span>还没有账号？</span>
							<button
								type="button"
								className={styles.register}
								onClick={() => {
									void window.electronAPI?.openExternalUrl?.(REGISTER_URL);
								}}
							>
								去网页端注册 ›
							</button>
						</p>
						<p className={styles.trust}>
							<IconInfo />
							<span>登录后自动读取网站后台配置的 AI 接口与会员权益</span>
						</p>

						<div className={styles.foot}>
							<span className={styles.online}>
								<span className={styles.dot} />
								在线验证
							</span>
							<span>© 2026 无忧录课</span>
						</div>
					</main>

					{qrProvider ? (
						<div
							className={styles.qrMask}
							role="presentation"
							onMouseDown={(e) => {
								if (e.target === e.currentTarget && !qrBusy) setQrProvider(null);
							}}
						>
							<div
								className={styles.qrCard}
								role="dialog"
								aria-modal="true"
								aria-label={`${PROVIDERS[qrProvider].name}扫码登录`}
								style={{ "--pro": PROVIDERS[qrProvider].color } as CSSProperties}
							>
								<button
									type="button"
									className={styles.qrClose}
									aria-label="关闭扫码"
									onClick={() => {
										if (!qrBusy) setQrProvider(null);
									}}
								>
									<IconClose />
								</button>

								<div className={styles.qrHead}>
									<span className={styles.qrBadge}>
										<ProviderGlyph provider={qrProvider} />
									</span>
									<b>{PROVIDERS[qrProvider].name}扫码登录</b>
								</div>

								<p className={styles.qrLead}>
									{qrStage === "scan"
										? `使用${PROVIDERS[qrProvider].name}扫一扫，首次扫码会引导绑定无忧备课通账号。`
										: `已识别${PROVIDERS[qrProvider].name}账号，请绑定无忧备课通账号完成登录。`}
								</p>

								{qrStage === "scan" ? (
									<>
										<div className={styles.qrBox}>
											<QrArt provider={qrProvider} />
										</div>
										<p className={styles.qrTip}>
											<span className={styles.qrDot} />
											二维码为示意图形，点下方按钮继续
										</p>
										<div className={styles.qrActs}>
											<button
												type="button"
												className={styles.qrPrimary}
												onClick={() => setQrStage("bind")}
											>
												模拟扫码完成
											</button>
											<button
												type="button"
												className={styles.qrGhost}
												onClick={() => setQrProvider(null)}
											>
												取消
											</button>
										</div>
									</>
								) : (
									<form
										className={styles.qrForm}
										noValidate
										onSubmit={(e) => {
											e.preventDefault();
											void bindAndLogin();
										}}
									>
										<div className={styles.field}>
											<label className={styles.label} htmlFor="wybQrEmail">
												无忧备课通账号
											</label>
											<div className={styles.box}>
												<input
													id="wybQrEmail"
													className={styles.input}
													type="email"
													autoComplete="username"
													placeholder="you@example.com"
													value={qrEmail}
													onChange={(e) => {
														setQrEmail(e.target.value);
														setQrError("");
													}}
												/>
											</div>
										</div>
										<div className={styles.field}>
											<label className={styles.label} htmlFor="wybQrPwd">
												密码
											</label>
											<div className={styles.box}>
												<input
													id="wybQrPwd"
													className={`${styles.input} ${qrError ? styles.inputBad : ""}`}
													type="password"
													autoComplete="current-password"
													placeholder="输入密码完成绑定"
													value={qrPassword}
													onChange={(e) => {
														setQrPassword(e.target.value);
														setQrError("");
													}}
												/>
											</div>
											{qrError ? (
												<p className={styles.err} role="alert">
													<IconInfo />
													<span>{qrError}</span>
												</p>
											) : null}
										</div>
										<button type="submit" className={styles.qrPrimary} disabled={qrBusy}>
											{qrBusy ? <span className={styles.spin} /> : null}
											<span>{qrBusy ? "正在绑定…" : "绑定并登录"}</span>
										</button>
										<p className={styles.qrNote}>
											绑定后本机会记住这个账号，下次可直接用
											{PROVIDERS[qrProvider].name}扫码进入；网页端账号与密码不受影响。
										</p>
									</form>
								)}
							</div>
						</div>
					) : null}
				</div>
			</div>
			{ashOverlay}
			{introOverlay}
		</>
	);
}

/* ---------- 换主题：整格（插图 + 文案）散成粒子再重组 ----------
 * 取点不去解码图片：插图按 SVG 图元的几何取点，文案用离屏画布按真实字号重绘后取像素。
 * 旧点先向外散开，再沿弧线收进新点，落定时颜色已经换好，随即放出真图。 */
type Pt = { x: number; y: number; r: number; g: number; b: number };

// 三段式：旧内容散成铺满整卡的稀云 → 不停顿 → 稀云直接收拢成新内容
// （中间不留空场：散开的云始终覆盖全卡，随后从满卡各处往新内容收）
const DISS_MS = 1250;
const GAP_MS = 0;
const ASSEM_MS = 2100;
const MORPH_MS = DISS_MS + GAP_MS + ASSEM_MS;
const ART_STEP = 2;
const TEXT_STEP = 1.5;
const MAX_POINTS = 12000;

function readColor(raw: string | null): { r: number; g: number; b: number } | null {
	if (!raw) return null;
	const m = raw.match(/rgba?\(([^)]+)\)/);
	if (!m) return null;
	const parts = m[1].split(",").map((v) => Number.parseFloat(v.trim()));
	if (parts.length < 3 || parts.some((v) => Number.isNaN(v))) return null;
	if (parts.length > 3 && parts[3] < 0.06) return null;
	return { r: Math.round(parts[0]), g: Math.round(parts[1]), b: Math.round(parts[2]) };
}

function num(el: Element, name: string, fallback = 0): number {
	const v = Number.parseFloat(el.getAttribute(name) ?? "");
	return Number.isNaN(v) ? fallback : v;
}

/** 插图：在 viewBox 坐标里按图元几何取样，再换算到整格坐标 */
function sampleArt(svg: SVGSVGElement, origin: DOMRect, box: DOMRect): Pt[] {
	const vbW = svg.viewBox?.baseVal?.width || 226;
	const vbH = svg.viewBox?.baseVal?.height || 148;
	const rect = svg.getBoundingClientRect();
	const kx = rect.width / vbW;
	const ky = rect.height / vbH;
	const ox = rect.left - box.left;
	const oy = rect.top - box.top;
	const out: Pt[] = [];
	const push = (x: number, y: number, c: { r: number; g: number; b: number }) => {
		out.push({ x: ox + x * kx, y: oy + y * ky, r: c.r, g: c.g, b: c.b });
	};
	for (const el of Array.from(
		svg.querySelectorAll("rect, circle, path, polygon"),
	) as SVGElement[]) {
		const filled = readColor(el.getAttribute("fill"));
		const stroked = readColor(el.getAttribute("stroke"));
		const tag = el.tagName.toLowerCase();
		if (tag === "rect") {
			const x = num(el, "x");
			const y = num(el, "y");
			const w = num(el, "width");
			const h = num(el, "height");
			const rx = num(el, "rx");
			if (filled && w > 0 && h > 0) {
				for (let yy = y + 1; yy < y + h - 1; yy += ART_STEP) {
					for (let xx = x + 1; xx < x + w - 1; xx += ART_STEP) {
						if (rx > 0) {
							const cx = Math.min(Math.max(xx, x + rx), x + w - rx);
							const cy = Math.min(Math.max(yy, y + rx), y + h - rx);
							const dx = xx - cx;
							const dy = yy - cy;
							if (dx * dx + dy * dy > rx * rx) continue;
						}
						push(xx, yy, filled);
					}
				}
			}
			if (stroked) {
				for (let xx = x; xx <= x + w; xx += ART_STEP) {
					push(xx, y, stroked);
					push(xx, y + h, stroked);
				}
				for (let yy = y; yy <= y + h; yy += ART_STEP) {
					push(x, yy, stroked);
					push(x + w, yy, stroked);
				}
			}
		} else if (tag === "circle") {
			const cx = num(el, "cx");
			const cy = num(el, "cy");
			const r = num(el, "r");
			if (filled) {
				for (let yy = cy - r; yy <= cy + r; yy += ART_STEP) {
					for (let xx = cx - r; xx <= cx + r; xx += ART_STEP) {
						const dx = xx - cx;
						const dy = yy - cy;
						if (dx * dx + dy * dy <= r * r) push(xx, yy, filled);
					}
				}
			} else if (stroked) {
				for (let a = 0; a < Math.PI * 2; a += 0.06) {
					push(cx + Math.cos(a) * r, cy + Math.sin(a) * r, stroked);
				}
			}
		} else if (tag === "path") {
			const path = el as SVGPathElement;
			const color = filled ?? stroked;
			if (!color || !path.getTotalLength) continue;
			const len = path.getTotalLength();
			for (let t = 0; t <= len; t += filled ? 2.4 : ART_STEP) {
				const pt = path.getPointAtLength(t);
				push(pt.x, pt.y, color);
				if (filled) push(pt.x + 1, pt.y, color);
			}
		} else if (tag === "polygon") {
			const color = filled ?? stroked;
			if (!color) continue;
			const pts = (el.getAttribute("points") ?? "")
				.split(/\s+/)
				.filter(Boolean)
				.map((pair) => {
					const [px, py] = pair.split(",").map(Number);
					return { x: px, y: py };
				});
			for (let i = 0; i < pts.length; i += 1) {
				const a = pts[i];
				const b = pts[(i + 1) % pts.length];
				const dist = Math.hypot(b.x - a.x, b.y - a.y);
				for (let d = 0; d <= dist; d += ART_STEP) {
					push(a.x + ((b.x - a.x) * d) / dist, a.y + ((b.y - a.y) * d) / dist, color);
				}
			}
		}
	}
	void origin;
	return out;
}

let textCanvas: HTMLCanvasElement | null = null;

/** 一段文案：按元素真实字号重绘到离屏画布，再取有字的像素当粒子 */
function sampleText(text: string, el: HTMLElement, box: DOMRect, step = TEXT_STEP): Pt[] {
	const style = window.getComputedStyle(el);
	const color = readColor(style.color);
	if (!color || !text.trim()) return [];
	const rect = el.getBoundingClientRect();
	const width = Math.max(8, Math.round(rect.width));
	const fontPx = Number.parseFloat(style.fontSize) || 14;
	const lineH = Number.parseFloat(style.lineHeight) || fontPx * 1.4;
	const lines = Math.max(1, Math.round(rect.height / lineH));
	const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;

	if (!textCanvas) textCanvas = document.createElement("canvas");
	const ctx = textCanvas.getContext("2d");
	if (!ctx) return [];
	textCanvas.width = width + 4;
	textCanvas.height = Math.ceil(rect.height) + 4;
	ctx.clearRect(0, 0, textCanvas.width, textCanvas.height);
	ctx.font = font;
	ctx.fillStyle = "#000";
	ctx.textBaseline = "middle";

	// 按真实宽度折行，行距与 DOM 一致
	const words = Array.from(text);
	let line = "";
	let row = 0;
	const rows: string[] = [];
	for (const ch of words) {
		const test = line + ch;
		if (ctx.measureText(test).width > width && line) {
			rows.push(line);
			line = ch;
		} else {
			line = test;
		}
	}
	if (line) rows.push(line);
	for (const r of rows) {
		if (row >= lines && rows.length > lines) {
			ctx.fillText(r, 2, 2 + lineH * (row + 0.5), width);
		} else {
			ctx.fillText(r, 2, 2 + lineH * (row + 0.5), width);
		}
		row += 1;
	}

	const img = ctx.getImageData(0, 0, textCanvas.width, textCanvas.height).data;
	const ox = rect.left - box.left - 2;
	const oy = rect.top - box.top - 2;
	const out: Pt[] = [];
	for (let y = 0; y < textCanvas.height; y += step) {
		for (let x = 0; x < textCanvas.width; x += step) {
			if (img[(y * textCanvas.width + x) * 4 + 3] > 70) {
				out.push({ x: ox + x, y: oy + y, r: color.r, g: color.g, b: color.b });
			}
		}
	}
	return out;
}

/** 整格取样：插图 + 配文 + 大字 + 附句 + 底部三格 */
function sampleScene(stage: HTMLElement): Pt[] {
	const box = stage.getBoundingClientRect();
	const sceneEl = stage.querySelector<HTMLElement>("[class*='_scene_']");
	if (!sceneEl) return [];
	const pts: Pt[] = [];
	const svg = sceneEl.querySelector<SVGSVGElement>("svg");
	if (svg) pts.push(...sampleArt(svg, box, box));

	const cap = sceneEl.querySelector<HTMLElement>("[class*='_cap_']");
	if (cap) pts.push(...sampleText(cap.textContent ?? "", cap, box));

	const kicker = sceneEl.querySelector<HTMLElement>("[class*='_kicker_']");
	if (kicker) {
		const mainText = Array.from(kicker.childNodes)
			.filter((n) => n.nodeType === Node.TEXT_NODE)
			.map((n) => n.textContent ?? "")
			.join("")
			.trim();
		if (mainText) pts.push(...sampleText(mainText, kicker, box));
		const em = kicker.querySelector<HTMLElement>("em");
		if (em) pts.push(...sampleText(em.textContent ?? "", em, box));
	}

	for (const span of Array.from(sceneEl.querySelectorAll<HTMLElement>("[class*='_caps_'] span"))) {
		pts.push(...sampleText(span.textContent ?? "", span, box));
	}
	return pts;
}

function pickPoints(pts: Pt[], count: number): Pt[] {
	if (pts.length <= count) return pts;
	const out: Pt[] = [];
	for (let i = 0; i < count; i += 1) out.push(pts[Math.floor((i * pts.length) / count)]);
	return out;
}

function runParticleMorph({
	canvas,
	from: fromPts,
	to: toPts,
	onStart,
	onDone,
}: {
	canvas: HTMLCanvasElement;
	from: Pt[];
	to: Pt[];
	onStart: () => void;
	onDone: () => void;
}) {
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	const host = canvas.parentElement;
	if (!host) {
		onDone();
		return;
	}
	const w = host.clientWidth;
	const h = host.clientHeight;
	canvas.width = Math.round(w * dpr);
	canvas.height = Math.round(h * dpr);
	const ctx = canvas.getContext("2d");
	if (!ctx) {
		onDone();
		return;
	}

	const count = Math.min(MAX_POINTS, Math.max(fromPts.length, toPts.length));
	const src = pickPoints(fromPts, count);
	const dst = pickPoints(toPts, count);
	const particles = Array.from({ length: count }, (_, i) => {
		const s = src[i % src.length];
		const t = dst[i % dst.length];
		// 散开落点 / 收拢起点：整块画面里随手撒（含中心、四角），四周留 5% 的边靠
		// edgeFade 淡掉。用极坐标/椭圆采样会留下一个圆形包络——散开后中间空出一个洞、
		// 收拢时又像整圈一起往里缩，所以这里改成矩形全域均匀 + 每点各自为政
		const mgx = w * 0.05;
		const mgy = h * 0.05;
		const scatterPoint = (): [number, number] => [
			mgx + Math.random() * (w - mgx * 2),
			mgy + Math.random() * (h - mgy * 2),
		];
		const [bx, by] = scatterPoint();
		// 收拢就从它自己散到的地方开始收（粒子云始终铺在卡上，不会先散空再冒出来）
		const ix = bx;
		const iy = by;
		return {
			// 旧点位置（散开头）与新点位置（收拢尾）
			sx: s.x,
			sy: s.y,
			tx: t.x,
			ty: t.y,
			// 散开时的落点、收拢时的起点
			bx,
			by,
			ix,
			iy,
			// 散开也走一条带侧向偏移的弧线，粒子是飘出去的不是直线射出去
			qx: (s.x + bx) / 2 + (Math.random() - 0.5) * w * 0.3,
			qy: (s.y + by) / 2 + (Math.random() - 0.5) * h * 0.3,
			// 收拢时的弧线控制点，带一点横向漂移，避免收得太直
			cx: (t.x + ix) / 2 + (Math.random() - 0.5) * 60,
			cy: (t.y + iy) / 2 + (Math.random() - 0.5) * 60,
			c0: [s.r, s.g, s.b],
			c1: [t.r, t.g, t.b],
			size: 0.62 + Math.random() * 0.72,
			dDelay: Math.random() ** 1.3 * 300,
			// 散开速度不统一：一部分粒子猛地冲出去急停（0.38 倍时长），
			// 另一部分拖到段落末尾才飘到位（1 倍时长），整片云有先有后才像真散开
			dDur: 0.45 + Math.random() * 0.7,
			dEase:
				Math.random() < 0.35
					? (k: number) => 1 - (1 - k) ** 2 // 快一点出去、柔收
					: (k: number) => Math.sin((k * Math.PI) / 2), // 缓缓飘出
			aDelay: Math.random() ** 1.2 * 150,
			jit: (Math.random() - 0.5) * 7,
			twist: (Math.random() - 0.5) * 0.9,
		};
	});

	onStart();
	let revealed = false;
	const t0 = performance.now();
	const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
	const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);
	// 粒子飘到画布边缘前先淡出，避免飞出边界时被硬切一刀
	const edgeFade = (x: number, y: number) => {
		const m = Math.min(x, y, w - x, h - y);
		return m <= 0 ? 0 : Math.min(1, m / 28);
	};

	const frame = (now: number) => {
		const t = now - t0;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, w, h);
		// 收尾：提前 360ms 放真图，画布同步淡出，做交叉过渡
		if (!revealed && t >= MORPH_MS - 360) {
			revealed = true;
			onDone();
		}
		ctx.globalAlpha = t < MORPH_MS - 360 ? 1 : Math.max(0, 1 - (t - (MORPH_MS - 360)) / 360);

		if (t < DISS_MS) {
			// 第一段：旧内容整体向外散开并彻底淡尽（收尾时 alpha 归零，画面上什么都没有）
			for (const q of particles) {
				const k = q.dEase(clamp01((t - q.dDelay) / ((DISS_MS - q.dDelay) * q.dDur)));
				const inv = 1 - k;
				const px = inv * inv * q.sx + 2 * inv * k * q.qx + k * k * q.bx;
				const py = inv * inv * q.sy + 2 * inv * k * q.qy + k * k * q.by;
				// 边散边变淡，但始终留一层满卡稀云（最淡 0.5 上下），散开之后不留空白
				const alpha = (0.92 - 0.36 * k) ** 0.9 * edgeFade(px, py);
				if (alpha <= 0.004) continue;
				ctx.fillStyle = `rgba(${q.c0[0]},${q.c0[1]},${q.c0[2]},${alpha})`;
				ctx.beginPath();
				ctx.arc(px, py, q.size * (1 - 0.15 * k), 0, Math.PI * 2);
				ctx.fill();
			}
		} else if (t >= DISS_MS + GAP_MS) {
			// 第三段：新内容从外部各处浮入，沿弧线收拢成字与图
			const seg = t - DISS_MS - GAP_MS;
			for (const q of particles) {
				const k = easeInOutCubic(clamp01((seg - q.aDelay) / (ASSEM_MS - q.aDelay)));
				const inv = 1 - k;
				const x =
					inv * inv * q.ix +
					2 * inv * k * q.cx +
					k * k * q.tx +
					q.jit * Math.sin(k * Math.PI * 2.6) * inv;
				const y =
					inv * inv * q.iy +
					2 * inv * k * q.cy +
					k * k * q.ty +
					q.jit * Math.cos(k * Math.PI * 2.6) * inv;
				// 开头接住散开段末尾的浓度，云连续变实，中间没有空场
				const alpha = (0.56 + 0.44 * clamp01(seg / 160)) * edgeFade(x, y);
				if (alpha <= 0.004) continue;
				ctx.fillStyle = `rgba(${q.c1[0]},${q.c1[1]},${q.c1[2]},${alpha})`;
				ctx.beginPath();
				// 快落定时收一下尺寸，让字形边缘更实
				ctx.arc(x, y, q.size * (1 + 0.28 * (1 - k)), 0, Math.PI * 2);
				ctx.fill();
			}
		}
		// 不再留空场：散开的稀云一直铺在卡上，到点后直接由同一批点往新内容收

		if (t < MORPH_MS) {
			requestAnimationFrame(frame);
		} else {
			ctx.globalAlpha = 1;
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.clearRect(0, 0, canvas.width, canvas.height);
			if (!revealed) onDone();
		}
	};
	requestAnimationFrame(frame);
}
