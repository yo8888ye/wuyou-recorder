// 「音频后期」检查器：录完之后的降噪 + 人声美化。
//
// 和录制时那道实时降噪分开：录制端只能看眼前这一包，事后可以把整段看一遍再定噪声谱，
// 所以这里能更狠，也能顺手把人声的温暖 / 清晰 / 空气感补齐、把弱的地方压上来。
//
// 处理完不覆盖原录像，产物写在旁边的 `.post.webm`，工程的 asset 指过去；
// 「还原原声」就是把指向改回来，原始录音一直在。

import { Loader2, RotateCcw, Sparkles, Square, Volume2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { toFileUrl } from "@/components/video-editor/projectPersistence";
import {
	type AudioPostParams,
	DEFAULT_AUDIO_POST,
	encodeWav16,
	processAudioPost,
} from "@/lib/ai-edition/audio/postProcess";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";

const PRESETS: Array<{ id: string; label: string; params: Partial<AudioPostParams> }> = [
	{ id: "light", label: "轻度", params: { alpha: 1.4, floorDb: -14, follow: 0.8, comp: 0.25 } },
	{ id: "std", label: "标准", params: DEFAULT_AUDIO_POST },
	{
		id: "strong",
		label: "强力",
		params: { alpha: 2.6, floorDb: -26, follow: 1.4, comp: 0.4, deEss: 0.45, highpassHz: 95 },
	},
	{
		id: "lect",
		label: "讲课",
		params: {
			alpha: 2.2,
			floorDb: -22,
			follow: 1.2,
			warmthDb: 2.5,
			clarityDb: 1.5,
			airDb: 2,
			comp: 0.5,
			highpassHz: 80,
			targetDb: -16,
		},
	},
];

const SLIDERS: Array<{
	key: keyof AudioPostParams;
	label: string;
	min: number;
	max: number;
	step: number;
	suffix?: string;
}> = [
	{ key: "alpha", label: "降噪力度 α", min: 1, max: 4, step: 0.1 },
	{ key: "floorDb", label: "保留底噪", min: -34, max: -8, step: 1, suffix: " dB" },
	{ key: "warmthDb", label: "温暖 160 Hz", min: 0, max: 5, step: 0.5, suffix: " dB" },
	{ key: "clarityDb", label: "清晰 2.6 kHz", min: 0, max: 5, step: 0.5, suffix: " dB" },
	{ key: "airDb", label: "空气感 9 kHz", min: 0, max: 6, step: 0.5, suffix: " dB" },
	{ key: "deEss", label: "去齿音", min: 0, max: 1, step: 0.05 },
	{ key: "comp", label: "压缩（更实）", min: 0, max: 1, step: 0.05 },
];

const PREVIEW_SECONDS = 20;

function mixdown(buffer: AudioBuffer): Float32Array {
	const out = new Float32Array(buffer.length);
	const channels = buffer.numberOfChannels;
	for (let c = 0; c < channels; c++) {
		const data = buffer.getChannelData(c);
		for (let i = 0; i < data.length; i++) out[i] += data[i] / channels;
	}
	return out;
}

async function decodeRecording(filePath: string): Promise<AudioBuffer> {
	const res = await fetch(toFileUrl(filePath));
	if (!res.ok) throw new Error(`读不到这条录像：${filePath}`);
	const bytes = await res.arrayBuffer();
	const ctx = new AudioContext();
	try {
		return await ctx.decodeAudioData(bytes);
	} finally {
		void ctx.close();
	}
}

/** 无声的录像：容器里根本没有音轨，或者音轨解不开。`decodeAudioData` 对这两种都只会
 *  抛 Chromium 自带的英文 `EncodingError`（"Unable to decode audio data"），直接透给老师
 *  看不懂，也不知道是自己点错了还是文件坏了。 */
function isNoAudioDecodeError(error: unknown): boolean {
	if (error instanceof DOMException && error.name === "EncodingError") return true;
	const message = error instanceof Error ? error.message : String(error ?? "");
	return /decode|decodeAudioData|EncodingError/i.test(message);
}

const NO_AUDIO_HINT = "这条录像没有音频轨道（是无声画面），没有可试听 / 可处理的声音";

export function AudioPostPane() {
	const document_ = useProjectStore((s) => s.document);
	const saveDocument = useProjectStore((s) => s.saveDocument);
	const assets = useMemo(
		() => (document_ ? document_.assets.filter((a) => a.kind === "video") : []),
		[document_],
	);

	const [params, setParams] = useState<AudioPostParams>(DEFAULT_AUDIO_POST);
	const [preset, setPreset] = useState<string>("std");
	const [checked, setChecked] = useState<Record<string, boolean>>({});
	const [busy, setBusy] = useState("");
	const [pct, setPct] = useState(0);
	const [playing, setPlaying] = useState<"orig" | "post" | "">("");
	// 试听 / 处理时才知道某条录像其实没有声音，记在本地，紧接着把按钮置灰：
	// 同一条再点一次只会重复同一个失败。
	const [silentIds, setSilentIds] = useState<Record<string, boolean>>({});
	const audioCtxRef = useRef<AudioContext | null>(null);
	const sourceRef = useRef<AudioBufferSourceNode | null>(null);

	const selection = useMemo(() => {
		const ids = assets.filter((a) => checked[a.id] !== false).map((a) => a.id);
		return ids;
	}, [assets, checked]);

	// 转录那次撞到过的「没有音轨」结论也复用：同一条录像不必再用一次解码去确认。
	const isSilent = useCallback(
		(asset: (typeof assets)[number]) =>
			Boolean(silentIds[asset.id]) ||
			asset.transcriptionFailure?.kind === "no-audio" ||
			asset.transcriptionFailure?.kind === "unsupported-audio",
		[silentIds],
	);
	const silentSelected = assets.filter((a) => selection.includes(a.id) && isSilent(a));

	const setParam = (key: keyof AudioPostParams, value: number) => {
		setParams((p) => ({ ...p, [key]: value }));
		setPreset("custom");
	};

	const applyPreset = (id: string) => {
		const found = PRESETS.find((p) => p.id === id);
		if (!found) return;
		setPreset(id);
		setParams({ ...DEFAULT_AUDIO_POST, ...found.params });
	};

	const stopPlayback = useCallback(() => {
		if (sourceRef.current) {
			try {
				sourceRef.current.stop();
			} catch {
				// 已经停了
			}
			sourceRef.current = null;
		}
		setPlaying("");
	}, []);

	// 试听：只处理前 20 秒，够听出底噪和人声的差别，又不用等整段。
	const preview = useCallback(
		async (which: "orig" | "post") => {
			if (playing === which) {
				stopPlayback();
				return;
			}
			stopPlayback();
			// 编辑界面正在播的话先按停：不然时间轴上的录像和这段试听会同时出声，
			// 听到的根本不是「处理后」那一条。（播放状态的唯一源是 store 的 playing。）
			if (useProjectStore.getState().playing) useProjectStore.getState().setPlaying(false);
			const asset = assets.find((a) => selection.includes(a.id)) ?? assets[0];
			if (!asset) {
				toast.error("这个工程里还没有录像");
				return;
			}
			if (isSilent(asset)) {
				toast.error(NO_AUDIO_HINT);
				return;
			}
			setBusy("preview");
			try {
				const decoded = await decodeRecording(asset.originalPath);
				const mono = mixdown(decoded);
				const slice = mono.slice(0, Math.min(mono.length, PREVIEW_SECONDS * decoded.sampleRate));
				const samples =
					which === "post" ? await processAudioPost(slice, decoded.sampleRate, params) : slice;
				const ctx = audioCtxRef.current ?? new AudioContext();
				audioCtxRef.current = ctx;
				if (ctx.state === "suspended") await ctx.resume();
				const buffer = ctx.createBuffer(1, samples.length, decoded.sampleRate);
				buffer.getChannelData(0).set(samples);
				const src = ctx.createBufferSource();
				src.buffer = buffer;
				src.connect(ctx.destination);
				src.onended = () => setPlaying("");
				src.start();
				sourceRef.current = src;
				setPlaying(which);
			} catch (error) {
				if (isNoAudioDecodeError(error)) {
					setSilentIds((prev) => ({ ...prev, [asset.id]: true }));
					toast.error(NO_AUDIO_HINT);
				} else {
					toast.error(error instanceof Error ? error.message : "试听失败");
				}
			} finally {
				setBusy("");
			}
		},
		[assets, selection, params, playing, stopPlayback, isSilent],
	);

	const restore = useCallback(async () => {
		if (!document_) return;
		const restored = document_.assets.map((a) =>
			a.audioPostOriginalPath
				? { ...a, originalPath: a.audioPostOriginalPath, audioPostOriginalPath: undefined }
				: a,
		);
		const changed = restored.some((a, i) => a.originalPath !== document_.assets[i].originalPath);
		if (!changed) {
			toast.info("这些录像现在就是原声");
			return;
		}
		const ok = await saveDocument({ ...document_, assets: restored }, { history: true });
		if (ok) toast.success("已还原成原始录音");
		else toast.error("保存失败");
	}, [document_, saveDocument]);

	const apply = useCallback(async () => {
		if (!document_ || selection.length === 0) {
			toast.error("先勾一条要处理的录像");
			return;
		}
		const mux = window.electronAPI?.muxPostAudio;
		if (!mux) {
			toast.error("这个版本缺少后期降噪的接口");
			return;
		}
		const targets = selection.filter((id) => {
			const asset = document_.assets.find((a) => a.id === id);
			return asset ? !isSilent(asset) : false;
		});
		if (targets.length === 0) {
			toast.error(NO_AUDIO_HINT);
			return;
		}
		// 处理时也按停：跑 DSP 期间让时间轴继续播既吵又会跟新产物抢声。
		stopPlayback();
		if (useProjectStore.getState().playing) useProjectStore.getState().setPlaying(false);
		setBusy("apply");
		setPct(0);
		const nextAssets = [...document_.assets];
		let done = 0;
		try {
			for (const id of targets) {
				const index = nextAssets.findIndex((a) => a.id === id);
				if (index < 0) continue;
				const asset = nextAssets[index];
				setBusy(`apply:${asset.label}`);
				const decoded = await decodeRecording(asset.originalPath);
				const mono = mixdown(decoded);
				const processed = await processAudioPost(mono, decoded.sampleRate, params, (p) => {
					setPct((done + p.value) / targets.length);
				});
				const result = await mux(asset.originalPath, encodeWav16(processed, decoded.sampleRate));
				if (!result.success || !result.path) throw new Error(result.message ?? "合回音轨失败");
				nextAssets[index] = {
					...asset,
					audioPostOriginalPath: asset.audioPostOriginalPath ?? asset.originalPath,
					originalPath: result.path,
				};
				done += 1;
				setPct(done / targets.length);
			}
			const ok = await saveDocument({ ...document_, assets: nextAssets }, { history: true });
			if (!ok) throw new Error("工程保存失败");
			toast.success(`已处理 ${done} 条录像，原声还在「还原原声」里`);
		} catch (error) {
			if (isNoAudioDecodeError(error)) toast.error(NO_AUDIO_HINT);
			else toast.error(error instanceof Error ? error.message : "处理失败");
		} finally {
			setBusy("");
			setPct(0);
		}
	}, [document_, selection, params, saveDocument, stopPlayback, isSilent]);

	// 反过来也一样：用户在时间轴上按了播放，试听就停，否则又会两路声音叠在一起。
	const timelinePlaying = useProjectStore((s) => s.playing);
	useEffect(() => {
		if (timelinePlaying) stopPlayback();
	}, [timelinePlaying, stopPlayback]);

	const hasRestorable = Boolean(document_?.assets.some((a) => a.audioPostOriginalPath));
	const processing = busy !== "" && busy !== "preview";
	const previewAsset = assets.find((a) => selection.includes(a.id)) ?? assets[0];
	const previewSilent = previewAsset ? isSilent(previewAsset) : false;
	// 勾的全是无声录像时，「处理并应用」也没有意义：禁掉，并在下面写清原因。
	const nothingToProcess = assets.length === 0 || (selection.length > 0 && silentSelected.length === selection.length);

	return (
		// 检查器这块是浮在时间轴上方的，本身不给滚动的话最后一段（试听）会被时间轴挡住。
		// flex:1 + minHeight:0 + overflowY:auto，让内容在这块面板自己的高度里滚。
		<div
			style={{
				flex: 1,
				minHeight: 0,
				overflowY: "auto",
				overflowX: "hidden",
				display: "flex",
				flexDirection: "column",
				gap: 14,
				padding: "4px 14px 18px",
			}}
		>
			{/* 336px 宽的面板里标题和说明挤一行会把说明折两行、又被顶边裁掉，说明单独放下面一行。 */}
			<div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
				<div style={{ display: "flex", alignItems: "center", gap: 7, color: "#12326B" }}>
					<Sparkles size={15} />
					<span style={{ fontSize: 14, fontWeight: 600 }}>音频后期</span>
				</div>
				<span style={{ fontSize: 12.5, lineHeight: 1.5, color: "#6B7C9B" }}>
					降噪 + 人声美化，处理当前工程里的录像
				</span>
			</div>

			<section style={sectionStyle}>
				<div style={sectionTitle}>处理哪几条</div>
				{assets.length === 0 ? (
					<span style={{ fontSize: 13, color: "#6B7C9B" }}>这个工程里还没有录像</span>
				) : (
					assets.map((a) => (
						<label
							key={a.id}
							style={{
								display: "flex",
								alignItems: "center",
								gap: 8,
								fontSize: 13.5,
								padding: "3px 0",
							}}
						>
							<input
								type="checkbox"
								checked={checked[a.id] !== false}
								onChange={(e) => setChecked((c) => ({ ...c, [a.id]: e.target.checked }))}
							/>
							<span
								style={{
									flex: 1,
									overflow: "hidden",
									textOverflow: "ellipsis",
									whiteSpace: "nowrap",
								}}
							>
								{a.label}
							</span>
							<span style={{ fontSize: 12, color: isSilent(a) ? "#B4690E" : "#6B7C9B" }}>
								{isSilent(a)
									? "无声画面 · 跳过"
									: a.audioPostOriginalPath
										? "已处理"
										: Math.round(a.durationSec ?? 0) + " 秒"}
							</span>
						</label>
					))
				)}
			</section>

			<section style={sectionStyle}>
				<div style={sectionTitle}>预设</div>
				<div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0,1fr))", gap: 6 }}>
					{PRESETS.map((p) => (
						<button
							key={p.id}
							type="button"
							onClick={() => applyPreset(p.id)}
							style={{
								...chipStyle,
								background: preset === p.id ? "#1B5CE0" : "#fff",
								color: preset === p.id ? "#fff" : "#33445F",
								borderColor: preset === p.id ? "#1B5CE0" : "#E2EAF7",
							}}
						>
							{p.label}
						</button>
					))}
				</div>
			</section>

			<section style={sectionStyle}>
				<div style={sectionTitle}>参数</div>
				{SLIDERS.map((s) => (
					<div key={s.key} style={{ margin: "8px 0 2px" }}>
						<div
							style={{
								display: "flex",
								justifyContent: "space-between",
								fontSize: 13.5,
								color: "#33445F",
							}}
						>
							<span>{s.label}</span>
							<span style={valueStyle}>
								{Number(params[s.key]).toFixed(s.step < 1 ? 2 : 0)}
								{s.suffix ?? ""}
							</span>
						</div>
						<input
							type="range"
							className="postRange"
							min={s.min}
							max={s.max}
							step={s.step}
							value={params[s.key]}
							onChange={(e) => setParam(s.key, Number(e.target.value))}
							style={{
								// 已填充部分的百分比，交给 CSS 变量给轨道画蓝条
								["--p" as string]: `${(((params[s.key] - s.min) / (s.max - s.min)) * 100).toFixed(1)}%`,
							}}
						/>
					</div>
				))}
			</section>

			<section style={sectionStyle}>
				<div style={sectionTitle}>试听（前 {PREVIEW_SECONDS} 秒）</div>
				<div style={{ display: "flex", gap: 8 }}>
					<button
						type="button"
						onClick={() => void preview("orig")}
						disabled={previewSilent || busy !== ""}
						style={{
							...btnStyle,
							opacity: previewSilent || busy !== "" ? 0.55 : 1,
						}}
					>
						<Volume2 size={13} /> {playing === "orig" ? "先停一下" : "原始"}
					</button>
					<button
						type="button"
						onClick={() => void preview("post")}
						disabled={previewSilent || busy !== ""}
						style={{
							...btnStyle,
							borderColor: "#1B5CE0",
							color: "#1B5CE0",
							opacity: previewSilent || busy !== "" ? 0.55 : 1,
						}}
					>
						<Volume2 size={13} /> {playing === "post" ? "先停一下" : "处理后"}
					</button>
				</div>
				{previewSilent ? (
					<div style={{ fontSize: 12.5, color: "#B4690E", marginTop: 8, lineHeight: 1.5 }}>
						{NO_AUDIO_HINT}。想让录像有声音，录制时请在「录什么」里打开麦克风。
					</div>
				) : null}
				<div style={{ fontSize: 12.5, color: "#6B7C9B", marginTop: 8, lineHeight: 1.5 }}>
					处理后这一段会按当前参数跑一遍；觉得闷就把「保留底噪」往回拉，觉得吵就往 −26 dB 走。
				</div>
			</section>

			<section style={{ ...sectionStyle, marginBottom: 0 }}>
				<button
					type="button"
					onClick={() => void apply()}
					disabled={processing || nothingToProcess}
					style={{ ...primaryStyle, opacity: processing || nothingToProcess ? 0.6 : 1 }}
				>
					{processing ? <Loader2 size={14} className="animate-spin" /> : null}
					<span style={{ marginLeft: processing ? 6 : 0 }}>
						{processing
							? busy.startsWith("apply:")
								? `正在处理 ${busy.slice(6)}`
								: "处理中"
							: "处理并应用到工程"}
					</span>
				</button>
				{processing ? (
					<div
						style={{
							height: 4,
							borderRadius: 3,
							background: "#E6EEFB",
							marginTop: 8,
							overflow: "hidden",
						}}
					>
						<div
							style={{
								height: "100%",
								width: `${Math.round(pct * 100)}%`,
								background: "linear-gradient(90deg,#3F7BFF,#1B5CE0)",
							}}
						/>
					</div>
				) : null}
				<button
					type="button"
					onClick={() => void restore()}
					disabled={!hasRestorable || processing}
					style={{
						...btnStyle,
						marginTop: 8,
						width: "100%",
						justifyContent: "center",
						opacity: hasRestorable ? 1 : 0.5,
					}}
				>
					<RotateCcw size={13} /> 还原原声
				</button>
				<div style={{ fontSize: 12.5, color: "#6B7C9B", marginTop: 8, lineHeight: 1.5 }}>
					处理不会改原文件：新声音写在录像旁边的 <code>.post</code> 文件里，导出和预览都用它。
					整段大约 1 分钟音频 2 秒，跑在本机。
				</div>
			</section>

			{playing ? (
				<button
					type="button"
					onClick={stopPlayback}
					style={{ ...btnStyle, justifyContent: "center" }}
				>
					<Square size={12} /> 停止试听
				</button>
			) : null}
		</div>
	);
}

const sectionStyle: React.CSSProperties = {
	background: "#fff",
	border: "1px solid #E2EAF7",
	borderRadius: 12,
	padding: 10,
};
const sectionTitle: React.CSSProperties = {
	fontSize: 12.5,
	color: "#6B7C9B",
	letterSpacing: 0.4,
	marginBottom: 6,
};
const valueStyle: React.CSSProperties = {
	fontSize: 12.5,
	color: "#1B5CE0",
	background: "#E8F0FF",
	borderRadius: 999,
	padding: "0 8px",
};
const chipStyle: React.CSSProperties = {
	fontSize: 13,
	padding: "6px 0",
	borderRadius: 9,
	border: "1px solid #E2EAF7",
	background: "#fff",
	cursor: "pointer",
};
const btnStyle: React.CSSProperties = {
	display: "inline-flex",
	alignItems: "center",
	gap: 6,
	fontSize: 13.5,
	padding: "8px 10px",
	borderRadius: 10,
	border: "1px solid #E2EAF7",
	background: "#fff",
	color: "#12326B",
	cursor: "pointer",
};
const primaryStyle: React.CSSProperties = {
	display: "flex",
	alignItems: "center",
	justifyContent: "center",
	width: "100%",
	padding: "10px 12px",
	borderRadius: 11,
	border: 0,
	background: "linear-gradient(135deg,#1B5CE0,#3F7BFF)",
	color: "#fff",
	fontWeight: 600,
	fontSize: 14,
	cursor: "pointer",
};
