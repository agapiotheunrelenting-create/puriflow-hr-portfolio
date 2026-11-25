// Small image helpers for signatures, without native image libraries: read a PNG/JPEG's size,
// decode it to pixels (resvg draws it), make a white paper background transparent, crop to the ink
// and write a PNG. Used for uploaded signature images.
import zlib from "node:zlib";
import { Resvg } from "@resvg/resvg-js";

export type ImageInfo = { type: "png" | "jpeg"; width: number; height: number };

/** The type and pixel size of a PNG or JPEG, or null for anything else. */
export function imageInfo(buf: Buffer): ImageInfo | null {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.toString("ascii", 12, 16) === "IHDR") {
    return { type: "png", width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = buf[i + 1]!;
      // start-of-frame markers carry the size (not DHT c4, JPG c8, DAC cc)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { type: "jpeg", height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}

/** RGBA pixels → PNG (8-bit, colour type 6). */
export function encodePng(width: number, height: number, rgba: Buffer): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Decode a PNG/JPEG to RGBA pixels, scaled down to fit maxWidth × maxHeight. */
export function decodeImage(buf: Buffer, maxWidth = 1600, maxHeight = 800) {
  const info = imageInfo(buf);
  if (!info || !info.width || !info.height) throw new Error("not a PNG or JPEG image");
  const scale = Math.min(1, maxWidth / info.width, maxHeight / info.height);
  const w = Math.max(1, Math.round(info.width * scale));
  const h = Math.max(1, Math.round(info.height * scale));
  const mime = info.type === "png" ? "image/png" : "image/jpeg";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image width="${w}" height="${h}" preserveAspectRatio="none" href="data:${mime};base64,${buf.toString("base64")}"/></svg>`;
  const r = new Resvg(svg, { font: { loadSystemFonts: false } }).render();
  return { width: r.width, height: r.height, pixels: Buffer.from(r.pixels) };
}

/**
 * A photo or scan of a signature → a transparent PNG of just the ink: light paper becomes transparent
 * (with a soft edge), the darkest ink stays, and the picture is cropped to the signature with a small margin.
 * Returns null when nothing that looks like ink is found.
 */
export function cleanSignatureImage(buf: Buffer): { png: Buffer; width: number; height: number } | null {
  const { width, height, pixels } = decodeImage(buf);
  // paper brightness: the 90th percentile of luminance (most of a signature picture is paper)
  const lum = new Uint8Array(width * height);
  const hist = new Uint32Array(256);
  for (let i = 0; i < width * height; i++) {
    const a = pixels[i * 4 + 3]! / 255;
    // a transparent pixel counts as paper
    const l = Math.round((0.299 * pixels[i * 4]! + 0.587 * pixels[i * 4 + 1]! + 0.114 * pixels[i * 4 + 2]!) * a + 255 * (1 - a));
    lum[i] = l;
    hist[l]!++;
  }
  let seen = 0;
  let paper = 255;
  for (let l = 0; l < 256; l++) {
    seen += hist[l]!;
    if (seen >= width * height * 0.9) {
      paper = l;
      break;
    }
  }
  // ink is anything clearly darker than the paper; fade in over a band so edges stay smooth
  const solid = Math.max(0, paper - 90);
  const clear = Math.max(solid + 20, paper - 35);
  const out = Buffer.alloc(width * height * 4);
  let minX = width,
    minY = height,
    maxX = -1,
    maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const l = lum[i]!;
      const alpha = l <= solid ? 255 : l >= clear ? 0 : Math.round((255 * (clear - l)) / (clear - solid));
      const srcA = pixels[i * 4 + 3]!;
      const a = Math.round((alpha * srcA) / 255);
      if (a === 0) continue;
      out[i * 4] = pixels[i * 4]!;
      out[i * 4 + 1] = pixels[i * 4 + 1]!;
      out[i * 4 + 2] = pixels[i * 4 + 2]!;
      out[i * 4 + 3] = a;
      if (a > 40) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0 || (maxX - minX + 1) * (maxY - minY + 1) < 30) return null;
  const pad = Math.round(Math.max(maxX - minX, maxY - minY) * 0.04) + 2;
  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const x1 = Math.min(width - 1, maxX + pad);
  const y1 = Math.min(height - 1, maxY + pad);
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;
  const crop = Buffer.alloc(cw * ch * 4);
  for (let y = 0; y < ch; y++) out.copy(crop, y * cw * 4, ((y0 + y) * width + x0) * 4, ((y0 + y) * width + x1 + 1) * 4);
  return { png: encodePng(cw, ch, crop), width: cw, height: ch };
}
