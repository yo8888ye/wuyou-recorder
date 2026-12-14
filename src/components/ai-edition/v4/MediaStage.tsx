import {
	ArrowDown,
	CornerDownLeft,
	LayoutGrid,
	List,
	Plus,
	RotateCw,
	Search,
	Smartphone,
	X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Tooltip } from "@/components/ui/tooltip";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { toFileUrl } from "@/components/video-editor/projectPersistence";
import { VOCABULARY_MAX_CHARS, withVocabulary } from "@/lib/ai-edition/document/transcript";
import type { AxcutAsset, AxcutTranscript, TranscriptLanguageCode } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import {
	useAssetTranscriptions,
	useTranscriptionStore,
} from "@/lib/ai-edition/store/transcriptionStore";
import { isStillAsset } from "@/lib/ai-edition/timeline/clip-parts";
import { formatSeconds } from "@/lib/ai-edition/timeline/format";
import {
	languageLabel,
	sortedLanguageOptions,
} from "@/lib/ai-edition/transcription/languageLabels";
import {
	type AssetTranscriptionView,
	isSilentFailure,
	transcriptHasSpeech,
	transcriptionFailureHintKey,
} from "@/lib/ai-edition/transcription/status";
import { formatBytes } from "@/utils/formatBytes";
import {
	TranscriptionProgressBar,
	TranscriptionStatusDot,
	useTranscriptionLabel,
} from "../TranscriptionStatus";
import styles from "./EditorShellV4.module.css";

const ASSET_MIME = "application/x-axcut-asset";

type MediaFilter = "all" | "video" | "still" | "phone" | "untranscribed";

function basename(path: string): string {
	return path.split(/[\\/]/).pop() ?? path;
}

/** Which rig shot this clip. The document carries no source field, so the label
 *  and the file name are the only evidence we have — recorded clips land as
 *  `recording-<ts>.mp4` (screen) with a `-webcam` sidecar, phone frames arrive
 *  through the wireless link and say so in the label. */
type AssetSource = "screen" | "camera" | "phone" | "import" | "picture";

export function assetSource(asset: AxcutAsset): AssetSource {
	const hay = `${asset.label} ${asset.originalPath}`.toLowerCase();
	if (isStillAsset(asset)) return "picture";
	if (hay.includes("手机") || hay.includes("phone") || hay.includes("wireless")) return "phone";
	if (hay.includes("-webcam") || hay.includes("摄像头")) return "camera";
	if (hay.includes("recording-") || hay.includes("screen") || hay.includes("屏幕")) return "screen";
	return "import";
}

function sourceKey(source: AssetSource): string {
	switch (source) {
		case "screen":
			return "mediaStage.sourceScreen";
		case "camera":
			return "mediaStage.sourceCamera";
		case "phone":
			return "mediaStage.sourcePhone";
		case "picture":
			return "mediaStage.sourcePicture";
		default:
			return "mediaStage.sourceImport";
	}
}

export function detectedLanguageForTranscript(transcript: AxcutTranscript | null): string | null {
	if (!transcript || transcript.language === "auto" || !transcriptHasSpeech(transcript)) {
		return null;
	}
	return transcript.language;
}

export async function addSelectedAssetToTimeline(
	selected: Pick<AxcutAsset, "id" | "label" | "originalPath"> | null,
	onAddToTimeline: (assetId: string) => Promise<void>,
	onSuccess: (label: string) => void,
): Promise<void> {
	if (!selected) return;
	await onAddToTimeline(selected.id);
	onSuccess(selected.label || basename(selected.originalPath));
}

/** A frame of the clip itself. The media fragment asks Chromium for the first
 *  decodable moment, so a card shows the classroom, not a gradient standing in
 *  for one. Stills go through <img> — a <video> would never paint a frame. */
function AssetThumb({
	asset,
	className,
}: {
	asset: AxcutAsset;
	className: string;
}) {
	if (isStillAsset(asset)) {
		return <img className={className} src={toFileUrl(asset.originalPath)} alt="" loading="lazy" />;
	}
	return (
		<video
			className={className}
			src={`${toFileUrl(asset.originalPath)}#t=0.15`}
			muted
			preload="metadata"
			playsInline
		/>
	);
}

export function MediaStage({
	onAddToTimeline,
	onCollectFromPhone,
}: {
	onAddToTimeline: (assetId: string) => Promise<void>;
	/** 「从手机收」: the library's own entry to the phone link panel, so a shot
	 *  taken on the phone can land here without leaving the library first. */
	onCollectFromPhone?: () => void;
}) {
	const t = useScopedT("editor");
	const { locale } = useI18n();
	const projectId = useProjectStore((s) => s.projectId);
	const document = useProjectStore((s) => s.document);
	const addAsset = useProjectStore((s) => s.addAsset);
	const saveDocument = useProjectStore((s) => s.saveDocument);
	const vocabularySave = useRef<Promise<boolean>>(undefined);
	// Transcripts are produced in the background as soon as a media lands here
	// (see transcriptionStore) — this stage only reports where each one is at,
	// and lets the user force a re-run in another language.
	const transcriptions = useAssetTranscriptions();
	const requestTranscription = useTranscriptionStore((s) => s.request);
	const transcriptionLabel = useTranscriptionLabel();
	const [query, setQuery] = useState("");
	const [busy, setBusy] = useState(false);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [detailOpen, setDetailOpen] = useState(false);
	const [view, setView] = useState<"grid" | "list">("grid");
	const [filter, setFilter] = useState<MediaFilter>("all");
	// "最近加入优先": the document appends as it imports, so newest is simply last.
	const [recentFirst, setRecentFirst] = useState(true);
	const searchRef = useRef<HTMLInputElement>(null);
	const [lang, setLang] = useState<TranscriptLanguageCode>("auto");
	const regenLanguageOptions = useMemo(
		() => sortedLanguageOptions(locale, t("mediaStage.auto")),
		[locale, t],
	);

	// Video only — this stage arranges clips. Imported audio (issue #350) is a
	// timeline overlay added from the timeline toolbar, not a clip, so it never
	// appears in this list.
	const assets = (document?.assets ?? []).filter((a) => a.kind !== "audio");
	const statusOf = (asset: AxcutAsset): AssetTranscriptionView =>
		transcriptions[asset.id] ?? { assetId: asset.id, status: "idle" };
	const untranscribed = (asset: AxcutAsset): boolean => {
		if (isStillAsset(asset)) return false;
		const status = statusOf(asset).status;
		return status === "idle" || status === "failed";
	};
	const counts = useMemo(
		() => ({
			all: assets.length,
			video: assets.filter((a) => !isStillAsset(a) && assetSource(a) !== "phone").length,
			still: assets.filter((a) => isStillAsset(a)).length,
			phone: assets.filter((a) => assetSource(a) === "phone").length,
			untranscribed: assets.filter(untranscribed).length,
		}),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[assets, transcriptions],
	);
	const filtered = useMemo(
		() =>
			(assets.filter((a) => {
				if (filter === "video" && (isStillAsset(a) || assetSource(a) === "phone")) return false;
				if (filter === "still" && !isStillAsset(a)) return false;
				if (filter === "phone" && assetSource(a) !== "phone") return false;
				if (filter === "untranscribed" && !untranscribed(a)) return false;
				if (!query) return true;
				return `${a.label} ${a.originalPath}`.toLowerCase().includes(query.toLowerCase());
			}) as AxcutAsset[]).sort((a, b) => {
				if (!recentFirst) return 0;
				// Newest first; the list is the only ordering the document records.
				const ia = assets.indexOf(a);
				const ib = assets.indexOf(b);
				return ib - ia;
			}),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[assets, filter, query, transcriptions, recentFirst],
	);
	const totalBytes = assets.reduce((sum, a) => sum + (a.sizeBytes ?? 0), 0);
	// What the strip at the bottom reports: the library's size and how much of it
	// already sits on the timeline (a clip count, not a duration — the footer's job
	// is orientation, not accounting).
	const clipCount = document?.timeline?.clips?.length ?? 0;
	const selected = assets.find((a) => a.id === selectedId) ?? null;
	const transcript = selected
		? (document?.transcripts?.find((t) => t.assetId === selected.id) ?? null)
		: null;
	const detectedLanguage = detectedLanguageForTranscript(transcript);
	const selectedTranscription: AssetTranscriptionView = selected
		? statusOf(selected)
		: { assetId: "", status: "idle" };
	const selectedBusy =
		selectedTranscription.status === "running" || selectedTranscription.status === "queued";
	const failureHintKey = selectedTranscription.failure
		? transcriptionFailureHintKey(selectedTranscription.failure)
		: null;

	const handleImport = async () => {
		if (!projectId) {
			toast.error(t("mediaStage.openProjectFirst"));
			return;
		}
		const picker = await window.electronAPI?.openVideoFilePicker();
		if (picker && !picker.success && picker.message) {
			// An image that could not be made into a clip, or a file that cannot be read.
			toast.error(t("mediaStage.couldNotAddAsset"), { description: picker.message });
			return;
		}
		if (!picker?.success || !picker.path) return;
		setBusy(true);
		try {
			const label = picker.name || basename(picker.path);
			await addAsset(picker.path, label);
			toast.success(t("mediaStage.added", { label }));
		} catch (err) {
			toast.error(t("mediaStage.couldNotAddAsset"), {
				description: err instanceof Error ? err.message : String(err),
			});
		} finally {
			setBusy(false);
		}
	};

	const openDetail = (asset: AxcutAsset) => {
		setSelectedId(asset.id);
		setDetailOpen(true);
	};

	const addSelectedToTimeline = () => {
		void addSelectedAssetToTimeline(selected, onAddToTimeline, (label) => {
			toast.success(t("mediaStage.addedToTimeline", { label }));
		}).catch(() => undefined);
	};

	const addToTimeline = (asset: AxcutAsset) => {
		void addSelectedAssetToTimeline(asset, onAddToTimeline, (label) => {
			toast.success(t("mediaStage.addedToTimeline", { label }));
		}).catch(() => undefined);
	};

	const statusText = (asset: AxcutAsset): string => {
		if (isStillAsset(asset)) return t("mediaStage.noAudioStill");
		const view = statusOf(asset);
		if (isSilentFailure(view)) return t("mediaStage.noSpeechShort");
		if (view.status === "ready") return t("mediaStage.transcriptReady");
		if (view.status === "running" || view.status === "queued")
			return transcriptionLabel(view);
		if (view.status === "failed") return t("mediaStage.failedShort");
		return t("mediaStage.notRecognized");
	};

	const statusColor = (asset: AxcutAsset): string => {
		if (isStillAsset(asset)) return "var(--muted)";
		const view = statusOf(asset);
		if (isSilentFailure(view)) return "var(--warn, #B26B00)";
		if (view.status === "ready") return "var(--success)";
		if (view.status === "failed") return "var(--danger)";
		if (view.status === "running" || view.status === "queued") return "var(--accent)";
		return "var(--muted-2, var(--muted))";
	};

	const filters: { key: MediaFilter; label: string; count: number }[] = [
		{ key: "all", label: t("mediaStage.filterAll"), count: counts.all },
		{ key: "video", label: t("mediaStage.filterVideo"), count: counts.video },
		{ key: "still", label: t("mediaStage.filterStill"), count: counts.still },
		{ key: "phone", label: t("mediaStage.filterPhone"), count: counts.phone },
		{
			key: "untranscribed",
			label: t("mediaStage.filterUntranscribed"),
			count: counts.untranscribed,
		},
	];

	return (
		<div className={styles.mediaStage}>
			<div className={styles.mediaInner}>
				<div className={styles.msHead}>
					<div style={{ minWidth: 0 }}>
						<div className={styles.msTitle}>{t("mediaStage.library")}</div>
						<div className={styles.msSub}>
							{assets.length} {t("mediaStage.itemsUnit")} · {formatBytes(totalBytes)} ·{" "}
							{t("mediaStage.librarySub")}
						</div>
					</div>
					<div className={styles.msActions}>
						<div className={styles.msSearch}>
							<Search size={14} style={{ color: "var(--muted)", flexShrink: 0 }} />
							<input
								ref={searchRef}
								value={query}
								onChange={(e) => setQuery(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Escape") setQuery("");
								}}
								placeholder={t("mediaStage.searchPlaceholder")}
							/>
							<kbd className={styles.msSearchKey}>/</kbd>
						</div>
						<div className={styles.msSeg}>
							<button
								type="button"
								data-on={view === "grid"}
								title={t("mediaStage.viewGrid")}
								onClick={() => setView("grid")}
							>
								<LayoutGrid size={15} />
							</button>
							<button
								type="button"
								data-on={view === "list"}
								title={t("mediaStage.viewList")}
								onClick={() => setView("list")}
							>
								<List size={15} />
							</button>
						</div>
						<button
							type="button"
							className={styles.msGhost}
							onClick={onCollectFromPhone}
							disabled={!onCollectFromPhone}
						>
							<Smartphone size={14} />
							{t("mediaStage.collectFromPhone")}
						</button>
						<button
							type="button"
							className={styles.msPrimary}
							onClick={handleImport}
							disabled={!projectId || busy}
						>
							<Plus size={14} />
							{t("mediaStage.importMedia")}
						</button>
					</div>
				</div>

				<div className={styles.msFilters}>
					{filters.map((f) => (
						<button
							type="button"
							key={f.key}
							className={styles.msChip}
							data-on={filter === f.key}
							onClick={() => setFilter(f.key)}
						>
							{f.label} {f.count}
						</button>
					))}
					<label className={styles.msSort}>
						<input
							type="checkbox"
							checked={recentFirst}
							onChange={(e) => setRecentFirst(e.target.checked)}
						/>
						{t("mediaStage.recentFirst")}
					</label>
				</div>

				<div className={styles.mediaCols}>
					<div className={styles.mediaListCol}>
						{filtered.length === 0 ? (
							<div className={styles.msEmpty}>
								<div className={styles.msEmptyTitle}>
									{assets.length === 0
										? t("mediaStage.emptyTitle")
										: t("mediaStage.noResultTitle")}
								</div>
								<p className={styles.msEmptyHint}>
									{assets.length === 0
										? t("mediaStage.emptyHint")
										: t("mediaStage.noResultHint")}
								</p>
							</div>
						) : view === "grid" ? (
							<div
								className={styles.mediaGrid}
							>
								{filtered.map((asset) => (
									<button
										type="button"
										key={asset.id}
										draggable
										className={styles.msCard}
										data-on={asset.id === selectedId}
										title={asset.originalPath}
										onDragStart={(e) => {
											e.dataTransfer.setData(ASSET_MIME, asset.id);
											e.dataTransfer.effectAllowed = "copy";
										}}
										onClick={() => openDetail(asset)}
									>
										<div className={styles.msThumb}>
											<AssetThumb asset={asset} className={styles.msThumbMedia} />
											<span className={styles.msBadge}>
												{t(sourceKey(assetSource(asset)))}
											</span>
											<span className={styles.msDur}>
												{formatSeconds(asset.durationSec ?? 0)}
											</span>
											<span
												role="button"
												tabIndex={-1}
												className={styles.msAdd}
												title={t("mediaStage.addToTimeline")}
												onClick={(e) => {
													e.stopPropagation();
													addToTimeline(asset);
												}}
											>
												<Plus size={13} />
											</span>
										</div>
										<div className={styles.msMeta}>
											<div className={styles.msName}>
												{asset.label || basename(asset.originalPath)}
											</div>
											<div className={styles.msStats}>
												{asset.video?.width ? (
													<span>
														{asset.video.width}×{asset.video.height}
													</span>
												) : null}
												<span>{formatBytes(asset.sizeBytes)}</span>
												<span
													className={styles.msDot}
													style={{ background: statusColor(asset) }}
												/>
												<span>{statusText(asset)}</span>
											</div>
										</div>
									</button>
								))}
							</div>
						) : (
							<div className={styles.msRowList}>
								{filtered.map((asset) => (
									<button
										type="button"
										key={asset.id}
										draggable
										className={styles.msRow}
										data-on={asset.id === selectedId}
										onDragStart={(e) => {
											e.dataTransfer.setData(ASSET_MIME, asset.id);
											e.dataTransfer.effectAllowed = "copy";
										}}
										onClick={() => openDetail(asset)}
									>
										<span className={styles.msRowThumb}>
											<AssetThumb asset={asset} className={styles.msThumbMedia} />
										</span>
										<span style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
											<span className={styles.msName}>
												{asset.label || basename(asset.originalPath)}
											</span>
											<span className={styles.msStats}>
												{t(sourceKey(assetSource(asset)))}
												<span>·</span>
												{formatSeconds(asset.durationSec ?? 0)}
												<span>·</span>
												{formatBytes(asset.sizeBytes)}
											</span>
										</span>
										<span
											className={styles.msStats}
											style={{ color: statusColor(asset), flexShrink: 0 }}
										>
											{statusText(asset)}
										</span>
										<span
											role="button"
											tabIndex={-1}
											className={styles.msRowAdd}
											title={t("mediaStage.addToTimeline")}
											onClick={(e) => {
												e.stopPropagation();
												addToTimeline(asset);
											}}
										>
											<Plus size={13} />
										</span>
									</button>
								))}
							</div>
						)}

						{filtered.length > 0 ? (
							<div className={styles.msHints}>
								<span>
									<ArrowDown size={12} />
									{t("mediaStage.hintDrag")}
								</span>
								<span>
									<CornerDownLeft size={12} />
									{t("mediaStage.hintEnter")}
								</span>
								<span>
									<Smartphone size={12} />
									{t("mediaStage.hintPhone")}
								</span>
							</div>
						) : null}
					</div>

					{detailOpen && selected ? (
						<div className={styles.mediaDetail}>
							<div className={styles.msDetailHead}>
								<h2
									style={{
										margin: 0,
										fontSize: 16.5,
										fontWeight: 700,
										color: "var(--fg-emphasis)",
										letterSpacing: "-0.01em",
									}}
								>
									{selected.label || basename(selected.originalPath)}
								</h2>
								<button
									type="button"
									title={t("mediaStage.close")}
									aria-label={t("mediaStage.close")}
									onClick={() => setDetailOpen(false)}
									style={{
										width: 26,
										height: 26,
										display: "grid",
										placeItems: "center",
										borderRadius: 8,
										color: "var(--muted)",
										background: "transparent",
										border: 0,
										cursor: "pointer",
										flexShrink: 0,
									}}
								>
									<X size={15} />
								</button>
							</div>
							<div className={styles.msDetailPath}>{selected.originalPath}</div>

							<div className={styles.msPreview}>
								<AssetThumb asset={selected} className={styles.msThumbMedia} />
							</div>

							<div className={styles.msInfo}>
								<div>
									<span>{t("mediaStage.infoResolution")}</span>
									<b>
										{selected.video?.width
											? `${selected.video.width}×${selected.video.height}`
											: "—"}
									</b>
								</div>
								<div>
									<span>{t("mediaStage.infoSize")}</span>
									<b>{formatBytes(selected.sizeBytes)}</b>
								</div>
								<div>
									<span>{t("mediaStage.infoSource")}</span>
									<b>{t(sourceKey(assetSource(selected)))}</b>
								</div>
								<div>
									<span>{t("mediaStage.infoDuration")}</span>
									<b>{formatSeconds(selected.durationSec ?? 0)}</b>
								</div>
							</div>

							{isStillAsset(selected) ? null : (
								<>
									<div className={styles.msStatusRow}>
										<span
											style={{
												display: "inline-flex",
												alignItems: "center",
												gap: 6,
												padding: "5px 10px 5px 8px",
												borderRadius: 9999,
												// A silent recording reads as a verdict about the media, not as a
												// broken run, so it keeps the neutral accent rather than the danger
												// red the engine failures get (issue #628).
												background:
													selectedTranscription.status === "failed" &&
													!isSilentFailure(selectedTranscription)
														? "var(--danger-soft)"
														: selectedTranscription.status === "ready"
															? "var(--success-soft)"
															: "var(--accent-soft)",
												color:
													selectedTranscription.status === "failed" &&
													!isSilentFailure(selectedTranscription)
														? "var(--danger)"
														: selectedTranscription.status === "ready"
															? "var(--success)"
															: "var(--accent)",
												fontSize: 12,
												fontWeight: 600,
											}}
										>
											<TranscriptionStatusDot view={selectedTranscription} size={5} />
											{transcriptionLabel(selectedTranscription)}
										</span>
										{detectedLanguage ? (
											<span
												style={{
													display: "inline-flex",
													alignItems: "center",
													padding: "5px 10px",
													borderRadius: 9999,
													background: "var(--success-soft)",
													color: "var(--success)",
													fontSize: 12,
													fontWeight: 600,
												}}
											>
												{t("mediaStage.detectedLanguage", {
													language: languageLabel(detectedLanguage, locale),
												})}
											</span>
										) : null}
									</div>

									{/* Renders itself away — spacing included — unless the run reports progress. */}
									<TranscriptionProgressBar view={selectedTranscription} />

									{selectedTranscription.failure ? (
										<p
											style={{
												margin: "-8px 0 16px",
												fontSize: 12,
												lineHeight: 1.5,
												color: "var(--muted)",
											}}
										>
											{failureHintKey ? t(failureHintKey) : selectedTranscription.failure.message}
										</p>
									) : null}

									<div className={styles.msTranscript}>
										{transcript ? (
											(transcript.segments ?? []).some((seg) => seg.text.trim()) ? (
												(transcript.segments ?? [])
													.filter((seg) => seg.kind !== "silence" && seg.text.trim())
													.map((seg) => (
														<div key={seg.id} className={styles.msLine}>
															<span className={styles.msLineTime}>
																{formatSeconds(seg.startSec)}
															</span>
															<span>{seg.text}</span>
														</div>
													))
											) : (
												<div className={styles.msLineEmpty}>
													{t("mediaStage.transcriptEmpty")}
												</div>
											)
										) : (
											<div className={styles.msLineEmpty}>
												{selectedBusy
													? transcriptionLabel(selectedTranscription)
													: isSilentFailure(selectedTranscription)
														? t("mediaStage.noAudioTrackHint")
														: selectedTranscription.status === "failed"
															? t("mediaStage.generationFailedHint")
															: t("mediaStage.notGeneratedHint")}
											</div>
										)}
									</div>

									{/* Project-wide: whisper's initial prompt for every run (issue #1023).
							    Uncontrolled and keyed on the saved value, so an undo that restores
							    an older list shows it; the save happens on blur, one undo step. */}
									<label style={{ display: "block", margin: "14px 0 12px" }}>
										<span
											style={{
												display: "block",
												fontSize: 12.5,
												fontWeight: 600,
												color: "var(--fg-2)",
												marginBottom: 6,
											}}
										>
											{t("mediaStage.namesAndTerms")}
										</span>
										<textarea
											key={`${document?.project.id}:${document?.project.vocabulary ?? ""}`}
											defaultValue={document?.project.vocabulary ?? ""}
											maxLength={VOCABULARY_MAX_CHARS}
											rows={2}
											spellCheck={false}
											onBlur={(e) => {
												// The latest document, not the render's: a save replaces the whole
												// document, so a stale one would undo a transcript written meanwhile.
												const latest = useProjectStore.getState().document;
												const next = latest && withVocabulary(latest, e.target.value);
												if (next) vocabularySave.current = saveDocument(next, { history: true });
											}}
											style={{
												width: "100%",
												padding: "8px 10px",
												borderRadius: 9,
												border: "1px solid var(--border)",
												background: "var(--surface-2)",
												color: "var(--fg)",
												fontSize: 12.5,
												lineHeight: 1.5,
												resize: "vertical",
												outline: "none",
											}}
										/>
									</label>

									<div style={{ marginBottom: 12 }}>
										<div
											style={{
												fontSize: 12.5,
												fontWeight: 600,
												color: "var(--fg-2)",
												marginBottom: 6,
											}}
										>
											{t("mediaStage.regenerateAs")}
										</div>
										<div style={{ display: "flex", gap: 8 }}>
											<select
												value={lang}
												onChange={(e) => setLang(e.target.value as TranscriptLanguageCode)}
												style={{
													flex: 1,
													minWidth: 0,
													height: 36,
													padding: "0 10px",
													borderRadius: 9,
													border: "1px solid var(--border)",
													background: "var(--surface-2)",
													color: "var(--fg)",
													fontSize: 12.5,
													fontWeight: 500,
													outline: "none",
												}}
											>
												{regenLanguageOptions.map(({ code, label }) => (
													<option key={code} value={code}>
														{label}
													</option>
												))}
											</select>
											{/* A bare refresh icon beside a language list: the tip says what it redoes. */}
											<Tooltip content={t("mediaStage.regenerateTip")}>
												<button
													type="button"
													aria-label={t("mediaStage.regenerate")}
													// `aria-disabled`, not `disabled`: a natively disabled button cannot take focus or
													// open its tooltip. It does nothing while a transcription runs.
													aria-disabled={selectedBusy || undefined}
													onClick={
														selectedBusy
															? undefined
															: async () => {
																	// Clicking here blurs the terms field, whose save is still in
																	// flight: the run must read the terms it just saved, so a failed
																	// save (already toasted) runs nothing.
																	const saving = vocabularySave.current;
																	vocabularySave.current = undefined;
																	if ((await saving) === false) return;
																	void requestTranscription(selected.id, lang);
																}
													}
													style={{
														width: 36,
														height: 36,
														flexShrink: 0,
														display: "grid",
														placeItems: "center",
														borderRadius: 9,
														color: "var(--fg-2)",
														background: "var(--surface-2)",
														border: "1px solid var(--border)",
														cursor: selectedBusy ? "not-allowed" : "pointer",
														opacity: selectedBusy ? 0.6 : 1,
													}}
												>
													<RotateCw
														size={14}
														className={selectedBusy ? "animate-spin" : undefined}
													/>
												</button>
											</Tooltip>
										</div>
									</div>
								</>
							)}
							<button
								type="button"
								className={styles.msDetailCta}
								onClick={addSelectedToTimeline}
							>
								<Plus size={14} />
								{t("mediaStage.addToTimeline")}
							</button>
						</div>
					) : null}
				</div>

				<div className={styles.msStatusBar}>
					<span>
						{assets.length} {t("mediaStage.itemsUnit")} · {formatBytes(totalBytes)}
					</span>
					<span>
						{t("mediaStage.onTimeline", { count: clipCount })}
					</span>
					<span className={styles.msStatusRight}>{t("mediaStage.hintRename")}</span>
				</div>
			</div>
		</div>
	);
}
