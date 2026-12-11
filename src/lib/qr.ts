// QR for the phone's pairing URL. The panel shows a code *and* a QR of the very
// same address; either one gets a phone paired, so nobody has to type an IP on a
// phone keyboard.
//
// `qrcode-generator` (MIT, single file, no runtime deps) does the encoding; this
// file only turns the module matrix into SVG, because the panel needs a crisp
// vector image at any pixel density and no canvas/image assets to ship.

import qrcode from "qrcode-generator";

/**
 * A square SVG of `text`, dark modules only, transparent background.
 * Returns an empty string when the text does not fit (callers fall back to the
 * numeric code, which never depends on QR capacity).
 */
export function qrCodeSvg(text: string, size = 152, margin = 4): string {
	if (!text) return "";
	const qr = qrcode(0, "M");
	try {
		qr.addData(text, "Byte");
		qr.make();
	} catch {
		return "";
	}
	const count = qr.getModuleCount();
	const total = count + margin * 2;
	const segments: string[] = [];
	for (let row = 0; row < count; row++) {
		for (let column = 0; column < count; column++) {
			if (!qr.isDark(row, column)) continue;
			segments.push(`M${column + margin} ${row + margin}h1v1h-1z`);
		}
	}
	if (segments.length === 0) return "";
	return [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${total} ${total}"`,
		` role="img" aria-label="手机连接二维码" shape-rendering="crispEdges">`,
		`<rect width="${total}" height="${total}" fill="#ffffff"/>`,
		`<path fill="#0b1e3b" d="${segments.join("")}"/>`,
		"</svg>",
	].join("");
}
