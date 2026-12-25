import { useEffect, useRef, useState } from "react";
import styles from "./LoginDialog.module.css";

/* 主界面之上的登录卡。
 *
 * 3.5.36：登录不再单独开一个窗口。软件先把编辑器界面打开，没登录时在这张卡上提示；
 * 点「稍后再说」也能先进界面。登录成功由主进程写会话、同步本站「AI 接口池」配置，
 * 这里只负责关卡片、通知顶栏刷新账号信息。
 *
 * 两件事走 window 事件，避免为了一张卡把状态提到 shell 里：
 *   wuyou:login-request   顶栏「登录」按钮要求打开卡片
 *   wuyou:account-changed 登录成功后刷新账号信息（退出登录仍走主进程重启） */
export const LOGIN_REQUEST_EVENT = "wuyou:login-request";
export const ACCOUNT_CHANGED_EVENT = "wuyou:account-changed";

export function LoginDialog() {
	const [open, setOpen] = useState(false);
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [reveal, setReveal] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const emailRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		let cancelled = false;
		window.electronAPI
			?.wuyouAccount?.()
			.then((a) => {
				if (cancelled) return;
				if (!a?.loggedIn) {
					setEmail(a?.email ?? "");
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
			if (e.key === "Escape" && !busy) setOpen(false);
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
			setPassword("");
			setOpen(false);
			window.dispatchEvent(new Event(ACCOUNT_CHANGED_EVENT));
		} catch {
			setError("登录请求没有发出去，请检查网络后重试");
		} finally {
			setBusy(false);
		}
	};

	if (!open) return null;

	return (
		<div
			className={styles.mask}
			role="presentation"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget && !busy) setOpen(false);
			}}
		>
			<div className={styles.card} role="dialog" aria-modal="true" aria-labelledby="wybLoginTitle">
				<aside className={styles.stage}>
					<div className={styles.grid} />
					<div className={styles.brand}>
						<svg className={styles.mark} viewBox="0 0 32 32" fill="none" aria-hidden="true">
							<rect x="1" y="1" width="13" height="13" rx="4" fill="#fff" opacity=".95" />
							<rect x="18" y="1" width="13" height="13" rx="4" fill="#fff" opacity=".72" />
							<rect x="1" y="18" width="13" height="13" rx="4" fill="#fff" opacity=".72" />
							<rect x="18" y="18" width="13" height="13" rx="4" fill="#fff" opacity=".95" />
						</svg>
						<div>
							<b>无忧录课</b>
							<small>RECORDER</small>
						</div>
					</div>
					<svg className={styles.diagram} viewBox="0 0 168 168" aria-hidden="true">
						<circle cx="84" cy="84" r="62" stroke="rgba(255,255,255,.18)" strokeWidth="1" />
						<circle cx="84" cy="84" r="46" stroke="rgba(255,255,255,.5)" strokeWidth="1.2" />
						<polygon
							points="84,26 137,118 31,118"
							stroke="#fff"
							strokeWidth="1.4"
							fill="none"
							opacity=".9"
						/>
						<line
							x1="84"
							y1="26"
							x2="84"
							y2="118"
							stroke="rgba(255,255,255,.28)"
							strokeWidth="1"
							strokeDasharray="5 5"
						/>
						<line
							x1="84"
							y1="118"
							x2="31"
							y2="118"
							stroke="rgba(255,255,255,.16)"
							strokeWidth="1"
						/>
						<circle cx="84" cy="26" r="3.4" fill="#fff" />
						<circle cx="137" cy="118" r="3.4" fill="#fff" />
						<circle cx="31" cy="118" r="3.4" fill="#fff" />
						<circle cx="84" cy="84" r="3.4" fill="#8FB4FF" />
					</svg>
					<p className={styles.kicker}>
						把一节课录成<em>一条干净的片子</em>
					</p>
					<p className={styles.caps}>屏幕 · 人像抠绿 · 字幕剪辑</p>
				</aside>

				<main className={styles.pane}>
					<button
						type="button"
						className={styles.close}
						aria-label="稍后再说"
						onClick={() => setOpen(false)}
					>
						✕
					</button>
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
						<div className={styles.field}>
							<div className={styles.labelRow}>
								<label className={styles.label} htmlFor="wybLoginPwd">
									密码
								</label>
								<button type="button" className={styles.eye} onClick={() => setReveal((v) => !v)}>
									{reveal ? "隐藏" : "显示"}
								</button>
							</div>
							<input
								id="wybLoginPwd"
								className={styles.input}
								type={reveal ? "text" : "password"}
								autoComplete="current-password"
								placeholder="••••••"
								value={password}
								onChange={(e) => setPassword(e.target.value)}
							/>
						</div>
						<p className={styles.err}>{error}</p>
						<button type="submit" className={styles.go} disabled={busy}>
							{busy ? "正在登录…" : "登录"}
						</button>
					</form>
					<p className={styles.alt}>还没有账号？先在网页端注册，再回来登录</p>
					<p className={styles.trust}>登录后自动读取网站后台配置的 AI 接口与会员权益</p>
					<div className={styles.foot}>
						<span className={styles.online}>
							<span className={styles.dot} />
							在线验证
						</span>
						<span>© 2026 无忧录课</span>
					</div>
				</main>
			</div>
		</div>
	);
}
