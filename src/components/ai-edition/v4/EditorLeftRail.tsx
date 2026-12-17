import { FolderOpen, Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import type { AiEditionProjectSummary } from "@/native/contracts";
import styles from "./EditorLeftRail.module.css";

/**
 * 左侧那一栏（原型 v3.3 工作台 236px「左：项目/素材」）。
 *
 * 原型里这栏放的是录制列表；真机上同一个录制常被多个项目引用，老师要回去的是
 * 「那节课」，所以这里列项目：当前打开的那个高亮，点一下切过去。
 * 底部的两枚按钮复用顶栏同两个入口（新建 / 浏览文件），不另开一套行为。
 */
export function EditorLeftRail({
	projects,
	activeProjectId,
	onSelectProject,
	onNewProject,
	onBrowse,
}: {
	projects: readonly AiEditionProjectSummary[];
	activeProjectId: string | null;
	onSelectProject: (id: string) => void;
	onNewProject: () => void;
	onBrowse: () => void;
}) {
	const t = useScopedT("editor");
	const [query, setQuery] = useState("");

	const rows = useMemo(() => {
		const q = query.trim().toLowerCase();
		const sorted = [...projects].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
		return q ? sorted.filter((p) => p.title.toLowerCase().includes(q)) : sorted;
	}, [projects, query]);

	return (
		<aside className={styles.rail} aria-label="项目与录制">
			<div className={styles.head}>
				项目与录制
				<b>{projects.length}</b>
			</div>
			<label className={styles.search}>
				<Search size={14} aria-hidden />
				<input
					type="search"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
					placeholder="搜项目名…"
					aria-label="搜项目名"
				/>
			</label>
			<div className={styles.list}>
				{rows.length === 0 ? (
					<div className={styles.empty}>
						{projects.length === 0
							? "还没有项目。在下面新建一个，或者导入一段已经录好的视频。"
							: "没有匹配的项目。"}
					</div>
				) : (
					rows.map((project) => (
						<button
							key={project.id}
							type="button"
							className={styles.row}
							aria-current={project.id === activeProjectId ? "true" : undefined}
							onClick={() => onSelectProject(project.id)}
							title={project.title}
						>
							<span className={styles.thumb} aria-hidden>
								<i />
							</span>
							<span className={styles.text}>
								<b>{project.title}</b>
								<span>
									{project.assetCount} 段素材 · {formatDay(project.updatedAt)}
								</span>
							</span>
						</button>
					))
				)}
			</div>
			<div className={styles.foot}>
				<button type="button" onClick={onBrowse}>
					<FolderOpen size={14} aria-hidden />
					{t("topbar.openProject")}
				</button>
				<button
					type="button"
					className={styles.primary}
					onClick={onNewProject}
					title={t("topbar.newProject")}
				>
					<Plus size={15} aria-hidden />
				</button>
			</div>
		</aside>
	);
}

/** 2026-12-17T06:25:39Z → 12-17 14:25（本地时区的日与时分）。 */
function formatDay(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	const mm = `${date.getMonth() + 1}`.padStart(2, "0");
	const dd = `${date.getDate()}`.padStart(2, "0");
	const hh = `${date.getHours()}`.padStart(2, "0");
	const mi = `${date.getMinutes()}`.padStart(2, "0");
	return `${mm}-${dd} ${hh}:${mi}`;
}
