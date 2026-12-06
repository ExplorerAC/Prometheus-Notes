
import { hasLectureNumber } from './notes.js';
import { applyInkSaving } from './ink.js';

const vendor = new URL('../vendor/', import.meta.url);
const asset = path => new URL(path, vendor).href;
const A4 = [210 * 72 / 25.4, 297 * 72 / 25.4];
const LEGAL = [612, 1008];
let pdfjsModule;
let writerModule;
let ocrWorker;

export async function getPdfjs() {
  if (!pdfjsModule) {
    pdfjsModule = import(asset('pdfjs/pdf.mjs')).then(pdfjs => {
      pdfjs.GlobalWorkerOptions.workerSrc = asset('pdfjs/pdf.worker.mjs');
      return pdfjs;
    });
  }
  return pdfjsModule;
}

export function getPdfWriter() {
  return writerModule ||= import(asset('pdf-lib/pdf-lib.mjs'));
}

export async function fetchResource(url, signal = AbortSignal.timeout(65000)) {
  const response = await fetch(url, { credentials: 'include', signal });
  if (!response.ok) throw new Error('The source returned HTTP ' + response.status + '. Open the notes and scan again.');
  return response.blob();
}

export async function openPdf(bytes) {
  const pdfjs = await getPdfjs();
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    standardFontDataUrl: asset('pdfjs/standard_fonts/'),
    cMapUrl: asset('pdfjs/cmaps/'),
    cMapPacked: true,
    wasmUrl: asset('pdfjs/wasm/'),
    iccUrl: asset('pdfjs/iccs/'),
    isEvalSupported: false
  });
  task.onPassword = () => { void task.destroy(); };
  try {
    return await task.promise;
  } catch (error) {
    await task.destroy().catch(() => {});
    throw error;
  }
}

export function isPaperSize(width, height) {
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  return [A4, LEGAL].some(([w, h]) => Math.abs(w - short) <= 2.25 && Math.abs(h - long) <= 2.25);
}

export async function paperFormat(bytes, pdf) {
  try {
    const { PDFDocument, PDFName, PDFNumber } = await getPdfWriter();
    const document = await PDFDocument.load(bytes, { updateMetadata: false });
    return document.getPages().every(page => {
      const { width, height } = page.getMediaBox();
      const unit = page.node.lookupMaybe(PDFName.of('UserUnit'), PDFNumber)?.asNumber() || 1;
      return isPaperSize(width * unit, height * unit);
    }) ? 'standard' : 'slides';
  } catch {
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      if (!isPaperSize(viewport.width, viewport.height)) return 'slides';
    }
    return 'standard';
  }
}

export async function pageCanvas(page, maxSide, readPixels = false, intent = 'display') {
  const natural = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: maxSide / Math.max(natural.width, natural.height) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const canvasContext = canvas.getContext('2d', { alpha: false, willReadFrequently: readPixels });
  await page.render({ canvas, canvasContext, viewport, intent, background: '#ffffff' }).promise;
  return { canvas, viewport };
}

export function canvasBlob(canvas, type = 'image/png', quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('The image could not be encoded.')), type, quality);
  });
}

async function getOcrWorker() {
  if (!ocrWorker) {
    const tess = globalThis.Tesseract;
    if (!tess) throw new Error('The local OCR engine could not be loaded.');
    ocrWorker = new Promise((resolve, reject) => {
      tess.createWorker('eng', 1, {
        workerPath: asset('tesseract/worker.min.js'),
        corePath: asset('tesseract/tesseract-core-lstm.wasm.js'),
        langPath: asset('tesseract/lang'),
        workerBlobURL: false,
        cacheMethod: 'none',
        errorHandler: error => reject(new Error(String(error)))
      }).then(resolve, reject);
    }).catch(error => {
      ocrWorker = null;
      throw error;
    });
  }
  return ocrWorker;
}

async function scanCover(page) {
  const worker = await getOcrWorker();
  // PDF.js display rendering waits for animation frames, which offscreen documents do not receive.
  const { canvas } = await pageCanvas(page, 2300, true, 'print');
  try {
    applyInkSaving(canvas);
    await worker.setParameters({
      tessedit_pageseg_mode: '11',
      preserve_interword_spaces: '1'
    });
    const full = await worker.recognize(canvas);
    const fullMatch = hasLectureNumber(full.data.text);
    if (fullMatch) return fullMatch;

    // Small lecture labels are often between the middle and lower third of a cover.
    const crop = document.createElement('canvas');
    const left = Math.floor(canvas.width * 0.08);
    const top = Math.floor(canvas.height * 0.43);
    const width = Math.floor(canvas.width * 0.69);
    const height = Math.floor(canvas.height * 0.40);
    crop.width = Math.floor(width * 1.4);
    crop.height = Math.floor(height * 1.4);
    crop.getContext('2d').drawImage(canvas, left, top, width, height, 0, 0, crop.width, crop.height);
    const section = await worker.recognize(crop);
    return hasLectureNumber(section.data.text);
  } finally {
    canvas.width = 0;
  }
}

export async function coverNumber(pdf, useOcr = true) {
  const cover = await pdf.getPage(1);
  const content = await cover.getTextContent();
  const coverText = content.items.map(item => item.str || '').join(' ');
  const metadata = await pdf.getMetadata().catch(() => null);
  const textNumber = hasLectureNumber(coverText) || hasLectureNumber(metadata?.info?.Title);
  if (textNumber || !useOcr) return textNumber;
  return scanCover(cover);
}

export async function imagesToPdf(blobs) {
  const { PDFDocument } = await getPdfWriter();
  const document = await PDFDocument.create();
  for await (const blob of blobs) {
    const bitmap = await createImageBitmap(blob);
    const canvas = globalThis.document.createElement('canvas');
    try {
      const scale = Math.min(1, 3400 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d', { alpha: false });
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const useJpeg = blob.type === 'image/jpeg';
      const image = new Uint8Array(await (await canvasBlob(canvas, useJpeg ? 'image/jpeg' : 'image/png', 0.94)).arrayBuffer());
      const embedded = useJpeg ? await document.embedJpg(image) : await document.embedPng(image);
      const width = bitmap.width * 0.75, height = bitmap.height * 0.75;
      const page = document.addPage([width, height]);
      page.drawImage(embedded, { x: 0, y: 0, width, height });
    } finally {
      bitmap.close();
      canvas.width = 0;
    }
  }
  return document.save();
}
