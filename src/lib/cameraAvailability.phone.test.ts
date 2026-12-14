// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const phoneStream = { current: null as MediaStream | null };

vi.mock("sonner", () => ({
	toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock("./phoneLinkStream", () => ({
	getPhoneCameraStream: () => phoneStream.current,
	getPhoneMicTrack: () => phoneStream.current?.getAudioTracks()[0] ?? null,
}));

import { toast } from "sonner";
import { canTurnCameraOn } from "./cameraAvailability";
import { canTurnMicrophoneOn, shouldRecordMicrophone } from "./microphoneAvailability";

const t = (key: string) => key;

function liveStream(): MediaStream {
	const track = { readyState: "live", kind: "video", stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
	const audio = { readyState: "live", kind: "audio" };
	return {
		getVideoTracks: () => [track],
		getAudioTracks: () => [audio],
	} as unknown as MediaStream;
}

beforeEach(() => {
	phoneStream.current = liveStream();
	vi.clearAllMocks();
	Object.defineProperty(navigator, "mediaDevices", {
		configurable: true,
		value: { enumerateDevices: async () => [] },
	});
});

afterEach(() => {
	phoneStream.current = null;
});

describe("phone link counts as a camera/microphone", () => {
	it("lets the camera switch on with no OS camera, without a not-found toast", async () => {
		const on = await canTurnCameraOn(t);
		expect(on).toBe(true);
		expect(toast.error).not.toHaveBeenCalled();
	});

	it("still refuses when neither the PC nor the phone has a camera", async () => {
		phoneStream.current = null;
		const on = await canTurnCameraOn(t);
		expect(on).toBe(false);
		// jsdom has no getUserMedia, so the refusal comes from the access probe
		// rather than the device count: what matters is that it still refuses.
		expect(toast.error).toHaveBeenCalledTimes(1);
	});

	it("lets the microphone switch on and keeps recording it", async () => {
		expect(await canTurnMicrophoneOn(t)).toBe(true);
		expect(await shouldRecordMicrophone(true)).toBe(true);
	});
});
