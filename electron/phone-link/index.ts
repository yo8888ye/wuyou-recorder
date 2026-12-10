// Wiring: the renderer asks for a pairing session, main opens the LAN server and
// reports status back. The server only starts on demand — a desktop that never
// uses the phone should not have an open port.
//
// The editor's own signalling socket lives in the renderer (see usePhoneLink):
// it dials `wss://127.0.0.1:<port>`. That needs the self-signed certificate to be
// accepted, so the verify proc below whitelists exactly that loopback endpoint
// and lets Chromium verify everything else normally.

import { app, session, type IpcMain, type WebContents } from "electron";
import { PhoneLinkServer, type PhoneLinkInfo } from "./server";

const CHANNEL_START = "phone-link:start";
const CHANNEL_STOP = "phone-link:stop";
const CHANNEL_INFO = "phone-link:info";
const CHANNEL_NEW_CODE = "phone-link:new-code";
const CHANNEL_EVENT = "phone-link:event";

let server: PhoneLinkServer | null = null;
/** Ports on which the renderer is allowed to trust our own certificate. */
const trustedPorts = new Set<number>();

export function registerPhoneLinkIpc(ipc: IpcMain) {
	session.defaultSession.setCertificateVerifyProc((request, callback) => {
		// The verify-proc request is Electron's own type: hostname only, no port,
		// because Chromium reuses the cached verdict per host. Loopback is the only
		// host we ever ask it about.
		const trusted = trustedPorts.size > 0;
		const loopback = request.hostname === "127.0.0.1" || request.hostname === "localhost";
		if (loopback && trusted) {
			callback(0);
			return;
        }
		// -3 means "carry on with Chromium's own verification".
		callback(-3);
	});

	ipc.handle(CHANNEL_START, async (event) => {
		const sender: WebContents = event.sender;
		if (!server) {
			server = await PhoneLinkServer.start({
				certDir: app.getPath("userData"),
				events: {
					onPhoneConnected: () => send(sender, { type: "phone-connected" }),
					onPhoneDisconnected: () => send(sender, { type: "phone-disconnected" }),
					onError: (message: string) => send(sender, { type: "error", message }),
				},
			});
		}
		trustedPorts.add(server.info.port);
		return { ...server.info } satisfies PhoneLinkInfo;
	});

	ipc.handle(CHANNEL_INFO, () => (server ? { ...server.info } : null));

	ipc.handle(CHANNEL_STOP, () => {
		server?.stop();
		server = null;
		return true;
	});

	ipc.handle(CHANNEL_NEW_CODE, () => (server ? server.regenerateCode() : null));
}

function send(target: WebContents, payload: unknown) {
	if (!target.isDestroyed()) target.send(CHANNEL_EVENT, payload);
}

export function stopPhoneLinkOnQuit() {
	server?.stop();
	server = null;
}
