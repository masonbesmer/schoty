import { describe, expect, it } from "vitest";
import { alignmentPositions, dataCodewords, dataOrder, formatBits, functionPatterns, gfMultiply, qrMatrix, rawModules, versionBits } from "./qr.ts";

// Byte-mode capacities at level M from the ISO/IEC 18004 capacity table.
const byteCapacityM: Record<number, number> = { 1: 14, 2: 26, 3: 42, 4: 62, 5: 84, 6: 106, 7: 122, 8: 152, 9: 180, 10: 213, 15: 412, 20: 666, 40: 2331 };
// Format information for level M, masks 0–7 (ISO/IEC 18004 Table C.1).
const formatM = ["101010000010010", "101000100100101", "101111001111100", "101101101001011", "100010111111001", "100000011001110", "100111110010111", "100101010100000"];

function versionOf(matrix: boolean[][]) { return (matrix.length - 17) / 4; }

/** Reads a symbol back: format, mask, codewords; checks every block's Reed–Solomon syndromes and returns the bytes. */
function decode(matrix: boolean[][]): { mask: number; text: string } {
  const size = matrix.length;
  const version = versionOf(matrix);
  const at = (x: number, y: number) => matrix[y]?.[x] ?? false;
  // First copy of the format bits, read around the top-left finder (bit 0 first).
  const first = [0, 1, 2, 3, 4, 5].map((i) => at(8, i)).concat([at(8, 7), at(8, 8), at(7, 8)], [9, 10, 11, 12, 13, 14].map((i) => at(14 - i, 8)));
  const second = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => at(size - 1 - i, 8)).concat([8, 9, 10, 11, 12, 13, 14].map((i) => at(8, size - 15 + i)));
  expect(second).toEqual(first);
  const word = first.map((b) => (b ? "1" : "0")).reverse().join("");
  const mask = formatM.indexOf(word);
  expect(mask).toBeGreaterThanOrEqual(0);
  const masks = [
    (x: number, y: number) => (x + y) % 2 === 0, (_x: number, y: number) => y % 2 === 0, (x: number) => x % 3 === 0,
    (x: number, y: number) => (x + y) % 3 === 0, (x: number, y: number) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3) === 0, (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ];
  const { used } = functionPatterns(version);
  const bits: number[] = [];
  dataOrder(used, (x, y) => { bits.push(at(x, y) !== (masks[mask]?.(x, y) ?? false) ? 1 : 0); });
  expect(bits.length).toBe(rawModules(version));
  const stream: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) stream.push(bits.slice(i, i + 8).reduce((b, v) => (b << 1) | v, 0));
  // De-interleave: total codewords, blocks and error-correction length from the data capacity.
  const total = Math.floor(rawModules(version) / 8);
  const dataTotal = dataCodewords(version);
  const blocks = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49][version] ?? 1;
  const ecc = (total - dataTotal) / blocks;
  const short = blocks - (total % blocks);
  const lengths = Array.from({ length: blocks }, (_, i) => Math.floor(total / blocks) - ecc + (i < short ? 0 : 1));
  const data = lengths.map(() => [] as number[]);
  let next = 0;
  for (let i = 0; i < Math.max(...lengths); i++) lengths.forEach((length, b) => { if (i < length) data[b]?.push(stream[next++] ?? 0); });
  const checks = lengths.map(() => [] as number[]);
  for (let i = 0; i < ecc; i++) for (let b = 0; b < blocks; b++) checks[b]?.push(stream[next++] ?? 0);
  data.forEach((block, b) => {
    const word = [...block, ...(checks[b] ?? [])];
    for (let i = 0, root = 1; i < ecc; i++, root = gfMultiply(root, 2)) {
      expect(word.reduce((s, c) => gfMultiply(s, root) ^ c, 0)).toBe(0); // syndrome at a^i
    }
  });
  const bytes = data.flat();
  const bitAt = (i: number) => (((bytes[i >>> 3] ?? 0) >>> (7 - (i & 7))) & 1);
  const read = (from: number, length: number) => Array.from({ length }, (_, i) => bitAt(from + i)).reduce((v, b) => (v << 1) | b, 0);
  expect(read(0, 4)).toBe(0b0100);
  const countBits = version < 10 ? 8 : 16;
  const length = read(4, countBits);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = read(4 + countBits + i * 8, 8);
  return { mask, text: new TextDecoder().decode(out) };
}

describe("qr", () => {
  it("matches the standard's tables", () => {
    for (const [version, bytes] of Object.entries(byteCapacityM)) {
      const v = Number(version);
      expect(Math.floor((dataCodewords(v) * 8 - 4 - (v < 10 ? 8 : 16)) / 8), `version ${version}`).toBe(bytes);
    }
    expect(alignmentPositions(1)).toEqual([]);
    expect(alignmentPositions(2)).toEqual([6, 18]);
    expect(alignmentPositions(7)).toEqual([6, 22, 38]);
    expect(alignmentPositions(14)).toEqual([6, 26, 46, 66]);
    expect(alignmentPositions(32)).toEqual([6, 34, 60, 86, 112, 138]);
    expect(alignmentPositions(40)).toEqual([6, 30, 58, 86, 114, 142, 170]);
    formatM.forEach((word, mask) => { expect(formatBits(mask).toString(2).padStart(15, "0")).toBe(word); });
    expect(versionBits(7)).toBe(0x07c94);
    expect(versionBits(40)).toBe(0x28c69);
    for (let v = 1; v <= 40; v++) {
      const { used } = functionPatterns(v);
      let free = 0;
      dataOrder(used, () => { free++; });
      expect(free, `free modules in version ${String(v)}`).toBe(rawModules(v));
    }
  });

  it("encodes an authenticator link that reads back", () => {
    const uri = "otpauth://totp/Schoty%3Aada%40example.test?algorithm=SHA1&digits=6&issuer=Schoty&period=30&secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
    const matrix = qrMatrix(uri);
    expect(versionOf(matrix)).toBe(8); // 130 bytes: more than version 7 holds at level M (122)
    expect(decode(matrix).text).toBe(uri);
    // The three finder patterns.
    const size = matrix.length;
    for (const [x0, y0] of [[0, 0], [size - 7, 0], [0, size - 7]] as const) {
      for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
        const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3));
        expect(matrix[y0 + y]?.[x0 + x]).toBe(ring !== 2);
      }
    }
  });

  it("chooses the smallest version and reads back across sizes and masks", () => {
    expect(versionOf(qrMatrix("a".repeat(14)))).toBe(1);
    expect(versionOf(qrMatrix("a".repeat(15)))).toBe(2);
    const seen = new Set<number>();
    for (const length of [0, 1, 20, 61, 106, 180, 213, 214, 400, 700]) {
      const text = Array.from({ length }, (_, i) => String.fromCharCode(33 + ((i * 7) % 90))).join("");
      const result = decode(qrMatrix(text));
      expect(result.text).toBe(text);
      seen.add(result.mask);
    }
    expect(decode(qrMatrix("Grüße ✓")).text).toBe("Grüße ✓");
    expect(seen.size).toBeGreaterThan(1);
    expect(() => qrMatrix("x".repeat(2400))).toThrow();
  });
});
