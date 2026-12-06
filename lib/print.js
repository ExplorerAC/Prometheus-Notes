
import { applyInkSaving } from './ink.js';
import { canvasBlob, getPdfWriter, pageCanvas } from './pdf.js';

export const A4_WIDTH = 210 * 72 / 25.4;
export const A4_HEIGHT = 297 * 72 / 25.4;
const MARGIN = 18;
const GAP = 11;
const SHEET_PIXELS = 1664;

export function parsePageRange(value, total) {
  const text = value.trim();
  if (!text) return Array.from({ length: total }, (_, index) => index + 1);
  const selected = new Set();
  for (const segment of text.split(',')) {
    const match = segment.trim().match(/^(\d+)(?:\s*[-\u2013\u2014]\s*(\d+))?$/);
    if (!match) throw new Error('Enter a page range like 1–3, 5.');
    const first = Number(match[1]);
    const last = Number(match[2] || match[1]);
    if (first < 1 || last < first || last > total) throw new Error('Page ranges must be between 1 and ' + total + '.');
    for (let page = first; page <= last; page++) selected.add(page);
  }
  return [...selected].sort((a, b) => a - b);
}

export async function renderSheets(pdf, pages, perSheet, inverted, signal, onSheet) {
  const maxWidth = A4_WIDTH - MARGIN * 2;
  const maxHeight = (A4_HEIGHT - MARGIN * 2 - GAP * (perSheet - 1)) / perSheet;
  const output = [];
  const ratio = SHEET_PIXELS / A4_WIDTH;
  const sheet = document.createElement('canvas');
  sheet.width = SHEET_PIXELS;
  sheet.height = Math.round(A4_HEIGHT * ratio);
  const context = sheet.getContext('2d', { alpha: false });

  try {
    for (let offset = 0; offset < pages.length; offset += perSheet) {
      signal.throwIfAborted();
      const group = pages.slice(offset, offset + perSheet);
      context.fillStyle = '#fff';
      context.fillRect(0, 0, sheet.width, sheet.height);
      let top = MARGIN;
      for (const number of group) {
        signal.throwIfAborted();
        const page = await pdf.getPage(number);
        const { canvas } = await pageCanvas(page, 1770, inverted, 'print');
        try {
          signal.throwIfAborted();
          if (inverted) applyInkSaving(canvas);
          const scale = Math.min(maxWidth / canvas.width, maxHeight / canvas.height);
          const width = canvas.width * scale;
          const height = canvas.height * scale;
          context.drawImage(canvas, (A4_WIDTH - width) * ratio / 2, top * ratio, width * ratio, height * ratio);
          top += height + GAP;
        } finally {
          canvas.width = 0;
          page.cleanup();
        }
      }
      const blob = await canvasBlob(sheet);
      signal.throwIfAborted();
      output.push(blob);
      onSheet(blob, group);
    }
    return output;
  } finally {
    sheet.width = 0;
  }
}

export async function sheetsToPdf(sheets, title) {
  const { PDFDocument } = await getPdfWriter();
  const output = await PDFDocument.create();
  output.setTitle(title);
  for (const sheet of sheets) {
    const image = await output.embedPng(await sheet.arrayBuffer());
    const page = output.addPage([A4_WIDTH, A4_HEIGHT]);
    page.drawImage(image, { x: 0, y: 0, width: A4_WIDTH, height: A4_HEIGHT });
  }
  return output.save();
}
