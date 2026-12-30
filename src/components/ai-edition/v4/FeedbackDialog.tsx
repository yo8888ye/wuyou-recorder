import { useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "./FeedbackDialog.module.css";
import { useAshDismiss } from "./useAshDismiss";

/* 问题反馈卡（2026-12-28）
 *
 * 从「帮助 → 问题反馈」菜单打开：写描述、贴截图、带上最近的主进程日志一键提交。
 * 打开方式沿用登录卡那套 window 事件，免得为一张卡把状态提到 shell 里：
 *   wuyou:feedback-request  菜单要求打开
 */
export const FEEDBACK_REQUEST_EVENT = "wuyou:feedback-request";

const CATEGORIES: { key: string; label: string }[] = [
	{ key: "bug", label: "功能异常" },
	{ key: "record", label: "录制/导出" },
	{ key: "install", label: "安装/更新" },
	{ key: "account", label: "登录/会员" },
	{ key: "suggest", label: "功能建议" },
	{ key: "other", label: "其他" },
];

const MAX_IMAGES = 9;
const MAX_EDGE = 1600;

type Shot = { name: string; mime: string; base64: string; url: string; size: number };

function IconClose() {
	return (
		<svg width="14" height="14" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
			<path d="M204.24 68.24a8 8 0 0 0-11.32-11.32L128 122.69 63.08 57.76a8 8 0 1 0-11.32 11.32l64.93 64.92-64.93 64.92a8 8 0 0 0 11.32 11.32L128 145.31l64.92 64.93A8 8 0 0 0 204.24 198.92L139.31 134z" />
		</svg>
	);
}

function IconClip() {
	return (
		<svg width="15" height="15" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
			<path d="M208 88v88a56 56 0 0 1-112 0V72a40 40 0 0 1 80 0v88a24 24 0 0 1-48 0V80a8 8 0 0 1 16 0v80a8 8 0 0 0 16 0V72a24 24 0 0 0-48 0v88a40 40 0 0 0 80 0V88a8 8 0 0 1 16 0z" />
		</svg>
	);
}

/** 贴进来的截图先压到 1600px 长边，避免一张 4K 截图就顶满上传。 */
async function shrink(blob: Blob, name: string): Promise<Shot> {
	const bitmap = await createImageBitmap(blob).catch(() => null);
	let dataUrl = "";
	let mime = "image/png";
	if (bitmap) {
		const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
		const w = Math.max(1, Math.round(bitmap.width * scale));
		const h = Math.max(1, Math.round(bitmap.height * scale));
		const canvas = document.createElement("canvas");
		canvas.width = w;
		canvas.height = h;
		const ctx = canvas.getContext("2d");
		if (ctx) {
			ctx.drawImage(bitmap, 0, 0, w, h);
			dataUrl = canvas.toDataURL("image/jpeg", 0.82);
			mime = "image/jpeg";
		}
		bitmap.close?.();
	}
	if (!dataUrl) {
		dataUrl = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(String(reader.result || ""));
			reader.onerror = () => reject(reader.error);
			reader.readAsDataURL(blob);
		});
	}
	const b64 = dataUrl.replace(/^data:[^;]+;base64,/, "");
	return { name, mime, base64: b64, url: dataUrl, size: Math.round((b64.length * 3) / 4) };
}

function kb(n: number) {
	return n >= 1024 ? `${(n / 1024).toFixed(0)} KB` : `${n} B`;
}

export function FeedbackDialog() {
	const [open, setOpen] = useState(false);
	const [category, setCategory] = useState("bug");
	const [content, setContent] = useState("");
	const [contact, setContact] = useState("");
	const [shots, setShots] = useState<Shot[]>([]);
	const [includeLog, setIncludeLog] = useState(true);
	const [logInfo, setLogInfo] = useState<{ name: string; size: number; path: string } | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [done, setDone] = useState<number | null>(null);
	const fileRef = useRef<HTMLInputElement>(null);
	const cardRef = useRef<HTMLDivElement>(null);
	// 关卡片走化灰：先冻结这一帧，再让卡片碎成灰屑被风吹走，播完才卸载
	const { dismiss, dismissing, overlay, startIntro, collecting, introOverlay } = useAshDismiss(
		cardRef,
		() => setOpen(false),
		{ intro: true },
	);
	// 打开时反过来：灰屑从风里聚拢成这张卡
	useLayoutEffect(() => {
		if (open) startIntro();
	}, [open, startIntro]);

	useEffect(() => {
		const onRequest = () => {
			setDone(null);
			setError("");
			setOpen(true);
		};
		window.addEventListener(FEEDBACK_REQUEST_EVENT, onRequest);
		return () => window.removeEventListener(FEEDBACK_REQUEST_EVENT, onRequest);
	}, []);

	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		window.electronAPI?.wuyouFeedback
			?.collectLogs?.()
			.then((info) => {
				if (!cancelled) setLogInfo(info);
			})
			.catch(() => {
				/* 拿不到日志信息就当没有，不影响填写 */
			});
		window.electronAPI?.wuyouAccount?.().then((a) => {
			if (!cancelled && a?.email) setContact((prev) => prev || a.email || "");
		});
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape" && !busy) dismiss();
		};
		document.addEventListener("keydown", onKey);
		return () => {
			cancelled = true;
			document.removeEventListener("keydown", onKey);
		};
	}, [open, busy]);

	const addFiles = async (files: FileList | File[]) => {
		const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
		if (!list.length) return;
		const room = MAX_IMAGES - shots.length;
		if (room <= 0) {
			setError(`最多贴 ${MAX_IMAGES} 张截图`);
			return;
		}
		const added: Shot[] = [];
		for (const f of list.slice(0, room)) {
			try {
				added.push(await shrink(f, f.name || `screenshot-${Date.now()}.png`));
			} catch {
				/* 单张失败不挡其它 */
			}
		}
		setShots((prev) => [...prev, ...added].slice(0, MAX_IMAGES));
		setError("");
	};

	const submit = async () => {
		if (busy) return;
		if (content.trim().length < 5) {
			setError("请把问题描述写清楚一点（至少 5 个字）");
			return;
		}
		setBusy(true);
		setError("");
		try {
			const r = await window.electronAPI?.wuyouFeedback?.submit({
				content: content.trim(),
				category,
				contact: contact.trim(),
				includeLog,
				images: shots.map((s) => ({ name: s.name, mime: s.mime, base64: s.base64 })),
			});
			if (!r?.ok) {
				setError(r?.error || "提交失败，请稍后再试");
				return;
			}
			setDone(r.id ?? 0);
			setContent("");
			setShots([]);
		} catch {
			setError("提交请求没有发出去，请检查网络后重试");
		} finally {
			setBusy(false);
		}
	};

	if (!open) return null;

	return (
		<div
			className={dismissing ? `${styles.mask} ${styles.ashing}` : styles.mask}
			role="presentation"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget && !busy) dismiss();
			}}
		>
			<div
				ref={cardRef}
				className={`${styles.card}${dismissing ? ` ${styles.ashingCard}` : ""}${
					collecting ? ` ${styles.gatheringCard}` : ""
				}`}
				role="dialog"
				aria-modal="true"
				aria-label="问题反馈"
			>
				<div className={styles.head}>
					<div>
						<h2 className={styles.title}>问题反馈</h2>
						<p className={styles.subtitle}>
							遇到问题就写在这里，我们会带上最近的运行日志一起看；提交后会尽快处理。
						</p>
					</div>
					<button
						type="button"
						className={styles.close}
						aria-label="关闭"
						onClick={() => !busy && dismiss()}
					>
						<IconClose />
					</button>
				</div>

				{done !== null ? (
					<div className={styles.success}>
						<div className={styles.successMark}>✓</div>
						<div className={styles.successTitle}>反馈已提交</div>
						<p className={styles.successText}>
							编号 #{done}。文字、截图和日志都已经送到后台，处理进展会记在后台的「问题反馈」里。
						</p>
						<div className={styles.footer}>
							<button type="button" className={styles.ghost} onClick={dismiss}>
								关闭
							</button>
							<button
								type="button"
								className={styles.primary}
								onClick={() => {
									setDone(null);
									setError("");
								}}
							>
								再提交一条
							</button>
						</div>
					</div>
				) : (
					<>
						<div className={styles.body}>
							<div className={styles.row}>
								<span className={styles.label}>问题类型</span>
								<div className={styles.chips}>
									{CATEGORIES.map((c) => (
										<button
											key={c.key}
											type="button"
											className={
												category === c.key ? `${styles.chip} ${styles.chipOn}` : styles.chip
											}
											onClick={() => setCategory(c.key)}
										>
											{c.label}
										</button>
									))}
								</div>
							</div>

							<div className={styles.row}>
								<span className={styles.label}>问题描述</span>
								<textarea
									className={styles.textarea}
									value={content}
									rows={5}
									maxLength={5000}
									placeholder="哪一步出了问题？当时在做什么、期望什么、实际发生了什么。截图可以直接粘贴进来。"
									onChange={(e) => setContent(e.target.value)}
									onPaste={(e) => {
										const items = Array.from(e.clipboardData?.items || []);
										const imgs = items
											.filter((it) => it.kind === "file" && it.type.startsWith("image/"))
											.map((it) => it.getAsFile())
											.filter((f): f is File => Boolean(f));
										if (imgs.length) {
											e.preventDefault();
											void addFiles(imgs);
										}
									}}
								/>
							</div>

							<div className={styles.row}>
								<span className={styles.label}>截图</span>
								<div
									className={styles.shots}
									onDragOver={(e) => e.preventDefault()}
									onDrop={(e) => {
										e.preventDefault();
										void addFiles(e.dataTransfer.files);
									}}
								>
									{shots.map((s, i) => (
										<div key={`${s.name}-${i}`} className={styles.shot}>
											<img src={s.url} alt={s.name} />
											<button
												type="button"
												className={styles.shotDel}
												aria-label="移除截图"
												onClick={() => setShots((prev) => prev.filter((_, idx) => idx !== i))}
											>
												×
											</button>
										</div>
									))}
									{shots.length < MAX_IMAGES ? (
										<button
											type="button"
											className={styles.addShot}
											onClick={() => fileRef.current?.click()}
										>
											<IconClip />
											<span>添加截图 / 拖进来</span>
											<span className={styles.addHint}>最多 {MAX_IMAGES} 张</span>
										</button>
									) : null}
									<input
										ref={fileRef}
										type="file"
										accept="image/*"
										multiple
										hidden
										onChange={(e) => {
											if (e.target.files) void addFiles(e.target.files);
											e.target.value = "";
										}}
									/>
								</div>
							</div>

							<div className={styles.row}>
								<span className={styles.label}>运行日志</span>
								<div className={styles.logRow}>
									<label className={styles.switchLine}>
										<input
											type="checkbox"
											checked={includeLog}
											onChange={(e) => setIncludeLog(e.target.checked)}
										/>
										<span>自动附带最近的运行日志（排查问题最有用）</span>
									</label>
									<span className={styles.logMeta}>
										{logInfo ? `${kb(logInfo.size)} · ${logInfo.name}` : "读取中…"}
									</span>
								</div>
							</div>

							<div className={styles.row}>
								<span className={styles.label}>联系方式</span>
								<input
									className={styles.input}
									value={contact}
									placeholder="邮箱或手机号，方便回复你（可不填）"
									onChange={(e) => setContact(e.target.value)}
								/>
							</div>

							{error ? <div className={styles.error}>{error}</div> : null}
						</div>

						<div className={styles.footer}>
							<span className={styles.tip}>
								提交内容只用于排查问题；日志不含录制视频与课件内容。
							</span>
							<button type="button" className={styles.ghost} disabled={busy} onClick={dismiss}>
								取消
							</button>
							<button type="button" className={styles.primary} disabled={busy} onClick={submit}>
								{busy ? "提交中…" : "提交反馈"}
							</button>
						</div>
					</>
				)}
			</div>
			{overlay}
			{introOverlay}
		</div>
	);
}
