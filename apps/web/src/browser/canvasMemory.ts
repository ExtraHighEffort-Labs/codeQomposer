/** Releases a canvas element's backing store immediately instead of waiting for GC. */
export function releaseCanvasMemory(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  if (canvas.width !== 0) canvas.width = 0;
  if (canvas.height !== 0) canvas.height = 0;
}

/** Drops an offscreen image element's decoded source reference after drawing. */
export function releaseImageElement(image: HTMLImageElement | null | undefined): void {
  if (!image) return;
  image.src = "";
}
