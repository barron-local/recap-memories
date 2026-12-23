import exifr from 'exifr';
import type { PhotoItem } from '../types/recap';

const IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i;
const HEIC_EXTENSION = /\.(heic|heif)$/i;
const BANK_SLIP_KEYWORDS =
  /(kplus|k-plus|scb|krungthai|ktb|bbl|krungsri|ttb|gsb|mymo|truemoney|promptpay|makebykbank|e-?slip|bankslip|slip)/i;

function loadImageElement(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/**
 * Reads image width & height from the first 64KB of PNG/JPEG/GIF/WebP
 * in <0.1ms without decoding any pixels.
 */
async function readDimensionsFromHeader(
  file: Blob
): Promise<{ width: number; height: number } | null> {
  try {
    const buf = await file.slice(0, 65536).arrayBuffer();
    const view = new DataView(buf);
    if (buf.byteLength < 24) return null;

    // PNG: 89 50 4E 47
    if (view.getUint32(0) === 0x89504e47) {
      return { width: view.getUint32(16), height: view.getUint32(20) };
    }

    // GIF: 47 49 46 38
    if (view.getUint32(0) === 0x47494638) {
      return {
        width: view.getUint16(6, true),
        height: view.getUint16(8, true),
      };
    }

    // JPEG: FF D8
    if (view.getUint16(0) === 0xffd8) {
      let offset = 2;
      while (offset + 8 < buf.byteLength) {
        if (view.getUint8(offset) !== 0xff) break;
        const marker = view.getUint8(offset + 1);
        if (
          marker === 0xc0 ||
          marker === 0xc1 ||
          marker === 0xc2 ||
          marker === 0xc3
        ) {
          return {
            height: view.getUint16(offset + 5),
            width: view.getUint16(offset + 7),
          };
        }
        const segLen = view.getUint16(offset + 2);
        if (segLen < 2) break;
        offset += 2 + segLen;
      }
    }
  } catch {
    // Ignore header parse errors
  }
  return null;
}

async function getFastDimensionsAndSlipCheck(
  blob: Blob,
  url: string,
  file: File,
  hasCameraExif: boolean,
  exifWidth?: number,
  exifHeight?: number
): Promise<{ width: number; height: number; isBankSlip: boolean }> {
  const path = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
  if (BANK_SLIP_KEYWORDS.test(file.name) || BANK_SLIP_KEYWORDS.test(path)) {
    return {
      width: exifWidth || 1080,
      height: exifHeight || 1920,
      isBankSlip: true,
    };
  }

  const headerDims =
    exifWidth && exifHeight
      ? { width: exifWidth, height: exifHeight }
      : await readDimensionsFromHeader(blob);

  // Fast path: camera photos or non-portrait-slip aspect ratios skip pixel decode completely
  if (headerDims) {
    const ratio = headerDims.width / Math.max(headerDims.height, 1);
    if (hasCameraExif || ratio > 0.78 || ratio < 0.35) {
      return { width: headerDims.width, height: headerDims.height, isBankSlip: false };
    }
  }

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, {
        resizeWidth: 90,
        resizeHeight: 160,
        resizeQuality: 'low',
      });
      const width = headerDims?.width || bitmap.width;
      const height = headerDims?.height || bitmap.height;
      const isBankSlip = !hasCameraExif
        ? detectBankSlipFromSource(bitmap, width, height)
        : false;
      bitmap.close();
      return { width, height, isBankSlip };
    } catch {
      // Fallback to <img> below
    }
  }

  const img = await loadImageElement(url);
  const width = img?.naturalWidth || exifWidth || 1080;
  const height = img?.naturalHeight || exifHeight || 1080;
  const isBankSlip =
    img && !hasCameraExif && width / Math.max(height, 1) >= 0.35 && width / Math.max(height, 1) <= 0.78
      ? detectBankSlipFromSource(img, width, height)
      : false;
  return { width, height, isBankSlip };
}

function detectBankSlipFromSource(
  source: CanvasImageSource,
  w: number,
  h: number
): boolean {
  const ratio = w / Math.max(h, 1);
  if (ratio > 0.78 || ratio < 0.35) return false;

  const sw = 90;
  const sh = 160;
  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;

  ctx.drawImage(source, 0, 0, sw, sh);
  const { data } = ctx.getImageData(0, 0, sw, sh);

  const totalPixels = sw * sh;
  let whitePaperPixels = 0;
  let flatTransitions = 0;
  let marginWhitePixels = 0;
  let marginTotal = 0;
  let borderBrandPixels = 0;
  let borderPinkPixels = 0;
  let borderTotal = 0;
  let qrContrastTransitions = 0;

  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const idx = (y * sw + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const isPaperWhite = minC > 218 && maxC - minC < 24;

      if (isPaperWhite) whitePaperPixels++;

      if (x < 7 || x >= sw - 7) {
        marginTotal++;
        if (isPaperWhite) marginWhitePixels++;
      }

      // Check outer border & top header strip for Thai bank brand colors (e.g. GSB MyMo pink)
      const isOuterBorder = x < 10 || x >= sw - 10 || y < 22 || y >= sh - 16;
      if (isOuterBorder) {
        borderTotal++;
        const isGsbPink = r > 165 && b > 95 && r - g > 42 && b - g > 10;
        const isKplusGreen = g - r > 35 && g - b > 15;
        const isScbPurple = r > 60 && b > 90 && r - g > 18 && b - g > 25;
        const isKtbBblBlue = b - r > 45 && b - g > 10;
        const isBayYellow = r > 195 && g > 160 && b < 110;

        if (isGsbPink) borderPinkPixels++;
        if (isGsbPink || isKplusGreen || isScbPurple || isKtbBblBlue || isBayYellow) {
          borderBrandPixels++;
        }
      }

      if (x > 0) {
        const pIdx = idx - 4;
        const pr = data[pIdx];
        const pg = data[pIdx + 1];
        const pb = data[pIdx + 2];
        const diff = Math.abs(r - pr) + Math.abs(g - pg) + Math.abs(b - pb);
        if (diff < 14) flatTransitions++;

        // QR code zone (lower half of slip, high neutral B/W micro-contrast)
        if (y >= sh * 0.48 && y <= sh * 0.94) {
          const isNeutral = maxC - minC < 30;
          const prevNeutral = Math.max(pr, pg, pb) - Math.min(pr, pg, pb) < 30;
          if (isNeutral && prevNeutral) {
            const lum = (r + g + b) / 3;
            const prevLum = (pr + pg + pb) / 3;
            if (Math.abs(lum - prevLum) > 95) {
              qrContrastTransitions++;
            }
          }
        }
      }
    }
  }

  const whiteRatio = whitePaperPixels / totalPixels;
  const flatRatio = flatTransitions / totalPixels;
  const marginWhiteRatio = marginWhitePixels / Math.max(1, marginTotal);
  const borderPinkRatio = borderPinkPixels / Math.max(1, borderTotal);
  const borderBrandRatio = borderBrandPixels / Math.max(1, borderTotal);

  // GSB (MyMo) pink-bordered slip or other bank-bordered white receipt without QR
  if (
    whiteRatio >= 0.38 &&
    flatRatio >= 0.62 &&
    (borderPinkRatio >= 0.12 || borderBrandRatio >= 0.18)
  ) {
    return true;
  }

  // Slip with receipt white background + digital UI flatness + QR code density
  if (whiteRatio >= 0.46 && flatRatio >= 0.64 && qrContrastTransitions >= 42) {
    return true;
  }

  // Fallback for cropped slips with strong white receipt margins & flat UI text
  if (whiteRatio >= 0.62 && flatRatio >= 0.72 && marginWhiteRatio >= 0.62) {
    return true;
  }

  return false;
}

function scorePhoto(
  width: number,
  height: number,
  hasExifDate: boolean,
  fileSize: number
): number {
  let score = 0;
  const minDim = Math.min(width, height);
  const megapixels = (width * height) / 1_000_000;

  if (minDim < 300) {
    score -= 40; // likely thumbnail or icon
  } else {
    score += Math.min(megapixels * 5, 40);
  }

  if (hasExifDate) score += 25;
  if (fileSize > 300_000) score += 10;

  // Slight preference for standard photo aspect ratios (not ultra-thin screenshots)
  const ratio = width / Math.max(height, 1);
  if (ratio >= 0.5 && ratio <= 2.0) {
    score += 15;
  }

  return Math.round(score);
}

export async function scanPhotoFiles(
  files: FileList | File[],
  onProgress?: (done: number, total: number) => void
): Promise<PhotoItem[]> {
  const fileArray = Array.from(files).filter(
    (f) => f.type.startsWith('image/') || IMAGE_EXTENSIONS.test(f.name)
  );

  const total = fileArray.length;
  const results: PhotoItem[] = new Array(total);
  let completed = 0;
  let nextIndex = 0;

  const processOne = async (i: number) => {
    const file = fileArray[i];
    let date = new Date(file.lastModified);
    let hasExifDate = false;
    let camera: string | undefined;
    let exifWidth: number | undefined;
    let exifHeight: number | undefined;

    try {
      const exif = await exifr.parse(file, {
        pick: [
          'DateTimeOriginal',
          'CreateDate',
          'Make',
          'Model',
          'ExifImageWidth',
          'ExifImageHeight',
        ],
      });
      if (exif?.DateTimeOriginal instanceof Date) {
        date = exif.DateTimeOriginal;
        hasExifDate = true;
      } else if (exif?.CreateDate instanceof Date) {
        date = exif.CreateDate;
        hasExifDate = true;
      }
      if (exif?.Model) {
        camera = [exif.Make, exif.Model].filter(Boolean).join(' ').trim();
      }
      if (typeof exif?.ExifImageWidth === 'number') exifWidth = exif.ExifImageWidth;
      if (typeof exif?.ExifImageHeight === 'number') exifHeight = exif.ExifImageHeight;
    } catch {
      // Ignore EXIF parse errors on PNG/WebP
    }

    let displayBlob: Blob = file;
    const isHeic =
      HEIC_EXTENSION.test(file.name) ||
      file.type === 'image/heic' ||
      file.type === 'image/heif';

    if (isHeic) {
      try {
        const { default: heic2any } = await import('heic2any');
        const converted = await heic2any({
          blob: file,
          toType: 'image/jpeg',
          quality: 0.88,
        });
        displayBlob = Array.isArray(converted) ? converted[0] : converted;
      } catch {
        // Fallback to original file if browser natively decodes HEIC
      }
    }

    const url = URL.createObjectURL(displayBlob);
    const { width, height, isBankSlip } = await getFastDimensionsAndSlipCheck(
      displayBlob,
      url,
      file,
      Boolean(camera),
      exifWidth,
      exifHeight
    );
    const score = isBankSlip
      ? -100
      : scorePhoto(width, height, hasExifDate, file.size);

    results[i] = {
      id: `${file.name}-${file.lastModified}-${i}`,
      file,
      url,
      name: file.name,
      date,
      month: date.getMonth(),
      year: date.getFullYear(),
      width,
      height,
      score,
      selected: false,
      camera,
      isBankSlip,
    };

    completed++;
    if (onProgress && (completed % 5 === 0 || completed === total)) {
      onProgress(completed, total);
    }
  };

  // Process up to 24 images concurrently for near-instant scanning
  const CONCURRENCY = Math.min(24, Math.max(1, total));
  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (nextIndex < total) {
      const idx = nextIndex++;
      await processOne(idx);
    }
  });

  await Promise.all(workers);
  return results.sort((a, b) => a.date.getTime() - b.date.getTime());
}

/**
 * Automatically selects the best representative photos for a given year,
 * ensuring every month with available photos gets representation.
 */
export function autoCuratePhotos(
  photos: PhotoItem[],
  targetYear: number,
  maxTotal = 12
): PhotoItem[] {
  const nonSlipPhotos = photos.filter((p) => !p.isBankSlip);
  const cleanPhotos = nonSlipPhotos.length > 0 ? nonSlipPhotos : photos;
  const yearPhotos = cleanPhotos.filter((p) => p.year === targetYear);
  const pool = yearPhotos.length > 0 ? yearPhotos : cleanPhotos;

  const byMonth = new Map<number, PhotoItem[]>();
  for (const p of pool) {
    const list = byMonth.get(p.month) ?? [];
    list.push(p);
    byMonth.set(p.month, list);
  }

  // Sort each month's photos by score descending
  for (const [, list] of byMonth) {
    list.sort((a, b) => b.score - a.score);
  }

  const chosenIds = new Set<string>();

  // First pass: pick top 1 photo from each month (Jan -> Dec)
  for (let m = 0; m < 12; m++) {
    const list = byMonth.get(m);
    if (list && list.length > 0 && chosenIds.size < maxTotal) {
      chosenIds.add(list[0].id);
    }
  }

  // Second pass: if we still have room, pick next highest-scoring photos across the year
  if (chosenIds.size < maxTotal) {
    const remaining = [...pool]
      .filter((p) => !chosenIds.has(p.id))
      .sort((a, b) => b.score - a.score);
    for (const p of remaining) {
      if (chosenIds.size >= maxTotal) break;
      chosenIds.add(p.id);
    }
  }

  return photos.map((p) => ({
    ...p,
    selected: chosenIds.has(p.id),
  }));
}
