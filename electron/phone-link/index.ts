// Wiring: the renderer asks for a pairing session, main opens the LAN server and
// reports status back. The server only starts on demand — a desktop that never
// uses the phone should not have an open port.
//
// The editor's half of the signalling used to be a WebSocket dialled from the
// renderer (`wss://127.0.0.1:<port>`, later `ws://127.0.0.1:<loopbackPort>`); the
// certificate for the TLS one had to be whitelisted below. In the packed app that
// socket sometimes never opened at all, and a missing desk socket fails silently —
// the phone just waits forever — so pairing looked "connected on the phone, dead on
// the PC". Main now owns the desk end of the relay (`PhoneLinkServer.bindDesk`)
// and passes messages over IPC, so there is one signalling path that the renderer
// network stack cannot refuse.

import { app, ipcMain, type IpcMain, type IpcMainEvent, type WebContents } from "electron";
import { PhoneLinkServer, type DeskBridge, type PhoneLinkInfo } from "./server";

const CHANNEL_START = "phone-link:start";
const CHANNEL_STOP = "phone-link:stop";
const CHANNEL_INFO = "phone-link:info";
const CHANNEL_NEW_CODE = "phone-link:new-code";
/** Main → renderer: pairing events plus relayed signalling payloads. */
const CHANNEL_EVENT = "phone-link:event";
/** Renderer → main: signalling payloads the desk wants the phone to receive. */
const CHANNEL_SIGNAL = "phone-link:signal";

let server: PhoneLinkServer | null = null;
let bridge: DeskBridge | null = null;
let bridgeTarget: WebContents | null = null;

export function registerPhoneLinkIpc(ipc: IpcMain) {
	ipc.handle(CHANNEL_START, async (event) => {
		const sender: WebContents = event.sender;
		if (!server) {
			server = await PhoneLinkServer.start({
				certDir: app.getPath("userData"),
				events: { onError: (message: string) => send(sender, { type: "error", message }) },
			});
		}
		bindDesk(sender);
		console.info(`[phone-link] servers ready on ${server.info.port} (desk bound to window ${sender.id})`);
		return { ...server.info } satisfies PhoneLinkInfo;
	});

	ipc.handle(CHANNEL_INFO, () => (server ? { ...server.info } : null));

	ipc.handle(CHANNEL_STOP, (event) => {
		// 只有当前握着 desk 的那个窗口才能停掉整个服务；别的窗口点「关闭连接」
		// 不能把录制 HUD 正在用的连接一起掐了。
		if (bridgeTarget && bridgeTarget !== event.sender) return false;
		bridge?.close();
		bridge = null;
		bridgeTarget = null;
		server?.stop();
		server = null;
		return true;
	});

	ipc.handle(CHANNEL_NEW_CODE, () => {
		if (!server) return null;
		const code = server.regenerateCode();
		// regenerateCode() drops every endpoint, our desk bridge included.
		const target = bridgeTarget;
		bridge = null;
		if (target && !target.isDestroyed()) bindDesk(target);
		return code;
	});

	ipcMain.on(CHANNEL_SIGNAL, (event: IpcMainEvent, message: unknown) => {
		if (!bridge?.open || !bridgeTarget || event.sender !== bridgeTarget) return;
		bridge.receive(message);
	});
}

/** 手机端要知道的事（录制开始/停止）。服务没起或手机不在线时这条消息直接丢掉。 */
export function notifyPhone(message: unknown) {
	server?.sendToPhone(message);
}

/** Make `target` the one desk endpoint; the phone's arrival is reported to it. */
function bindDesk(target: WebContents) {
	const previous = bridgeTarget;
	if (previous && previous !== target && !previous.isDestroyed()) {
		// 换窗口接管：老窗口的 peer 已经没有对象了，告诉它别再显示「正在传输」。
		console.info("[phone-link] desk moved to another window");
		previous.send(CHANNEL_EVENT, { type: "desk-taken" });
	}
	bridge?.close();
	bridgeTarget = target;
	bridge =
		server?.bindDesk({
			events: {
				onPhoneConnected: () => {
					console.info("[phone-link] phone connected");
					send(target, { type: "phone-connected" });
				},
				onPhoneDisconnected: () => {
					console.info("[phone-link] phone disconnected");
					send(target, { type: "phone-disconnected" });
				},
				onError: (message: string) => {
					console.warn(`[phone-link] error: ${message}`);
					send(target, { type: "error", message });
				},
			},
			outbound: (message) => send(target, { type: "signal", payload: message }),
		}) ?? null;
}

function send(target: WebContents, payload: unknown) {
	if (target.isDestroyed()) {
		// 绑定的窗口已经没了：以前这里静默丢弃，真机上就表现为「手机已就绪、电脑一直连接中」。
		console.warn(`[phone-link] desk window ${target.id} is gone, dropped: ${JSON.stringify(payload)}`);
		return;
	}
	target.send(CHANNEL_EVENT, payload);
}

export function stopPhoneLinkOnQuit() {
	bridge?.close();
	bridge = null;
	server?.stop();
	server = null;
}
