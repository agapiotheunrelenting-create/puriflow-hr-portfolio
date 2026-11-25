// Phone photos are often 4 to 8 MB, and the AI reads a photo of up to about 3.7 MB, so a large photo is made smaller
// in the browser before it's uploaded (the owner, 14 Oct 2026: a photographed CV "couldn't be read"). 2400 pixels on
// the long side keeps a CV or ID easy to read. PDFs and Word files are uploaded as they are.
const LIMIT = 3_000_000;
const SIDE = 2400;

export async function smallerPhoto(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size <= LIMIT || typeof createImageBitmap !== "function") return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, SIDE / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * k);
    canvas.height = Math.round(bmp.height * k);
    const g = canvas.getContext("2d");
    if (!g) return file;
    // a see-through PNG on white, not black
    g.fillStyle = "#fff";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    for (const quality of [0.85, 0.72, 0.6]) {
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
      if (blob && blob.size <= LIMIT) return new File([blob], `${file.name.replace(/\.[a-z0-9]+$/i, "")}.jpg`, { type: "image/jpeg" });
    }
  } catch {
    /* the original goes up; the server says if it's too large to read */
  }
  return file;
}
