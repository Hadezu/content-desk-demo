import { CONTENT_DESK_LIMITS as limits } from '../../src/content-desk-contract';
import { invalid } from './schema';

const signature = [137, 80, 78, 71, 13, 10, 26, 10];
const formats: Record<number, { channels: number; depths: number[] }> = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16] },
  2: { channels: 3, depths: [8, 16] },
  3: { channels: 1, depths: [1, 2, 4, 8] },
  4: { channels: 2, depths: [8, 16] },
  6: { channels: 4, depths: [8, 16] },
};

const bad = (message = 'Upload a valid non-interlaced PNG within the byte and dimension limits.') =>
  invalid(message, 'invalid_media');
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

export function pngBytes(data: string) {
  if (data.length > 4 * Math.ceil(limits.pngBytes / 3) || data.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) bad();
  const raw = atob(data);
  if (raw.length > limits.pngBytes || btoa(raw) !== data) bad();
  return Uint8Array.from(raw, char => char.charCodeAt(0));
}

function crc32(bytes: Uint8Array, from: number, to: number) {
  let crc = -1;
  for (let index = from; index < to; index++) {
    crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[index]) & 255];
  }
  return (crc ^ -1) >>> 0;
}

async function checkScanlines(parts: Uint8Array[], rowSize: number, rows: number) {
  const source = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    source.set(part, offset);
    offset += part.length;
  }
  const reader = new Blob([source]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const expected = rows * rowSize;
  let decoded = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (decoded + value.length > expected) {
        await reader.cancel();
        bad();
      }
      const filterIndex = (rowSize - decoded % rowSize) % rowSize;
      for (let index = filterIndex; index < value.length; index += rowSize) {
        if (value[index] > 4) {
          await reader.cancel();
          bad();
        }
      }
      decoded += value.length;
    }
    if (decoded !== expected) bad();
  } catch {
    bad();
  } finally {
    reader.releaseLock();
  }
}

export async function inspectPng(data: string) {
  const bytes = pngBytes(data);
  if (bytes.length < 45 || signature.some((byte, i) => byte !== bytes[i])) bad();
  const view = new DataView(bytes.buffer);
  if (view.getUint32(8) !== 13 || String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') bad();
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const depth = bytes[24];
  const color = bytes[25];
  const format = formats[color];
  if (!width || !height || width > limits.pngDimension || height > limits.pngDimension ||
      !format || !format.depths.includes(depth) || bytes[26] || bytes[27] || bytes[28]) bad();
  const images: Uint8Array[] = [];
  let palette = false;
  let pastImages = false;
  let ended = false;
  for (let offset = 8; offset < bytes.length;) {
    if (offset + 12 > bytes.length) bad();
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const end = offset + 8 + length;
    if (!/^[A-Za-z]{4}$/.test(type) || end + 4 > bytes.length ||
        crc32(bytes, offset + 4, end) !== view.getUint32(end)) bad();
    if (type !== 'IDAT' && images.length > 0) pastImages = true;
    switch (type) {
      case 'IHDR':
        if (offset !== 8) bad();
        break;
      case 'PLTE':
        if (palette || images.length || length < 3 || length > 768 || length % 3 !== 0 ||
            color === 0 || color === 4 || (color === 3 && length / 3 > 2 ** depth)) bad();
        palette = true;
        break;
      case 'IDAT':
        if (pastImages || (color === 3 && !palette)) bad();
        images.push(bytes.subarray(offset + 8, end));
        break;
      case 'IEND':
        if (length || !images.length || end + 4 !== bytes.length) bad();
        ended = true;
        break;
      default:
        if (type[0] === type[0].toUpperCase() || ['acTL', 'fcTL', 'fdAT'].includes(type)) bad();
    }
    offset = end + 4;
  }
  if (!ended) bad();
  await checkScanlines(images, 1 + Math.ceil(width * depth * format.channels / 8), height);
  return { bytes: bytes.length, width, height };
}
