// Images are redrawn onto a canvas and encoded again (BRIEF 9). The new file is built from
// pixels only, so EXIF (GPS, camera, dates), XMP, IPTC, comments and colour profiles are gone.
// The browser applies the EXIF orientation while decoding, so photos keep the right way up.

/** Longest side after redrawing. Keeps memory use safe on 2 GB phones. */
export const MAX_IMAGE_SIDE = 4096;

const QUALITY = 0.9;

function loadImage(bytes: Uint8Array, type: string): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const img = new Image();
  img.decoding = "async";
  return new Promise<HTMLImageElement>((resolve, reject) => {
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image"));
    img.src = url;
  }).finally(() => URL.revokeObjectURL(url));
}

function toBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, QUALITY));
}

export async function cleanImage(bytes: Uint8Array, type: string): Promise<{ data: Uint8Array; type: string }> {
  const img = await loadImage(bytes, type);
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) throw new Error("image");
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("image");
  if (type === "image/jpeg") {
    // JPEG has no transparency: paint white first so transparent edges do not turn black.
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  // Some browsers cannot encode WebP; they return PNG instead, which is fine.
  const blob = await toBlob(canvas, type);
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error("image");
  return { data: new Uint8Array(await blob.arrayBuffer()), type: blob.type || "image/png" };
}
