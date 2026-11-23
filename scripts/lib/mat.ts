// Minimal MATLAB Level 5 .mat reader: top-level numeric arrays only (what the SSME annotations use).
// Handles compressed elements (miCOMPRESSED), small-element packing and any numeric storage type.
import { inflateSync } from 'node:zlib';

const miINT8 = 1, miUINT8 = 2, miINT16 = 3, miUINT16 = 4, miINT32 = 5, miUINT32 = 6, miSINGLE = 7, miDOUBLE = 9,
  miINT64 = 12, miUINT64 = 13, miMATRIX = 14, miCOMPRESSED = 15;

interface Element { type: number; data: Buffer; next: number }

function readElement(buf: Buffer, off: number): Element {
  const first = buf.readUInt32LE(off);
  // Small data element: type in the low 16 bits, size in the high 16, data in the next 4 bytes.
  if (first >>> 16 !== 0) {
    const type = first & 0xffff, size = first >>> 16;
    return { type, data: buf.subarray(off + 4, off + 4 + size), next: off + 8 };
  }
  const type = first, size = buf.readUInt32LE(off + 4);
  const data = buf.subarray(off + 8, off + 8 + size);
  const pad = type === miCOMPRESSED ? 0 : (8 - (size % 8)) % 8;
  return { type, data, next: off + 8 + size + pad };
}

function numbers(e: Element): number[] {
  const d = e.data, out: number[] = [];
  const step: Record<number, [number, (o: number) => number]> = {
    [miINT8]: [1, (o) => d.readInt8(o)], [miUINT8]: [1, (o) => d.readUInt8(o)],
    [miINT16]: [2, (o) => d.readInt16LE(o)], [miUINT16]: [2, (o) => d.readUInt16LE(o)],
    [miINT32]: [4, (o) => d.readInt32LE(o)], [miUINT32]: [4, (o) => d.readUInt32LE(o)],
    [miSINGLE]: [4, (o) => d.readFloatLE(o)], [miDOUBLE]: [8, (o) => d.readDoubleLE(o)],
    [miINT64]: [8, (o) => Number(d.readBigInt64LE(o))], [miUINT64]: [8, (o) => Number(d.readBigUInt64LE(o))],
  };
  const s = step[e.type];
  if (!s) return out;
  for (let o = 0; o + s[0] <= d.length; o += s[0]) out.push(s[1](o));
  return out;
}

/** Parse one miMATRIX element into [name, values] (numeric arrays; anything else gives []). */
function parseMatrix(m: Buffer): [string, number[]] {
  const flags = readElement(m, 0);
  const cls = flags.data.readUInt32LE(0) & 0xff;
  const dims = readElement(m, flags.next);
  const name = readElement(m, dims.next);
  const n = name.data.toString('latin1');
  // Numeric classes are 4..15 (double, single, int8..uint64).
  if (cls < 4 || cls > 15) return [n, []];
  const real = readElement(m, name.next);
  return [n, numbers(real)];
}

/** Read all top-level numeric variables from a Level 5 .mat file. */
export function readMat(file: Buffer): Record<string, number[]> {
  if (file.subarray(0, 6).toString('latin1') !== 'MATLAB') throw new Error('not a MATLAB file');
  if (file.readUInt16LE(126) !== 0x4d49) throw new Error('big-endian .mat files are not supported');
  const out: Record<string, number[]> = {};
  const walk = (buf: Buffer) => {
    for (let off = 0; off + 8 <= buf.length; ) {
      const e = readElement(buf, off);
      if (e.type === miCOMPRESSED) walk(inflateSync(e.data));
      else if (e.type === miMATRIX) {
        const [name, values] = parseMatrix(e.data);
        out[name] = values;
      }
      off = e.next;
    }
  };
  walk(file.subarray(128));
  return out;
}
