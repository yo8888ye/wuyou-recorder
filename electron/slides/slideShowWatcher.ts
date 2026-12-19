import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	parseSlideStateLine,
	type PauseSpan,
	type RetakeMark,
	type SlideMark,
	type SlideMarksFile,
	type SlideShowEvent,
	type SlideShowState,
} from "../../src/lib/slides/slideShow";

/**
 * 问正在放映的 PowerPoint / WPS「现在第几页」。
 *
 * 这里刻意不解析 pptx：讲课的画面是屏幕录制抓的，保真度天然 100%；
 * 我们只需要页码、总页数和备注，这些只有放映中的那个应用自己最清楚。
 * 所以走 COM 自动化，挂到**已经在运行**的实例上（GetActiveObject），不新建、不打开文件。
 *
 * Off Windows there is no COM, so the watcher reports `unsupported` and the HUD
 * falls back to manual page keys — never a fake page count.
 */

/** ProgIDs, in the order we try them. WPS 演示 registers the PowerPoint-compatible one. */
const PROG_IDS = ["PowerPoint.Application", "KWPP.Application"] as const;

/**
 * One PowerShell program, two modes: `once` prints a single state and exits (probe),
 * otherwise it polls every 400ms and prints a line only when the state changes.
 *
 * Kept as a single long-lived process because GetActiveObject costs ~200ms per call —
 * spawning PowerShell on every poll would fight with the recording itself.
 */
export function slideShowScript(once = false): string {
	const progIds = PROG_IDS.map((id) => `'${id}'`).join(",");
	return `$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$once = ${once ? "$true" : "$false"}
$progIds = @(${progIds})
function Get-SlideShow {
  foreach ($progId in $progIds) {
    $app = $null
    try { $app = [Runtime.InteropServices.Marshal]::GetActiveObject($progId) } catch { $app = $null }
    if ($app -eq $null) { continue }
    $presentations = $null
    try { $presentations = $app.Presentations } catch { continue }
    if ($presentations -eq $null) { continue }
    foreach ($pres in $presentations) {
      $win = $null
      try { $win = $pres.SlideShowWindow } catch { $win = $null }
      if ($win -eq $null) { continue }
      $pos = 0
      try { $pos = [int]$win.View.CurrentShowPosition } catch { continue }
      if ($pos -lt 1) { continue }
      $total = 0
      try { $total = [int]$pres.Slides.Count } catch { $total = 0 }
      if ($total -lt 1) { continue }
      $notes = ''
      try {
        $notes = [string]$pres.Slides.Item($pos).NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text
      } catch { $notes = '' }
      $appName = 'powerpoint'
      if ($progId -eq 'KWPP.Application') { $appName = 'wps' }
      return [pscustomobject]@{
        present = $true; app = $appName; file = [string]$pres.FullName;
        total = $total; index = $pos; notes = $notes
      }
    }
  }
  return [pscustomobject]@{ present = $false; reason = 'no-office' }
}
$lastKey = ''
while ($true) {
  $state = $null
  try { $state = Get-SlideShow } catch { $state = [pscustomobject]@{ present = $false; reason = 'com-blocked' } }
  if ($state -ne $null) {
    $key = "$($state.present)|$($state.index)|$($state.total)|$($state.file)"
    if ($key -ne $lastKey) {
      $lastKey = $key
      Write-Output ($state | ConvertTo-Json -Compress -Depth 3)
    }
  }
  if ($once) { break }
  Start-Sleep -Milliseconds 400
}`;
}

/** Windows only: PowerShell is how Electron reaches COM without a native module. */
export function slidesSupported(): boolean {
	return process.platform === "win32";
}

function powershell(): string {
	// Windows PowerShell 5 is present on every supported Windows; the newer pwsh
	// is not, and COM interop is identical, so 5 is the deliberate choice.
	return "powershell.exe";
}

/**
 * 起一个 PowerShell 跑这段脚本。
 *
 * 走**临时文件 + `-File`**，不走 stdin + `-Command -`：5.1 从标准输入读命令时用的是
 * 控制台的 ANSI 代码页（中文系统是 GBK），脚本里只要有一个非 ASCII 字符就会被解成乱码，
 * 输出里的中文路径也会被解读坏——页标题直接变成「璇句欢」那种鬼画符。
 * 文件是按 UTF-8 写的、`[Console]::OutputEncoding` 设成 UTF-8，两端都干净。
 */
async function spawnScript(script: string): Promise<ChildProcessWithoutNullStreams> {
	const dir = await mkdtemp(path.join(tmpdir(), "wuyou-slides-"));
	const file = path.join(dir, "probe.ps1");
	await writeFile(file, `${script}\n`, "utf8");
	const child = spawn(
		powershell(),
		["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file],
		{ windowsHide: true },
	);
	const cleanup = () => {
		void rm(dir, { recursive: true, force: true }).catch(() => undefined);
	};
	child.on("exit", cleanup);
	child.on("error", cleanup);
	return child;
}

/** Read one state, for the pre-flight badge. Resolves to unsupported off Windows. */
export function probeSlides(timeoutMs = 3000): Promise<SlideShowState> {
	if (!slidesSupported()) {
		return Promise.resolve({ present: false, reason: "unsupported" });
	}
	return new Promise((resolve) => {
		let settled = false;
		const finish = (state: SlideShowState) => {
			if (settled) return;
			settled = true;
			// 一次性预检的结果写进主日志：老师反馈「读不到页数」时，第一件事就是看这条。
			console.log(
				state.present
					? `[slides] probe: ${state.app} ${state.index}/${state.total}`
					: `[slides] probe: none (${state.reason})`,
			);
			resolve(state);
		};
		void spawnScript(slideShowScript(true))
			.then((child) => {
				let buffer = "";
				const timer = setTimeout(() => {
					child.kill();
					finish({ present: false, reason: "com-blocked" });
				}, timeoutMs);
				child.stdout.on("data", (chunk: Buffer) => {
					buffer += chunk.toString("utf8");
					for (const line of buffer.split(/\r?\n/)) {
						const state = parseSlideStateLine(line);
						if (state) {
							clearTimeout(timer);
							child.kill();
							finish(state);
						}
					}
				});
				child.on("error", () => {
					clearTimeout(timer);
					finish({ present: false, reason: "com-blocked" });
				});
				child.on("exit", () => {
					clearTimeout(timer);
					finish({ present: false, reason: "no-office" });
				});
			})
			.catch(() => finish({ present: false, reason: "no-office" }));
	});
}

export interface SlideWatchSession {
	marks: SlideMark[];
	/** 本条录制里按下的「重来这一页」，按时间顺序。 */
	retakes?: RetakeMark[];
	/** 本条录制里暂停过的区间。 */
	pauses?: PauseSpan[];
	stop: () => Promise<SlideMark[]>;
}

/**
 * Poll the slideshow for the length of one take and collect page marks on the
 * recording's clock (ms since `start()`). `onState` fires on every change so the
 * HUD can show the live page number.
 */
export function startSlidesWatch(
	onState: (event: SlideShowEvent) => void,
	startedAtMs = Date.now(),
): SlideWatchSession {
	const marks: SlideMark[] = [];
	let child: ChildProcessWithoutNullStreams | null = null;
	let stopped = false;

	if (slidesSupported()) {
		void spawnScript(slideShowScript(false))
			.then((spawned) => {
				child = spawned;
				if (stopped) {
					child.kill();
					return;
				}
				let buffer = "";
				child.stdout.on("data", (chunk: Buffer) => {
					buffer += chunk.toString("utf8");
					const lines = buffer.split(/\r?\n/);
					buffer = lines.pop() ?? "";
					for (const line of lines) {
						const state = parseSlideStateLine(line);
						if (!state) continue;
						// 每一页都出一次日志：出问题时至少能看出「看见了放映」还是「根本没看见」。
						if (state.present) {
							console.log(`[slides] ${state.app} ${state.index}/${state.total}`);
						}
						onState({ type: state.present ? "state" : "exit", state });
						if (!state.present || !state.index || !state.total) continue;
						const last = marks[marks.length - 1];
						// A poll that repeats the same page must not add a mark: the poller only
						// prints on change, but a reload of the same file re-emits page 1.
						if (last && last.index === state.index) {
							last.total = state.total;
							if (state.notes) last.notes = state.notes;
							continue;
						}
						marks.push({
							index: state.index,
							total: state.total,
							title: state.file ? path.parse(state.file).name : undefined,
							notes: state.notes,
							atMs: Math.max(0, Date.now() - startedAtMs),
							source: "auto",
						});
					}
				});
				child.on("error", (error) => {
					console.warn(`[slides] watcher failed to start: ${String(error)}`);
				});
				child.stderr.on("data", (chunk: Buffer) => {
					console.warn(`[slides] watcher stderr: ${chunk.toString("utf8").trim()}`);
				});
			})
			.catch((error) => {
				console.warn(`[slides] watcher spawn failed: ${String(error)}`);
			});
	}

	return {
		marks,
		stop: async () => {
			if (stopped) return marks;
			stopped = true;
			child?.kill();
			return marks;
		},
	};
}

/** Write `<recording>.slides.json` beside the take, so the editor can pick the pages up. */
export async function saveSlideMarks(
	dir: string,
	recordingId: number,
	marks: SlideMark[],
): Promise<string> {
	const target = path.join(dir, `recording-${recordingId}.slides.json`);
	// 录制中按下的「重来」和暂停已经写进同一个文件了：收尾重写页标记时如果不带上它们，
	// 老师整节课按的那几下就白按了。
	let retakes: SlideMarksFile["retakes"];
	let pauses: SlideMarksFile["pauses"];
	try {
		const previous = JSON.parse(await readFile(target, "utf8")) as SlideMarksFile;
		retakes = previous?.retakes;
		pauses = previous?.pauses;
	} catch {
		// 还没写过：这一条录制里没有重来、也没有暂停。
	}
	const payload: SlideMarksFile = {
		version: 1,
		total: marks.reduce((max, mark) => Math.max(max, mark.total), 0),
		marks,
		...(retakes?.length ? { retakes } : {}),
		...(pauses?.length ? { pauses } : {}),
	};
	await writeFile(target, `${JSON.stringify(payload, null, "\t")}\n`, "utf8");
	return target;
}
