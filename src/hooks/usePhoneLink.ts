// React 适配层：真正的会话在 lib/phoneLinkSession（模块单例），所以面板关闭再打开、
// 编辑器与录制 HUD 各自渲染一份，读到的都是同一条连接。

import { useSyncExternalStore } from "react";
import {
	getPhoneLinkState,
	regeneratePhoneCode,
	startPhoneLink,
	stopPhoneLink,
	subscribePhoneLink,
	togglePhoneMicMuted,
	updatePhoneSettings,
} from "@/lib/phoneLinkSession";
import type { PhoneLinkSettings } from "@/lib/phoneLink";

export type { PhoneLinkState, PhoneLinkStats, PhoneLinkStatus } from "@/lib/phoneLinkSession";
export { adoptPhoneLinkIfRunning, getPhoneLinkState } from "@/lib/phoneLinkSession";

export function usePhoneLink() {
	const state = useSyncExternalStore(subscribePhoneLink, getPhoneLinkState, getPhoneLinkState);
	return {
		...state,
		start: startPhoneLink,
		stop: stopPhoneLink,
		regenerateCode: regeneratePhoneCode,
		updateSettings: (next: Partial<PhoneLinkSettings>) => updatePhoneSettings(next),
		toggleMicMuted: togglePhoneMicMuted,
	};
}
