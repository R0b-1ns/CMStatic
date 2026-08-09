import sharp from 'sharp';
import { MAX_IMAGE_WIDTH_PX } from '../config/constants';

export async function optimizeImage(input: Buffer): Promise<Buffer> {
  const image = sharp(input);
  const metadata = await image.metadata();

  if (metadata.width && metadata.width > MAX_IMAGE_WIDTH_PX) {
    image.resize({ width: MAX_IMAGE_WIDTH_PX });
  }

  return image.toBuffer();
}
