import { useEffect, useRef, useState } from "react";
import styles from "./LoginDialog.module.css";
import { LOGIN_SCENES } from "./LoginScenes";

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

/* 左栏图元：一帧要录出来的画面 —— 16:9 屏幕、右下人像窗、按 PPT 页分段的时间轴 */

export function LoginDialog() {
	const [open, setOpen] = useState(false);
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [reveal, setReveal] = useState(false);
	const [remember, setRemember] = useState(true);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	// 3.5.40 左栏六套主题轮播：5 秒一换；换主题时插图散成粒子再重组
	const [scene, setScene] = useState(0);
	const cur = LOGIN_SCENES[scene];
	const stageRef = useRef<HTMLDivElement | null>(null);
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	// 上一套插图的取样点，换主题时拿来当粒子的起点
	const prevPtsRef = useRef<Pt[] | null>(null);
	const morphRef = useRef(0);

	useEffect(() => {
		const timer = setInterval(() => setScene((v) => (v + 1) % LOGIN_SCENES.length), 5000);
		return () => clearInterval(timer);
	}, []);

	// 每次换主题：取新插图的点，用上一套的点炸开再往新图收敛，落定后放出真图
	useEffect(() => {
		const stage = stageRef.current;
		const canvas = canvasRef.current;
		const svg = stage?.querySelector<SVGSVGElement>("[data-art] svg");
		if (!stage || !canvas || !svg) return;
		const to = sampleSvg(svg);
		const from = prevPtsRef.current;
		prevPtsRef.current = to;
		if (!from || !from.length || !to.length) return;

		const art = stage.querySelector<HTMLElement>("[data-art]");
		morphRef.current += 1;
		const seq = morphRef.current;
		runParticleMorph({
			canvas,
			from,
			to,
			onStart: () => {
				if (art) art.style.opacity = "0";
				canvas.style.opacity = "1";
			},
			onDone: () => {
				if (morphRef.current !== seq) return;
				if (art) art.style.opacity = "";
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
			try {
				if (remember) window.localStorage.setItem(REMEMBER_EMAIL_KEY, mail);
				else window.localStorage.removeItem(REMEMBER_EMAIL_KEY);
			} catch {
				/* 存不进就算了，不影响登录 */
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

					<div className={styles.scenes} ref={stageRef}>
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
						<canvas ref={canvasRef} className={styles.particles} aria-hidden="true" />
					</div>
				</aside>

				<main className={styles.pane}>
					<button
						type="button"
						className={styles.close}
						aria-label="稍后再说"
						onClick={() => setOpen(false)}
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
			</div>
		</div>
	);
}

/* ---------- 换主题时的粒子散开/重组 ----------
 * 直接读 SVG 图元的几何（rect / circle / path / polygon），在图形内部取点，
 * 不依赖把 SVG 光栅化成图片（那条路在 Electron 里拿不到像素时会静默失败）。
 * 旧图的点先向外炸开，再往新图的点收敛，落定后放出真图。 */
type MorphOpts = {
	canvas: HTMLCanvasElement;
	from: Pt[];
	to: Pt[];
	onStart: () => void;
	onDone: () => void;
};

type Pt = { x: number; y: number; r: number; g: number; b: number };

const MORPH_MS = 1200;
const BURST_MS = 430;
const STEP = 2;

function readColor(el: Element, preferStroke: boolean): { r: number; g: number; b: number } | null {
	const raw = preferStroke ? (el.getAttribute("stroke") ?? "") : (el.getAttribute("fill") ?? "");
	const m = raw.match(/rgba?\(([^)]+)\)/);
	if (!m) return null;
	const parts = m[1].split(",").map((v) => Number.parseFloat(v.trim()));
	if (parts.some((v) => Number.isNaN(v))) return null;
	if (parts.length > 3 && parts[3] < 0.06) return null;
	return { r: Math.round(parts[0]), g: Math.round(parts[1]), b: Math.round(parts[2]) };
}

function num(el: Element, name: string, fallback = 0): number {
	const v = Number.parseFloat(el.getAttribute(name) ?? "");
	return Number.isNaN(v) ? fallback : v;
}

/** 在 viewBox 坐标系里按图元几何取样；返回的点已换算到画布坐标系（2 倍） */
function sampleSvg(svg: SVGSVGElement): Pt[] {
	const vbW = svg.viewBox?.baseVal?.width || 226;
	const scale = 452 / vbW;
	const out: Pt[] = [];
	const push = (x: number, y: number, c: { r: number; g: number; b: number }) => {
		out.push({ x: x * scale, y: y * scale, r: c.r, g: c.g, b: c.b });
	};

	for (const el of Array.from(
		svg.querySelectorAll("rect, circle, path, polygon"),
	) as SVGElement[]) {
		const filled = readColor(el, false);
		const stroked = readColor(el, true);
		switch (el.tagName.toLowerCase()) {
			case "rect": {
				const x = num(el, "x");
				const y = num(el, "y");
				const w = num(el, "width");
				const h = num(el, "height");
				const rx = num(el, "rx");
				if (filled && w > 0 && h > 0) {
					for (let yy = y + 1; yy < y + h - 1; yy += STEP) {
						for (let xx = x + 1; xx < x + w - 1; xx += STEP) {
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
					for (let xx = x; xx <= x + w; xx += STEP) {
						push(xx, y, stroked);
						push(xx, y + h, stroked);
					}
					for (let yy = y; yy <= y + h; yy += STEP) {
						push(x, yy, stroked);
						push(x + w, yy, stroked);
					}
				}
				break;
			}
			case "circle": {
				const cx = num(el, "cx");
				const cy = num(el, "cy");
				const r = num(el, "r");
				if (filled) {
					for (let yy = cy - r; yy <= cy + r; yy += STEP) {
						for (let xx = cx - r; xx <= cx + r; xx += STEP) {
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
				break;
			}
			case "path": {
				const path = el as SVGPathElement;
				const color = filled ?? stroked;
				if (!color || !path.getTotalLength) break;
				const len = path.getTotalLength();
				const dense = Boolean(filled) && len > 40;
				for (let t = 0; t <= len; t += dense ? 2.4 : STEP) {
					const pt = path.getPointAtLength(t);
					push(pt.x, pt.y, color);
					// 填充区域细窄，横向补一个点让粒子看起来是面不是线
					if (filled) push(pt.x + 1, pt.y, color);
				}
				break;
			}
			case "polygon": {
				const color = filled ?? stroked;
				if (!color) break;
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
					for (let d = 0; d <= dist; d += STEP) {
						push(a.x + ((b.x - a.x) * d) / dist, a.y + ((b.y - a.y) * d) / dist, color);
					}
				}
				break;
			}
			default:
				break;
		}
	}
	return out;
}

/** 取点数太多时按比例抽稀，保证两套图的粒子数一致 */
function pickPoints(pts: Pt[], count: number): Pt[] {
	if (pts.length <= count) return pts;
	const out: Pt[] = [];
	for (let i = 0; i < count; i += 1) out.push(pts[Math.floor((i * pts.length) / count)]);
	return out;
}

function runParticleMorph({ canvas, from: fromPts, to: toPts, onStart, onDone }: MorphOpts) {
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	const w = 452;
	const h = 296;
	if (!fromPts.length || !toPts.length) {
		onDone();
		return;
	}

	canvas.width = w * dpr;
	canvas.height = h * dpr;
	const ctx = canvas.getContext("2d");
	if (!ctx) {
		onDone();
		return;
	}

	const total = 3200;
	const srcList = pickPoints(fromPts, total);
	const dstList = pickPoints(toPts, total);
	const pts = srcList.map((s, i) => {
		const t = dstList[i % dstList.length];
		const ang = Math.random() * Math.PI * 2;
		const rad = 70 + Math.random() * 190;
		return {
			sx: s.x,
			sy: s.y,
			bx: w / 2 + Math.cos(ang) * rad,
			by: h / 2 + Math.sin(ang) * rad,
			tx: t.x,
			ty: t.y,
			c0: [s.r, s.g, s.b],
			c1: [t.r, t.g, t.b],
			size: 1.2 + Math.random() * 0.9,
		};
	});

	onStart();
	const t0 = performance.now();
	const easeOut = (t: number) => 1 - (1 - t) ** 3;
	const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

	const frame = (now: number) => {
		const t = now - t0;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, w, h);
		if (t < BURST_MS) {
			const k = easeOut(Math.min(t / BURST_MS, 1));
			for (const q of pts) {
				ctx.fillStyle = `rgba(${q.c0[0]},${q.c0[1]},${q.c0[2]},${0.8 - 0.5 * k})`;
				ctx.beginPath();
				ctx.arc(
					q.sx + (q.bx - q.sx) * k,
					q.sy + (q.by - q.sy) * k,
					q.size * (1 - 0.35 * k),
					0,
					Math.PI * 2,
				);
				ctx.fill();
			}
		} else {
			const k = easeInOut(Math.min((t - BURST_MS) / (MORPH_MS - BURST_MS), 1));
			const alpha = Math.min(1, 0.4 + k * 0.9);
			for (const q of pts) {
				const x = q.bx + (q.tx - q.bx) * k;
				const y = q.by + (q.ty - q.by) * k;
				const cr = Math.round(q.c0[0] + (q.c1[0] - q.c0[0]) * k);
				const cg = Math.round(q.c0[1] + (q.c1[1] - q.c0[1]) * k);
				const cb = Math.round(q.c0[2] + (q.c1[2] - q.c0[2]) * k);
				ctx.fillStyle = `rgba(${cr},${cg},${cb},${alpha})`;
				ctx.beginPath();
				ctx.arc(x, y, q.size, 0, Math.PI * 2);
				ctx.fill();
			}
		}
		if (t < MORPH_MS) {
			requestAnimationFrame(frame);
		} else {
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.clearRect(0, 0, canvas.width, canvas.height);
			onDone();
		}
	};
	requestAnimationFrame(frame);
}
