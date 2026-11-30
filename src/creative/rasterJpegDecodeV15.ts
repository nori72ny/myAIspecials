/**
 * Dependency-free baseline JPEG decoder that produces a luminance
 * raster for the deterministic visual checks
 * (rasterDeterministicVisualChecksV15).
 *
 * The production generation route returns baseline JPEG (verified on
 * the batch 4-6 production images: 13/13 baseline, 8-bit, 3-component).
 * This decoder intentionally supports only that subset:
 *   - SOF0/SOF1 (sequential, Huffman), 8-bit precision
 *   - 1-component (grayscale) or 3-component (YCbCr) scans
 *   - sampling factors 1x1 / 2x1 / 1x2 / 2x2, luma at full sampling
 *   - 8-bit quantization tables, restart markers
 * Anything else (progressive, 12-bit, arithmetic coding, CMYK,
 * 16-bit quantizers) returns null so callers can record the check as
 * unsupported instead of guessing. Only the luma component is
 * reconstructed; chroma coefficients are entropy-decoded and discarded
 * (the checks measure luminance structure only).
 */

export type RasterDecodedGrayV15 = {
  width: number;
  height: number;
  /** Row-major luminance, width * height entries, 0-255. */
  gray: Uint8Array;
};

const ZIGZAG: readonly number[] = [
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
];

// IDCT cosine table: COS[x][u] = cos((2x + 1) * u * PI / 16), with the
// u = 0 scale folded in (1 / sqrt(2)).
const IDCT_COS: Float32Array = (() => {
  const table = new Float32Array(64);
  for (let u = 0; u < 8; u += 1) {
    for (let x = 0; x < 8; x += 1) {
      const base = Math.cos(((2 * x + 1) * u * Math.PI) / 16);
      table[u * 8 + x] = u === 0 ? base / Math.SQRT2 : base;
    }
  }
  return table;
})();

type HuffmanTable = {
  /** minCode[len], maxCode[len] (-1 when empty), valPtr[len] for len 1..16. */
  minCode: Int32Array;
  maxCode: Int32Array;
  valPtr: Int32Array;
  symbols: Uint8Array;
};

function buildHuffmanTable(counts: Uint8Array, symbols: Uint8Array): HuffmanTable {
  const minCode = new Int32Array(17).fill(0);
  const maxCode = new Int32Array(17).fill(-1);
  const valPtr = new Int32Array(17).fill(0);
  let code = 0;
  let index = 0;
  for (let len = 1; len <= 16; len += 1) {
    if (counts[len - 1] > 0) {
      minCode[len] = code;
      valPtr[len] = index;
      index += counts[len - 1];
      code += counts[len - 1];
      maxCode[len] = code - 1;
    }
    code <<= 1;
  }
  return { minCode, maxCode, valPtr, symbols };
}

type ComponentSpec = {
  id: number;
  h: number;
  v: number;
  quantTableId: number;
  dcTableId: number;
  acTableId: number;
};

class BitReader {
  private pos: number;

  private buffer = 0;

  private bits = 0;

  /** Set when a restart marker is consumed; the decoder checks cadence. */
  restartMarkerSeen = false;

  constructor(
    private readonly bytes: Uint8Array,
    start: number,
  ) {
    this.pos = start;
  }

  /** Current raw offset (used to locate the end of the scan). */
  get offset(): number {
    return this.pos;
  }

  private nextByte(): number {
    if (this.pos >= this.bytes.length) return 0xff;
    const value = this.bytes[this.pos];
    if (value === 0xff) {
      const following = this.pos + 1 < this.bytes.length ? this.bytes[this.pos + 1] : 0;
      if (following === 0x00) {
        this.pos += 2;
        return 0xff;
      }
      if (following >= 0xd0 && following <= 0xd7) {
        // Restart marker inside the bit stream: treat as padding end.
        this.restartMarkerSeen = true;
        return 0xff;
      }
      // Any other marker terminates the entropy data.
      this.pos = this.bytes.length;
      return 0xff;
    }
    this.pos += 1;
    return value;
  }

  readBit(): number {
    if (this.bits === 0) {
      this.buffer = this.nextByte();
      this.bits = 8;
    }
    this.bits -= 1;
    return (this.buffer >> this.bits) & 1;
  }

  readBits(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i += 1) value = (value << 1) | this.readBit();
    return value;
  }

  /** Align to the next byte and consume the expected restart marker. */
  alignToRestart(): boolean {
    this.bits = 0;
    this.buffer = 0;
    if (
      this.pos + 1 < this.bytes.length
      && this.bytes[this.pos] === 0xff
      && this.bytes[this.pos + 1] >= 0xd0
      && this.bytes[this.pos + 1] <= 0xd7
    ) {
      this.pos += 2;
      return true;
    }
    // The marker may already have been consumed by nextByte().
    if (this.restartMarkerSeen) {
      this.restartMarkerSeen = false;
      // nextByte() did not advance past the marker; step over it now.
      if (
        this.pos + 1 < this.bytes.length
        && this.bytes[this.pos] === 0xff
        && this.bytes[this.pos + 1] >= 0xd0
        && this.bytes[this.pos + 1] <= 0xd7
      ) {
        this.pos += 2;
      }
      return true;
    }
    return false;
  }
}

function huffmanDecode(reader: BitReader, table: HuffmanTable): number {
  let code = 0;
  for (let len = 1; len <= 16; len += 1) {
    code = (code << 1) | reader.readBit();
    if (table.maxCode[len] >= 0 && code >= table.minCode[len] && code <= table.maxCode[len]) {
      return table.symbols[table.valPtr[len] + (code - table.minCode[len])];
    }
  }
  return -1;
}

function receiveAndExtend(reader: BitReader, count: number): number {
  if (count === 0) return 0;
  const value = reader.readBits(count);
  if (value < 1 << (count - 1)) return value - ((1 << count) - 1);
  return value;
}

function idctBlock(input: Float32Array, out: Uint8Array, outOffset: number, outStride: number): void {
  // Two-pass separable IDCT: rows then columns, output clamped 0-255
  // with the +128 level shift applied at the end.
  const temp = new Float32Array(64);
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      let sum = 0;
      for (let u = 0; u < 8; u += 1) sum += input[y * 8 + u] * IDCT_COS[u * 8 + x];
      temp[y * 8 + x] = sum * 0.5;
    }
  }
  for (let x = 0; x < 8; x += 1) {
    for (let y = 0; y < 8; y += 1) {
      let sum = 0;
      for (let v = 0; v < 8; v += 1) sum += temp[v * 8 + x] * IDCT_COS[v * 8 + y];
      const value = Math.round(sum * 0.5 + 128);
      out[outOffset + y * outStride + x] = value < 0 ? 0 : value > 255 ? 255 : value;
    }
  }
}

export function decodeJpegToGrayV15(bytes: Uint8Array): RasterDecodedGrayV15 | null {
  try {
    return decode(bytes);
  } catch {
    return null;
  }
}

function decode(bytes: Uint8Array): RasterDecodedGrayV15 | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const quantTables = new Map<number, Uint8Array>();
  const dcTables = new Map<number, HuffmanTable>();
  const acTables = new Map<number, HuffmanTable>();
  let components: ComponentSpec[] | null = null;
  let width = 0;
  let height = 0;
  let restartInterval = 0;
  let pos = 2;

  const readSegment = (): { marker: number; start: number; length: number } | null => {
    while (pos < bytes.length && bytes[pos] !== 0xff) pos += 1;
    while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
    if (pos >= bytes.length) return null;
    const marker = bytes[pos];
    pos += 1;
    if (marker === 0xd9) return { marker, start: pos, length: 0 };
    if (marker >= 0xd0 && marker <= 0xd7) return { marker, start: pos, length: 0 };
    if (pos + 2 > bytes.length) return null;
    const length = (bytes[pos] << 8) | bytes[pos + 1];
    if (length < 2 || pos + length > bytes.length) return null;
    const segment = { marker, start: pos + 2, length: length - 2 };
    // For SOS this lands exactly on the first entropy byte, which the
    // SOS handler consumes directly instead of scanning further.
    pos += length;
    return segment;
  };

  for (;;) {
    const segment = readSegment();
    if (!segment) return null;
    const { marker, start, length } = segment;
    if (marker === 0xda) {
      // Start of scan: header sits between `start` and the entropy data.
      if (!components) return null;
      const scanCount = bytes[start];
      if (scanCount !== components.length) return null;
      for (let i = 0; i < scanCount; i += 1) {
        const id = bytes[start + 1 + i * 2];
        const tables = bytes[start + 2 + i * 2];
        const component = components.find((entry) => entry.id === id);
        if (!component) return null;
        component.dcTableId = tables >> 4;
        component.acTableId = tables & 0x0f;
      }
      return decodeScan(bytes, start + 1 + scanCount * 2 + 3, {
        components,
        quantTables,
        dcTables,
        acTables,
        width,
        height,
        restartInterval,
      });
    }
    if (marker === 0xdb) {
      let offset = start;
      const end = start + length;
      while (offset < end) {
        const precisionAndId = bytes[offset];
        offset += 1;
        if (precisionAndId >> 4 !== 0) return null; // 16-bit quantizers unsupported
        const table = new Uint8Array(64);
        for (let i = 0; i < 64; i += 1) table[i] = bytes[offset + i];
        offset += 64;
        quantTables.set(precisionAndId & 0x0f, table);
      }
      continue;
    }
    if (marker === 0xc4) {
      let offset = start;
      const end = start + length;
      while (offset < end) {
        const classAndId = bytes[offset];
        offset += 1;
        const counts = bytes.slice(offset, offset + 16);
        offset += 16;
        const total = counts.reduce((sum, value) => sum + value, 0);
        const symbols = bytes.slice(offset, offset + total);
        offset += total;
        const table = buildHuffmanTable(counts, symbols);
        if (classAndId >> 4 === 0) dcTables.set(classAndId & 0x0f, table);
        else acTables.set(classAndId & 0x0f, table);
      }
      continue;
    }
    if (marker === 0xc0 || marker === 0xc1) {
      const precision = bytes[start];
      if (precision !== 8) return null;
      height = (bytes[start + 1] << 8) | bytes[start + 2];
      width = (bytes[start + 3] << 8) | bytes[start + 4];
      const count = bytes[start + 5];
      if (count !== 1 && count !== 3) return null;
      if (width <= 0 || height <= 0 || width > 4096 || height > 4096) return null;
      components = [];
      for (let i = 0; i < count; i += 1) {
        const sampling = bytes[start + 7 + i * 3];
        const h = sampling >> 4;
        const v = sampling & 0x0f;
        if (h < 1 || h > 2 || v < 1 || v > 2) return null;
        components.push({
          id: bytes[start + 6 + i * 3],
          h,
          v,
          quantTableId: bytes[start + 8 + i * 3],
          dcTableId: 0,
          acTableId: 0,
        });
      }
      continue;
    }
    if (marker === 0xc2 || marker === 0xc3 || marker === 0xc5 || marker === 0xc6 || marker === 0xc7
      || marker === 0xc9 || marker === 0xca || marker === 0xcb || marker === 0xcd || marker === 0xce
      || marker === 0xcf || marker === 0xcc) {
      return null; // progressive / lossless / arithmetic: unsupported subset
    }
    if (marker === 0xdd) {
      restartInterval = (bytes[start] << 8) | bytes[start + 1];
      continue;
    }
    if (marker === 0xd9) return null;
    // APPn / COM / others: skipped by segment length already.
  }
}

type ScanContext = {
  components: ComponentSpec[];
  quantTables: Map<number, Uint8Array>;
  dcTables: Map<number, HuffmanTable>;
  acTables: Map<number, HuffmanTable>;
  width: number;
  height: number;
  restartInterval: number;
};

function decodeScan(bytes: Uint8Array, entropyStart: number, ctx: ScanContext): RasterDecodedGrayV15 | null {
  const { components, width, height } = ctx;
  const maxH = Math.max(...components.map((entry) => entry.h));
  const maxV = Math.max(...components.map((entry) => entry.v));
  const luma = components[0];
  // The checks need luma at full image resolution.
  if (luma.h !== maxH || luma.v !== maxV) return null;
  for (const component of components) {
    if (!ctx.quantTables.has(component.quantTableId)
      || !ctx.dcTables.has(component.dcTableId)
      || !ctx.acTables.has(component.acTableId)) return null;
  }
  const gray = new Uint8Array(width * height);
  const mcusX = Math.ceil(width / (maxH * 8));
  const mcusY = Math.ceil(height / (maxV * 8));
  const totalMcus = mcusX * mcusY;
  const reader = new BitReader(bytes, entropyStart);
  const dcPred = new Map<number, number>(components.map((entry) => [entry.id, 0]));
  const block = new Float32Array(64);
  const idctTemp = new Uint8Array(64);

  const decodeBlock = (component: ComponentSpec, keep: boolean, outX: number, outY: number): boolean => {
    const dcTable = ctx.dcTables.get(component.dcTableId)!;
    const acTable = ctx.acTables.get(component.acTableId)!;
    const quant = ctx.quantTables.get(component.quantTableId)!;
    const category = huffmanDecode(reader, dcTable);
    if (category < 0 || category > 15) return false;
    const diff = receiveAndExtend(reader, category);
    const dc = (dcPred.get(component.id) ?? 0) + diff;
    dcPred.set(component.id, dc);
    block.fill(0);
    block[0] = dc * quant[0];
    let k = 1;
    while (k < 64) {
      const symbol = huffmanDecode(reader, acTable);
      if (symbol < 0) return false;
      const run = symbol >> 4;
      const size = symbol & 0x0f;
      if (size === 0) {
        if (run !== 15) break; // EOB
        k += 16;
        continue;
      }
      k += run;
      if (k > 63) return false;
      const value = receiveAndExtend(reader, size);
      block[ZIGZAG[k]] = value * quant[k];
      k += 1;
    }
    if (keep) {
      // Place the 8x8 block, cropped at the image edges.
      idctBlock(block, idctTemp, 0, 8);
      for (let y = 0; y < 8; y += 1) {
        const targetY = outY + y;
        if (targetY >= height) break;
        for (let x = 0; x < 8; x += 1) {
          const targetX = outX + x;
          if (targetX >= width) break;
          gray[targetY * width + targetX] = idctTemp[y * 8 + x];
        }
      }
    }
    return true;
  };

  let mcuIndex = 0;
  for (let my = 0; my < mcusY; my += 1) {
    for (let mx = 0; mx < mcusX; mx += 1) {
      if (ctx.restartInterval > 0 && mcuIndex > 0 && mcuIndex % ctx.restartInterval === 0) {
        if (!reader.alignToRestart()) return null;
        for (const component of components) dcPred.set(component.id, 0);
      }
      for (const component of components) {
        const isLuma = component === luma;
        for (let by = 0; by < component.v; by += 1) {
          for (let bx = 0; bx < component.h; bx += 1) {
            const outX = (mx * component.h + bx) * 8;
            const outY = (my * component.v + by) * 8;
            if (!decodeBlock(component, isLuma, outX, outY)) return null;
          }
        }
      }
      mcuIndex += 1;
      if (mcuIndex > totalMcus) return null;
    }
  }
  return { width, height, gray };
}
