import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { optimizeImage } from '../../src/services/imageService';

describe('optimizeImage', () => {
  it('resizes an image wider than the max width down to the max width', async () => {
    const input = await sharp({
      create: { width: 3000, height: 1000, channels: 3, background: { r: 255, g: 0, b: 0 } },
    })
      .jpeg()
      .toBuffer();

    const result = await optimizeImage(input);
    const outputMeta = await sharp(result.buffer).metadata();

    expect(outputMeta.width).toBe(2000);
    expect(result.format).toBe('jpeg');
  });

  it('leaves an image narrower than the max width unresized', async () => {
    const input = await sharp({
      create: { width: 800, height: 600, channels: 3, background: { r: 0, g: 255, b: 0 } },
    })
      .png()
      .toBuffer();

    const result = await optimizeImage(input);
    const outputMeta = await sharp(result.buffer).metadata();

    expect(outputMeta.width).toBe(800);
    expect(result.format).toBe('png');
  });

  it('reports the true output format when sharp rasterizes SVG input to PNG', async () => {
    const svgInput = Buffer.from(
      '<svg width="3000" height="1000" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="red"/></svg>'
    );
    const result = await optimizeImage(svgInput);
    expect(result.format).toBe('png');
  });
});
