import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
	parseSlideStateLine,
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

function spawnScript(script: string): ChildProcessWithoutNullStreams {
	const child = spawn(
		powershell(),
		["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "-"],
		{ windowsHide: true },
	);
	child.stdin.write(`${script}\n`);
	child.stdin.end();
	return child;
}

/** Read one state, for the pre-flight badge. Resolves to unsupported off Windows. */
export function probeSlides(timeoutMs = 3000): Promise<SlideShowState> {
	if (!slidesSupported()) {
		return Promise.resolve({ present: false, reason: "unsupported" });
	}
	return new Promise((resolve) => {
		const child = spawnScript(slideShowScript(true));
		let settled = false;
		let buffer = "";
		const finish = (state: SlideShowState) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			child.kill();
			resolve(state);
		};
		const timer = setTimeout(() => finish({ present: false, reason: "com-blocked" }), timeoutMs);
		child.stdout.on("data", (chunk: Buffer) => {
			buffer += chunk.toString("utf8");
			for (const line of buffer.split(/\r?\n/)) {
				const state = parseSlideStateLine(line);
				if (state) finish(state);
			}
		});
		child.on("error", () => finish({ present: false, reason: "com-blocked" }));
		child.on("exit", () => finish({ present: false, reason: "no-office" }));
	});
}

export interface SlideWatchSession {
	marks: SlideMark[];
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
		child = spawnScript(slideShowScript(false));
		let buffer = "";
		child.stdout.on("data", (chunk: Buffer) => {
			buffer += chunk.toString("utf8");
			const lines = buffer.split(/\r?\n/);
			buffer = lines.pop() ?? "";
			for (const line of lines) {
				const state = parseSlideStateLine(line);
				if (!state) continue;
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
		child.on("error", () => undefined);
		child.stderr.on("data", (chunk: Buffer) => {
			console.warn(`[slides] watcher: ${chunk.toString("utf8").trim()}`);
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
	const payload: SlideMarksFile = {
		version: 1,
		total: marks.reduce((max, mark) => Math.max(max, mark.total), 0),
		marks,
	};
	await writeFile(target, `${JSON.stringify(payload, null, "\t")}\n`, "utf8");
	return target;
}
