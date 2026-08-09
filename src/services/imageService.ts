import sharp from 'sharp';
import { MAX_IMAGE_WIDTH_PX } from '../config/constants';

export interface OptimizedImage {
  buffer: Buffer;
  format: string;
}

export async function optimizeImage(input: Buffer): Promise<OptimizedImage> {
  const image = sharp(input);
  const metadata = await image.metadata();

  if (metadata.width && metadata.width > MAX_IMAGE_WIDTH_PX) {
    image.resize({ width: MAX_IMAGE_WIDTH_PX });
  }

  const buffer = await image.toBuffer();
  const outputMetadata = await sharp(buffer).metadata();
  return { buffer, format: outputMetadata.format ?? metadata.format ?? 'unknown' };
}
