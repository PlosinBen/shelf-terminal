import path from 'node:path';
import { nativeImage } from 'electron';

export const MAX_RASTER_IMAGE_BYTES = 16 * 1024 * 1024;

export const rasterTypes = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
]);
const rasterSignatures = {
  png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpeg: Buffer.from([0xff, 0xd8, 0xff]),
};

export function rasterType(filename: string): string | undefined {
  return rasterTypes.get(path.extname(filename).toLowerCase());
}

export function hasRasterSignature(bytes: Buffer, type: string): boolean {
  const signature = type === 'image/png' ? rasterSignatures.png : rasterSignatures.jpeg;
  return bytes.subarray(0, signature.length).equals(signature);
}

export function canDecodeRaster(bytes: Buffer): boolean {
  return !nativeImage.createFromBuffer(bytes).isEmpty();
}
