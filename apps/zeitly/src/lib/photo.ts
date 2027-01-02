/** The browser reads the picture upright; null when it cannot read it at all. */
async function decode(file: Blob): Promise<{ image: CanvasImageSource; width: number; height: number } | null> {
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(file).catch(() => null);
    if (bmp) return { image: bmp, width: bmp.width, height: bmp.height };
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image.naturalWidth ? { image, width: image.naturalWidth, height: image.naturalHeight } : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Phones draw no larger canvas than this. */
const AREA = 16_000_000;
const EDGE = 16_000;

/** Drawn anew as a JPEG at this size of the original (0 to 1). */
async function redraw(file: Blob, scale: (width: number, height: number) => number): Promise<Blob | null> {
  const pic = await decode(file);
  if (!pic) return null;
  const by = Math.min(1, scale(pic.width, pic.height), Math.sqrt(AREA / (pic.width * pic.height)), EDGE / Math.max(pic.width, pic.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(pic.width * by));
  canvas.height = Math.max(1, Math.round(pic.height * by));
  const g = canvas.getContext('2d');
  if (!g) return null;
  g.fillStyle = '#fff'; // a JPEG has no see-through parts, they would turn black
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(pic.image, 0, 0, canvas.width, canvas.height);
  return new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.86));
}

/** A photo as a JPEG of at most 1600 pixels, so that it is quick to send; small ones and other files stay as they are. */
export async function smallPhoto(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/') || file.size < 400 * 1024) return file;
  return (await redraw(file, (w, h) => 1600 / Math.max(w, h)).catch(() => null)) ?? file;
}

const isPdf = async (file: Blob) => (await file.slice(0, 5).text()) === '%PDF-';
/**
 * A receipt: a PDF as it is, a photo always drawn anew, since what the camera wrote into the file, such as the place, is
 * nobody's business. A long one keeps enough width to be read. Null for anything that cannot be opened.
 */
export async function receiptPhoto(file: File): Promise<Blob | null> {
  if (await isPdf(file)) return file.type === 'application/pdf' ? file : new Blob([file], { type: 'application/pdf' });
  return redraw(file, (w, h) => Math.max(2000 / Math.max(w, h), 1080 / Math.min(w, h))).catch(() => null);
}
