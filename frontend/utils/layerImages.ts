import type { types } from '../wailsjs/go/models';
import { blobToDataUrl, isImageRef, normalizeImageSrc } from './imageSource';

export const layerDragType = 'application/artifex-image-layer';

export function readDraggedLayer(data: string): types.ImageLayer | undefined {
  try {
    const layer = JSON.parse(data);
    if (typeof layer?.name !== 'string' || typeof layer.src !== 'string') return;
    if (isImageRef(layer.src) || layer.src.startsWith('data:image/')) return { name: layer.name, src: layer.src };
  } catch {
    return undefined;
  }
}

export async function composeLayerImage(sources: string[]): Promise<string> {
  if (!sources.length) throw new Error('没有可合成的图层');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法创建图层合成画布');

  for (const [index, source] of sources.entries()) {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.src = normalizeImageSrc(source);
    await image.decode();
    if (index === 0) {
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
    }
    context.drawImage(image, 0, 0);
  }

  const png = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('无法导出分层合成图')), 'image/png');
  });
  return blobToDataUrl(png);
}
