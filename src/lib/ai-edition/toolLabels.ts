// 工具名对用户不可读：面板里原来直接显示 `getCurrentDocument`、`setAspectRatio` 这类
// 内部函数名和参数，用户会以为打开了「提示词/调试信息」。这里给每个工具一个动作化中文名，
// 参数留在展开后的详情里。
export const TOOL_LABELS: Record<string, string> = {
	getCurrentDocument: "读取时间线",
	getTranscript: "读取字幕",
	getTranscriptWords: "读取逐字稿",
	getCursorTrack: "读取鼠标轨迹",
	setWordText: "改字幕文字",
	removeWords: "按字剪掉",
	addTrim: "剪掉一段",
	addTrims: "批量剪掉多段",
	removeSilences: "一键去除静音",
	removeFillerWords: "一键删除口头禅",
	setTrim: "调整剪辑区间",
	setClipRange: "改片段入出点",
	moveClip: "调整片段顺序",
	insertClip: "插入片段",
	duplicateClip: "复制片段",
	replaceTimeline: "重排时间线",
	addZoom: "添加缩放",
	addZooms: "批量添加缩放",
	addAutoZooms: "自动加缩放",
	setZoom: "调整缩放",
	addSpeed: "添加变速",
	setSpeed: "调整变速",
	addAnnotation: "添加标注",
	setAnnotation: "调整标注",
	addLayoutChange: "添加画面布局",
	setLayoutPreset: "设置摄像头布局",
	moveLayoutBoundary: "调整布局分界",
	addCameraFullscreen: "添加全屏人像",
	setCameraFullscreen: "调整全屏人像",
	addEffect: "添加效果",
	setEffect: "调整效果",
	setEffectDefinition: "设置效果参数",
	getEffect: "读取效果",
	addAudio: "添加音频",
	setAudio: "调整音频",
	removeTrim: "取消切段",
	removeModifier: "移除调整",
	removeClip: "删除片段",
	setAspectRatio: "设置画幅",
	setEditorSettings: "调整整体外观",
	listStylePresets: "列出风格预设",
	applyStylePreset: "应用风格预设",
};

/** A readable name for a tool, falling back to the raw one for tools this build does not know. */
export function toolLabel(name: string): string {
	return TOOL_LABELS[name] ?? name;
}
