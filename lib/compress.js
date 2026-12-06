
import { canvasBlob, getPdfWriter } from './pdf.js';

const MAX_EDGE = 1700;
const MAX_RASTER_PIXELS = 28_000_000;

function paeth(left, above, corner) {
  const estimate = left + above - corner;
  const a = Math.abs(estimate - left);
  const b = Math.abs(estimate - above);
  const c = Math.abs(estimate - corner);
  if (a <= b && a <= c) return left;
  return b <= c ? above : corner;
}

async function inflate(bytes, length) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const output = new Uint8Array(length);
  let at = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > length) throw new Error('The image stream exceeds its dimensions.');
      output.set(value, at);
      at += value.length;
    }
    if (at !== length) throw new Error('The image stream has incomplete pixel data.');
    return output;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function decodeFlate(bytes, width, height, channels, predictor) {
  const rowBytes = width * channels;
  const isPng = predictor >= 10;
  const raw = await inflate(bytes, height * (rowBytes + Number(isPng)));
  if (predictor === 1) return raw;
  if (predictor === 2) {
    for (let row = 0; row < raw.length; row += rowBytes) {
      for (let i = row + channels; i < row + rowBytes; i++) raw[i] += raw[i - channels];
    }
    return raw;
  }

  const pixels = new Uint8Array(height * rowBytes);
  let input = 0;
  for (let row = 0; row < height; row++) {
    const filter = raw[input++];
    if (filter > 4) throw new Error('Unknown PNG row filter.');
    const start = row * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const at = start + x;
      const left = x >= channels ? pixels[at - channels] : 0;
      const above = row ? pixels[at - rowBytes] : 0;
      const corner = row && x >= channels ? pixels[at - rowBytes - channels] : 0;
      let correction = 0;
      if (filter === 1) correction = left;
      if (filter === 2) correction = above;
      if (filter === 3) correction = (left + above) >> 1;
      if (filter === 4) correction = paeth(left, above, corner);
      pixels[at] = raw[input++] + correction;
    }
  }
  return pixels;
}

async function imageSource(image, bytes) {
  if (image.filter === 'DCTDecode') {
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }), {
      imageOrientation: 'none', colorSpaceConversion: 'none'
    });
    if (bitmap.width === image.width && bitmap.height === image.height) return bitmap;
    bitmap.close();
    throw new Error('JPEG dimensions differ from the PDF image dictionary.');
  }
  const { width, height, channels, predictor } = image;
  const data = await decodeFlate(bytes, width, height, channels, predictor);
  const pixels = new ImageData(width, height);
  for (let src = 0, dest = 0; src < data.length; src += channels, dest += 4) {
    pixels.data[dest] = data[src];
    pixels.data[dest + 1] = data[src + (channels === 3 ? 1 : 0)];
    pixels.data[dest + 2] = data[src + (channels === 3 ? 2 : 0)];
    pixels.data[dest + 3] = 255;
  }
  return createImageBitmap(pixels);
}

function eligibleImage(stream, lib) {
  const { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream } = lib;
  const dictionary = stream.dict;
  const name = key => PDFName.of(key);
  const number = (dict, key, fallback) => dict?.lookupMaybe(name(key), PDFNumber)?.asNumber() ?? fallback;
  const width = number(dictionary, 'Width', 0);
  const height = number(dictionary, 'Height', 0);
  const bits = number(dictionary, 'BitsPerComponent', 0);
  const special = ['Mask', 'SMask', 'ImageMask', 'Decode', 'Alternates', 'Matte', 'SMaskInData'];
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      Math.max(width, height) <= MAX_EDGE || width * height > MAX_RASTER_PIXELS ||
      bits !== 8 || special.some(key => dictionary.has(name(key)))) return null;

  const colorSpace = dictionary.lookupMaybe(name('ColorSpace'), PDFName, PDFArray);
  const color = colorSpace instanceof PDFName ? colorSpace.decodeText() : '';
  const profile = colorSpace instanceof PDFArray && colorSpace.size() === 2 &&
    colorSpace.get(0) === name('ICCBased') ? colorSpace.lookupMaybe(1, PDFRawStream) : null;
  const channels = color === 'DeviceRGB' ? 3 : color === 'DeviceGray' ? 1 : number(profile?.dict, 'N', 0);
  if (channels !== 1 && channels !== 3) return null;

  const filters = dictionary.lookupMaybe(name('Filter'), PDFName, PDFArray);
  const filterName = filters instanceof PDFArray && filters.size() === 1
    ? filters.lookupMaybe(0, PDFName) : filters;
  const filter = filterName instanceof PDFName ? filterName.decodeText() : '';
  if (filter !== 'FlateDecode' && filter !== 'DCTDecode') return null;
  const encodedParms = dictionary.lookupMaybe(name('DecodeParms'), PDFDict, PDFArray);
  const parms = encodedParms instanceof PDFArray && encodedParms.size() === 1
    ? encodedParms.lookupMaybe(0, PDFDict) : encodedParms;
  if (parms instanceof PDFArray || (filter === 'DCTDecode' && parms?.keys().length)) return null;
  const predictor = number(parms, 'Predictor', 1);
  if (![1, 2, 10, 11, 12, 13, 14, 15].includes(predictor) ||
      (predictor !== 1 && (number(parms, 'Colors', 1) !== channels ||
      number(parms, 'Columns', 1) !== width || number(parms, 'BitsPerComponent', 8) !== 8))) return null;
  return { filter, width, height, channels, predictor };
}

async function compressImage(stream, image, lib) {
  const bytes = stream.getContents();
  const source = await imageSource(image, bytes);
  const canvas = document.createElement('canvas');
  try {
    const scale = MAX_EDGE / Math.max(image.width, image.height);
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const compressed = await canvasBlob(canvas, 'image/jpeg', 0.82);
    if (compressed.size >= bytes.length) return null;
    const name = lib.PDFName.of;
    const dictionary = stream.dict.clone();
    dictionary.set(name('Width'), lib.PDFNumber.of(canvas.width));
    dictionary.set(name('Height'), lib.PDFNumber.of(canvas.height));
    if (image.channels === 1) dictionary.set(name('ColorSpace'), name('DeviceRGB'));
    dictionary.set(name('Filter'), name('DCTDecode'));
    dictionary.delete(name('DecodeParms'));
    return lib.PDFRawStream.of(dictionary, new Uint8Array(await compressed.arrayBuffer()));
  } finally {
    source.close();
    canvas.width = 0;
  }
}

export async function compressPdf(bytes) {
  const lib = await getPdfWriter();
  const { PDFDocument, PDFName, PDFRawStream, PDFDict, PDFRef } = lib;
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const objects = pdf.context.enumerateIndirectObjects();
  const name = PDFName.of;
  if (objects.some(([, object]) => object instanceof PDFDict && object.has(name('ByteRange')))) {
    return { bytes, images: 0 };
  }
  const masks = new Set();
  const images = objects.filter(([, object]) => object instanceof PDFRawStream &&
    object.dict.get(name('Subtype')) === name('Image'));
  for (const [, { dict }] of images) {
    for (const key of ['Mask', 'SMask']) {
      const mask = dict.get(name(key));
      if (mask instanceof PDFRef) masks.add(mask.tag);
    }
  }

  let count = 0;
  for (const [ref, stream] of images) {
    if (masks.has(ref.tag)) continue;
    try {
      const image = eligibleImage(stream, lib);
      if (!image) continue;
      const replacement = await compressImage(stream, image, lib);
      if (!replacement) continue;
      pdf.context.assign(ref, replacement);
      count++;
    } catch {
      // Leave image encodings that cannot be safely decoded in place.
    }
  }
  if (!count) return { bytes, images: 0 };
  const result = await pdf.save({ useObjectStreams: true, updateFieldAppearances: false, addDefaultPage: false });
  return result.length < bytes.length ? { bytes: result, images: count } : { bytes, images: 0 };
}
