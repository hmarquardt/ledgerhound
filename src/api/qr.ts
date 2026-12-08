/** QR code rendering for Solana Pay requests, generated server-side as SVG. */

import qrcode from "qrcode-generator";

export function qrSvg(data: string, cellSize = 5): string {
  const qr = qrcode(0, "M");
  qr.addData(data);
  qr.make();
  return qr.createSvgTag({ cellSize, margin: 2, scalable: true });
}
