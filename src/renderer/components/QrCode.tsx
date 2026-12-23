import { useMemo } from 'react';
import { encode } from 'uqr';

/** A QR code as SVG (dark modules on white, with a quiet zone), for phones to scan from the screen. */
export function QrCode({ text, size = 192 }: { text: string; size?: number }) {
  const { path, n } = useMemo(() => {
    const qr = encode(text, { ecc: 'M', border: 2 });
    let d = '';
    qr.data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { path: d, n: qr.size };
  }, [text]);
  return (
    <svg
      className="qr"
      width={size}
      height={size}
      viewBox={`0 0 ${n} ${n}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={`QR code: ${text}`}
    >
      <rect width={n} height={n} fill="#fff" />
      <path d={path} fill="#09100E" />
    </svg>
  );
}
