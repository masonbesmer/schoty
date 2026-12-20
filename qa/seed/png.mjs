import zlib from "node:zlib";
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
/** A small RGB PNG drawn by fn(x,y) => [r,g,b]. */
export function png(w, h, fn) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) { const [r, g, b] = fn(x, y); const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
/** A fake "error chart" screenshot: bars over a light background. */
export function chartPng(seed = 1) {
  const bars = Array.from({ length: 12 }, (_, i) => 30 + ((i * 37 + seed * 53) % 120));
  return png(320, 180, (x, y) => {
    if (y < 18) return [37, 99, 235];
    const bar = Math.floor(x / 26), inBar = x % 26 > 4 && bar < 12;
    if (inBar && 180 - y < bars[bar]) return bar === 7 ? [220, 38, 38] : [100, 116, 139];
    return (y % 30 === 0) ? [226, 232, 240] : [248, 250, 252];
  });
}
