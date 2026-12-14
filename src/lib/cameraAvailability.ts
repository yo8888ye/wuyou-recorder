import { toast } from "sonner";
import { getPhoneCameraStream } from "./phoneLinkStream";
import { requestCameraAccess } from "./requestCameraAccess";

/**
 * A live phone frame counts as a camera.
 *
 * It arrives over WebRTC, so `enumerateDevices()` never lists it — on a machine
 * with no built-in webcam (most classroom PCs) "no camera found" used to refuse
 * the only camera the teacher had, even with the phone already streaming
 * (2026-12-15 真机: PC 无摄像头 + 手机已连上，点开关报「未找到摄像头」).
 */
export function hasPhoneCamera(): boolean {
	return getPhoneCameraStream() !== null;
}

/**
 * Whether the OS lists any camera at all. A Mac with no camera still grants
 * camera access, so the permission check alone lets the toggle report success
 * for a camera that can never open (#967). A failed enumeration answers `true`:
 * not knowing is not "none", and the acquire reports the real failure.
 */
async function hasCameraDevice(): Promise<boolean> {
	try {
		const devices = await navigator.mediaDevices.enumerateDevices();
		return devices.some((device) => device.kind === "videoinput");
	} catch {
		return true;
	}
}

let pendingCheck: Promise<boolean> | null = null;

/**
 * Whether the camera may be switched on, with a toast saying why not.
 *
 * The one check for every surface that turns the camera on (the HUD toggle, and the editor's
 * Record mode), so neither stores `camEnabled: true` for a camera the other refuses (#998).
 * A call made while one is pending, a double click, shares its answer: one access request,
 * one toast.
 *
 * @param t The `editor` namespace translator.
 */
export function canTurnCameraOn(t: (key: string) => string): Promise<boolean> {
	pendingCheck ??= checkCameraCanTurnOn(t).finally(() => {
		pendingCheck = null;
	});
	return pendingCheck;
}

async function checkCameraCanTurnOn(t: (key: string) => string): Promise<boolean> {
	// The phone needs no OS camera permission, so this answers before any prompt:
	// asking for hardware that does not exist only produced an error toast.
	if (hasPhoneCamera()) return true;

	const accessResult = await requestCameraAccess();
	if (!accessResult.success) {
		toast.error(t("recording.failedCameraAccess"));
		return false;
	}

	if (!accessResult.granted) {
		toast.error(t("recording.cameraBlocked"));
		return false;
	}

	if (!(await hasCameraDevice()) && !hasPhoneCamera()) {
		toast.error(t("recording.cameraNotFound"));
		// The toggles store nothing on failure, so clear an "on" left behind by a
		// camera that was unplugged while it was in use.
		void window.electronAPI?.setRecordingPrefs?.({ camEnabled: false }).catch((error) => {
			console.warn("Failed to persist the camera preference:", error);
		});
		return false;
	}

	return true;
}
