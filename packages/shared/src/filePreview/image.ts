import { decode as decodeTiffFile } from "tiff";

/**
 * Image decoding for formats a platform cannot show natively. TIFF decodes to
 * RGBA in JavaScript; the web paints that to a canvas and the phone wraps it
 * in a BMP, which every native image view can display.
 */

export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  /** Width × height × 4 bytes, row-major, non-premultiplied. */
  readonly rgba: Uint8ClampedArray;
}

/** Refuse images whose pixels alone would take hundreds of megabytes. */
export const IMAGE_MAX_PIXELS = 40_000_000;

function sampleTo8Bit(bitsPerSample: number, float: boolean) {
  if (float) return (value: number) => Math.max(0, Math.min(255, Math.round(value * 255)));
  if (bitsPerSample === 16) return (value: number) => value >> 8;
  if (bitsPerSample === 32) return (value: number) => Math.round((value / 0xffffffff) * 255);
  if (bitsPerSample === 1) return (value: number) => (value ? 255 : 0);
  return (value: number) => value;
}

export function decodeTiff(bytes: Uint8Array): RgbaImage {
  const [header] = decodeTiffFile(bytes, { ignoreImageData: true, pages: [0] });
  if (!header) throw new Error("This TIFF has no image.");
  if (header.width * header.height > IMAGE_MAX_PIXELS) {
    throw new Error("This TIFF is too large to preview.");
  }
  let page;
  try {
    [page] = decodeTiffFile(bytes, { pages: [0] });
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : "";
    throw new Error(
      /compression/i.test(reason)
        ? "This TIFF uses a compression the preview cannot decode."
        : "This TIFF could not be decoded.",
      { cause: cause },
    );
  }
  if (!page) throw new Error("This TIFF has no image.");
  const { width, height, data } = page;
  const samples = page.samplesPerPixel;
  const photometric = page.type;
  const float = page.sampleFormat === 3;
  const to8 = sampleTo8Bit(page.bitsPerSample, float);
  const palette = page.palette;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const pixelCount = width * height;
  const hasAlpha = page.alpha;
  const extra = samples - (photometric === 2 || photometric === 6 ? 3 : photometric === 5 ? 4 : 1);

  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    const source = pixel * samples;
    const target = pixel * 4;
    let red: number;
    let green: number;
    let blue: number;
    if (photometric === 3 && palette) {
      const entry = palette[data[source]!] ?? [0, 0, 0];
      red = entry[0] >> 8;
      green = entry[1] >> 8;
      blue = entry[2] >> 8;
    } else if (photometric === 0 || photometric === 1 || photometric === 3) {
      const value = to8(data[source]!);
      const gray = photometric === 0 ? 255 - value : value;
      red = gray;
      green = gray;
      blue = gray;
    } else if (photometric === 5) {
      const cyan = to8(data[source]!);
      const magenta = to8(data[source + 1]!);
      const yellow = to8(data[source + 2]!);
      const black = to8(data[source + 3]!);
      red = 255 - Math.min(255, cyan + black);
      green = 255 - Math.min(255, magenta + black);
      blue = 255 - Math.min(255, yellow + black);
    } else {
      red = to8(data[source]!);
      green = to8(data[source + 1]!);
      blue = to8(data[source + 2]!);
    }
    rgba[target] = red;
    rgba[target + 1] = green;
    rgba[target + 2] = blue;
    rgba[target + 3] = hasAlpha && extra > 0 ? to8(data[source + samples - 1]!) : 255;
  }
  return { width, height, rgba };
}

/** Nearest-neighbour downscale so the longest side is at most `maxDimension`. */
export function downscaleRgba(image: RgbaImage, maxDimension: number): RgbaImage {
  const scale = Math.min(1, maxDimension / Math.max(image.width, image.height));
  if (scale >= 1) return image;
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.min(image.height - 1, Math.floor(y / scale));
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(image.width - 1, Math.floor(x / scale));
      const source = (sourceY * image.width + sourceX) * 4;
      const target = (y * width + x) * 4;
      rgba[target] = image.rgba[source]!;
      rgba[target + 1] = image.rgba[source + 1]!;
      rgba[target + 2] = image.rgba[source + 2]!;
      rgba[target + 3] = image.rgba[source + 3]!;
    }
  }
  return { width, height, rgba };
}

/**
 * Encode RGBA as a 32-bit BMP (BITMAPV4HEADER with an alpha mask) so native
 * image views keep transparency.
 */
export function encodeBmp(image: RgbaImage): Uint8Array {
  const { width, height, rgba } = image;
  const headerSize = 14 + 108;
  const pixelBytes = width * height * 4;
  const output = new Uint8Array(headerSize + pixelBytes);
  const view = new DataView(output.buffer);
  output[0] = 0x42;
  output[1] = 0x4d;
  view.setUint32(2, output.length, true);
  view.setUint32(10, headerSize, true);
  view.setUint32(14, 108, true);
  view.setInt32(18, width, true);
  view.setInt32(22, -height, true); // top-down rows
  view.setUint16(26, 1, true);
  view.setUint16(28, 32, true);
  view.setUint32(30, 3, true); // BI_BITFIELDS
  view.setUint32(34, pixelBytes, true);
  view.setUint32(38, 2835, true);
  view.setUint32(42, 2835, true);
  view.setUint32(54, 0x00ff0000, true); // red mask
  view.setUint32(58, 0x0000ff00, true); // green mask
  view.setUint32(62, 0x000000ff, true); // blue mask
  view.setUint32(66, 0xff000000, true); // alpha mask
  view.setUint32(70, 0x57696e20, true); // "Win " colour space
  let target = headerSize;
  for (let source = 0; source < rgba.length; source += 4) {
    output[target] = rgba[source + 2]!;
    output[target + 1] = rgba[source + 1]!;
    output[target + 2] = rgba[source]!;
    output[target + 3] = rgba[source + 3]!;
    target += 4;
  }
  return output;
}
