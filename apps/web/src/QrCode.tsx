import { useMemo } from "react";
import { qrMatrix } from "./qr.ts";

/** A QR code drawn locally as SVG, dark on white with a four-module quiet zone in either theme (A02-4). */
export function QrCode({ text, label }: { text: string; label: string }) {
  const matrix = useMemo(() => qrMatrix(text), [text]);
  const size = matrix.length + 8;
  const path = matrix.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${String(x + 4)} ${String(y + 4)}h1v1h-1z`] : []))).join("");
  return <svg role="img" aria-label={label} viewBox={`0 0 ${String(size)} ${String(size)}`} width={size * 4} height={size * 4} shapeRendering="crispEdges">
    <rect width={size} height={size} fill="#fff" />
    <path d={path} fill="#000" />
  </svg>;
}
