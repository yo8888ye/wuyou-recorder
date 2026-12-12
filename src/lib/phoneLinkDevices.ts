// 手机当成一块「虚拟设备」出现在摄像机和麦克风的设备列表里。
//
// 手机回传的是 WebRTC 的 MediaStream，不是系统设备，所以枚举列表里永远看不到它。
// 用户必须能在设备列表里**明确选它**（而不是靠隐藏规则偷偷替换电脑摄像头），
// 这几个 id 就是那两个虚拟条目的身份。

export const PHONE_CAMERA_ID = "phone:camera";
export const PHONE_CAMERA_DUAL_ID = "phone:camera-dual";
export const PHONE_MIC_ID = "phone:mic";

export function isPhoneCameraId(id: string | null | undefined): boolean {
	return id === PHONE_CAMERA_ID || id === PHONE_CAMERA_DUAL_ID;
}

export function isPhoneMicId(id: string | null | undefined): boolean {
	return id === PHONE_MIC_ID;
}
