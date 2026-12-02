import QRCode from "qrcode";

/** Local QR rendering (no external API). Margin 4 = the spec's quiet zone. */
export function qrDataUrl(text: string, size = 640): Promise<string> {
  return QRCode.toDataURL(text, {
    errorCorrectionLevel: "M",
    margin: 4,
    width: size,
    color: { dark: "#000000", light: "#ffffff" },
  });
}

export function qrSvg(text: string): Promise<string> {
  return QRCode.toString(text, { type: "svg", errorCorrectionLevel: "M", margin: 4, color: { dark: "#000000", light: "#ffffff" } });
}
