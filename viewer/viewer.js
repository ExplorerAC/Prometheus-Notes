
import {
  APP_NAME, JOB_PREFIX, SETTINGS_KEY, TAB_PREFIX, DEFAULT_SETTINGS, applyTheme, displayName, downloadBlob,
  downloadURL, hasLectureNumber, originalDownloadName, printUnavailable, readSettings, sheetCountLabel
} from '../lib/notes.js';
import { icon } from '../lib/icons.js';
import { applyInkSaving } from '../lib/ink.js';
import { coverNumber, fetchResource, getPdfjs, imagesToPdf, openPdf, pageCanvas, paperFormat } from '../lib/pdf.js';
import { parsePageRange, renderSheets, sheetsToPdf } from '../lib/print.js';
import { compressPdf } from '../lib/compress.js';
import { initGallery } from './gallery.js';

const el = id => document.getElementById(id);
const stage = el('page-stage');
const workspace = el('workspace');
const preview = el('print-view');
const range = el('range');
const layout = el('layout');
const menu = el('download-menu');
const compression = el('compression');

let settings = { ...DEFAULT_SETTINGS };
let source;
let sourceTabId;
let mode = 'empty';
let pageNumber = 1;
let pageRender = 0;
let loadVersion = 0;
let currentTextLayer;
let viewerInk = false;
let printInk = true;
let printJob;
let printTimer;
let printSaving = false;
let compressionResult;
let compressionVersion = 0;
let gallery;
let noticeTimer;

for (const [id, shape] of Object.entries({
  prev: 'left', next: 'right', 'ink-toggle': 'invert', 'print-ready': 'print',
  download: 'download', print: 'print', 'save-print': 'download', back: 'left',
  combine: 'layers', 'close-compression': 'close', 'empty-icon': 'paper'
})) {
  el(id).insertAdjacentHTML('afterbegin', icon(shape));
}

function flash(message, error = false, persist = false) {
  clearTimeout(noticeTimer);
  const notice = el('notice');
  notice.textContent = message || '';
  notice.dataset.error = String(error);
  notice.hidden = !message;
  if (message && !persist) noticeTimer = setTimeout(() => { notice.hidden = true; }, 4200);
}

function showError(error) {
  if (error?.name !== 'AbortError') flash(error.message || String(error), true, true);
}

function label() {
  return source?.item ? displayName(source.item, settings) : 'Open a PDF';
}

function canPrint() {
  return Boolean(source?.pdf && source.paper === 'slides' && !source.originalImage);
}

function setMode(next) {
  mode = next;
  el('empty').hidden = next !== 'empty';
  el('document-view').hidden = next !== 'document';
  preview.hidden = next !== 'print';
  el('gallery').hidden = next !== 'images';
  el('toolbar').hidden = !['document', 'print'].includes(next);
  el('print-controls').hidden = next !== 'print';
  el('print-actions').hidden = next !== 'print';
  el('pager').hidden = next !== 'document';
  el('file-actions').hidden = !source?.pdf || next === 'images';
  el('show-images').hidden = !gallery;
  if (next !== 'print') el('range-error').hidden = true;
  refreshChrome();
  workspace.scrollTop = 0;
}

function refreshChrome() {
  const documentName = mode === 'images' ? 'Page images' : source?.naming ? 'Reading cover…' : label();
  el('document-name').textContent = documentName;
  document.title = documentName + ' – ' + APP_NAME;
  el('paper-hint').hidden = source?.paper !== 'standard' || mode === 'images';
  const reason = source?.originalImage ? 'Combine page images into a PDF to use Print Ready' :
    printUnavailable({ paper: source?.paper });
  el('print-ready').disabled = !canPrint();
  el('print-ready').title = reason || 'Open Print Ready with ink saving on';
  const printOption = menu.querySelector('[data-download="print"]');
  printOption.disabled = !canPrint();
  printOption.title = reason || 'Print-ready A4';
  menu.querySelector('[data-download="compress"]').disabled = Boolean(source?.originalImage);
  const ink = mode === 'print' ? printInk : viewerInk;
  el('ink-toggle').setAttribute('aria-pressed', String(ink));
  el('ink-state').textContent = ink ? 'On' : 'Off';
  el('page').value = pageNumber;
  el('page-total').textContent = source?.pdf ? 'of ' + source.pdf.numPages : '';
  el('page').max = source?.pdf?.numPages || 1;
  el('prev').disabled = !source?.pdf || pageNumber <= 1;
  el('next').disabled = !source?.pdf || pageNumber >= source.pdf.numPages;
}

function clearPrintJob() {
  clearTimeout(printTimer);
  printJob?.controller.abort();
  for (const url of printJob?.urls || []) URL.revokeObjectURL(url);
  printJob = null;
  preview.replaceChildren();
  el('save-print').disabled = true;
  el('print').disabled = true;
}

async function renderPage(number = pageNumber) {
  if (!source?.pdf || mode !== 'document') return;
  const current = source;
  const token = ++pageRender;
  const turnedOn = viewerInk;
  pageNumber = Math.max(1, Math.min(current.pdf.numPages, Math.trunc(number) || 1));
  refreshChrome();
  try {
    const page = await current.pdf.getPage(pageNumber);
    const { canvas, viewport } = await pageCanvas(page, 1600, turnedOn);
    if (token !== pageRender || mode !== 'document' || current !== source) {
      canvas.width = 0;
      return;
    }
    if (turnedOn) applyInkSaving(canvas);
    const cssWidth = Math.min(1140, (innerHeight - 140) * viewport.width / viewport.height);
    stage.style.setProperty('--page-width', Math.max(390, cssWidth) + 'px');
    currentTextLayer?.cancel();
    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    canvas.setAttribute('aria-label', 'Page ' + pageNumber);
    stage.replaceChildren(canvas, textLayer);
    stage.dataset.pdfWidth = viewport.width / viewport.scale;
    stage.style.setProperty('--total-scale-factor', stage.clientWidth / Number(stage.dataset.pdfWidth));
    const { TextLayer } = await getPdfjs();
    if (token !== pageRender || mode !== 'document') return;
    currentTextLayer = new TextLayer({ container: textLayer, textContentSource: page.streamTextContent(), viewport });
    await currentTextLayer.render().catch(() => {});
  } catch (error) {
    if (token === pageRender && mode === 'document') showError(error);
  }
}

new ResizeObserver(() => {
  if (stage.clientWidth && stage.dataset.pdfWidth) {
    stage.style.setProperty('--total-scale-factor', stage.clientWidth / Number(stage.dataset.pdfWidth));
  }
}).observe(stage);

async function loadDocument(blob, item, { local = false, originalImage = null, start = 'document' } = {}) {
  const token = ++loadVersion;
  ++pageRender;
  clearPrintJob();
  currentTextLayer?.cancel();
  stage.replaceChildren();
  const previous = source?.pdf;
  source = null;
  if (previous) void previous.destroy().catch(() => {});
  flash('Opening PDF…', false, true);
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const pdf = await openPdf(bytes);
    if (token !== loadVersion) {
      await pdf.destroy();
      return;
    }
    const readingCover = local && !item.lectureNumber;
    source = { item, bytes, pdf, paper: item.paper || 'checking', originalImage, naming: readingCover };
    const current = source;
    pageNumber = 1;
    range.value = '';
    layout.value = String(settings.slidesPerSheet);
    viewerInk = false;
    flash('');
    setMode('document');
    const drawing = renderPage();
    if (current.paper !== 'standard' && current.paper !== 'slides') current.paper = await paperFormat(bytes, pdf);
    if (token !== loadVersion) return;
    refreshChrome();
    if (start === 'print') openPrint();
    if (start === 'compress') void openCompression();
    await drawing;
    if (readingCover && token === loadVersion) {
      const detected = await coverNumber(pdf).catch(error => {
        console.warn('Cover OCR:', error);
        return null;
      });
      if (token !== loadVersion) return;
      current.item.lectureNumber = detected;
      current.naming = false;
      refreshChrome();
    }
  } catch (error) {
    if (token !== loadVersion) return;
    if (!source) setMode(gallery ? 'images' : 'empty');
    showError(error);
  }
}

function addSheet(blob, group, job) {
  if (job !== printJob) return;
  const url = URL.createObjectURL(blob);
  job.urls.push(url);
  const figure = document.createElement('figure');
  figure.className = 'sheet';
  const caption = document.createElement('figcaption');
  caption.textContent = 'Sheet ' + job.urls.length + ' · ' + (group.length === 1 ? 'Page ' : 'Pages ') + group.join(', ');
  const image = document.createElement('img');
  image.src = url;
  image.alt = caption.textContent;
  figure.append(caption, image);
  preview.append(figure);
}

async function rebuildPrint() {
  clearPrintJob();
  if (!canPrint() || mode !== 'print') return;
  const current = source;
  let pages;
  try {
    pages = parsePageRange(range.value, current.pdf.numPages);
    el('range-error').hidden = true;
    range.removeAttribute('aria-invalid');
  } catch (error) {
    range.setAttribute('aria-invalid', 'true');
    el('range-error').textContent = error.message;
    el('range-error').hidden = false;
    el('sheet-count').textContent = '';
    return;
  }
  const perSheet = Number(layout.value);
  const count = Math.ceil(pages.length / perSheet);
  const labelText = sheetCountLabel(count);
  el('sheet-count').textContent = labelText + ' · rendering';
  const job = { controller: new AbortController(), urls: [], ready: false, perSheet };
  printJob = job;
  try {
    job.sheets = await renderSheets(current.pdf, pages, perSheet, printInk, job.controller.signal,
      (blob, group) => addSheet(blob, group, job));
    if (job !== printJob) return;
    await Promise.all([...preview.querySelectorAll('img')].map(image => image.decode()));
    if (job !== printJob) return;
    job.ready = true;
    el('sheet-count').textContent = labelText;
    el('save-print').disabled = printSaving;
    el('print').disabled = false;
  } catch (error) {
    if (job !== printJob) return;
    clearPrintJob();
    el('sheet-count').textContent = '';
    showError(error);
  }
}

function openPrint() {
  closeMenu();
  if (!canPrint()) {
    if (source?.paper === 'standard') flash('This PDF already uses A4 or Legal paper. Open its original file to print it.');
    return;
  }
  printInk = true;
  ++pageRender;
  currentTextLayer?.cancel();
  setMode('print');
  void rebuildPrint();
}

async function savePrint() {
  const job = printJob;
  if (!job?.ready || printSaving) return;
  printSaving = true;
  el('save-print').disabled = true;
  const stem = originalDownloadName(source.item, settings).replace(/\.pdf$/i, '');
  try {
    const bytes = await sheetsToPdf(job.sheets, stem + ' – A4');
    await downloadBlob(new Blob([bytes], { type: 'application/pdf' }), stem + ' - A4 ' + job.perSheet + '-up.pdf');
    flash('A4 PDF download started.');
  } catch (error) {
    showError(error);
  } finally {
    printSaving = false;
    el('save-print').disabled = !printJob?.ready;
  }
}

function closeMenu(restoreFocus = false) {
  menu.hidden = true;
  el('download').setAttribute('aria-expanded', 'false');
  if (restoreFocus) el('download').focus();
}

async function saveOriginal() {
  if (!source) return;
  const { item, bytes, originalImage } = source;
  const name = originalDownloadName(originalImage || item, settings);
  if (item.url || originalImage?.url) {
    await downloadURL(originalImage?.url || item.url, name);
  } else {
    await downloadBlob(new Blob([bytes], { type: 'application/pdf' }), name);
  }
  flash('Download started.');
}

function bytesLabel(value) {
  return value.toLocaleString() + ' bytes';
}

async function openCompression() {
  if (!source?.bytes || source.originalImage) return;
  closeMenu();
  const token = ++compressionVersion;
  const current = source;
  compressionResult = null;
  el('sizes').hidden = true;
  el('compression-status').textContent = 'Checking images for compression…';
  el('save-compression').disabled = true;
  if (!compression.open) compression.showModal();

  try {
    const result = await compressPdf(current.bytes);
    if (token !== compressionVersion || !compression.open || current !== source) return;
    compressionResult = result;
    el('before').textContent = bytesLabel(current.bytes.length);
    el('after').textContent = bytesLabel(result.bytes.length);
    el('sizes').hidden = false;
    const reduction = ((1 - result.bytes.length / current.bytes.length) * 100).toFixed(1);
    el('compression-status').textContent = result.images
      ? reduction + '% smaller · ' + result.images + (result.images === 1 ? ' image reduced' : ' images reduced')
      : 'No size reduction was available.';
    el('save-compression').disabled = false;
  } catch (error) {
    if (token === compressionVersion) el('compression-status').textContent = 'Compression was unavailable for this PDF.';
    console.warn(error);
  }
}

async function saveCompressed() {
  if (!compressionResult) return;
  el('save-compression').disabled = true;
  const filename = originalDownloadName(source.item, settings).replace(/\.pdf$/i, '') + ' - compressed.pdf';
  try {
    await downloadBlob(new Blob([compressionResult.bytes], { type: 'application/pdf' }), filename);
    compression.close();
    flash('Compressed PDF download started.');
  } catch (error) {
    el('save-compression').disabled = false;
    showError(error);
  }
}

function openGallery() {
  clearPrintJob();
  currentTextLayer?.cancel();
  setMode('images');
  gallery.render();
}

el('prev').addEventListener('click', () => { void renderPage(pageNumber - 1); });
el('next').addEventListener('click', () => { void renderPage(pageNumber + 1); });
el('page').addEventListener('change', event => { void renderPage(Number(event.target.value)); });
el('print-ready').addEventListener('click', openPrint);
el('show-images').addEventListener('click', openGallery);
el('ink-toggle').addEventListener('click', () => {
  if (mode === 'print') {
    printInk = !printInk;
    void rebuildPrint();
  } else {
    viewerInk = !viewerInk;
    void renderPage();
  }
  refreshChrome();
});
el('back').addEventListener('click', () => {
  clearPrintJob();
  setMode('document');
  void renderPage();
});
layout.addEventListener('change', () => { void rebuildPrint(); });
range.addEventListener('input', () => {
  clearPrintJob();
  el('sheet-count').textContent = '';
  printTimer = setTimeout(() => { void rebuildPrint(); }, 235);
});
el('save-print').addEventListener('click', () => { void savePrint(); });
el('print').addEventListener('click', () => { if (printJob?.ready) window.print(); });
el('open-file').addEventListener('click', () => el('file-picker').click());
el('file-picker').addEventListener('change', event => {
  const file = event.target.files[0];
  if (!file) return;
  const item = { kind: 'pdf', originalName: file.name, lectureNumber: hasLectureNumber(file.name), number: 1 };
  void loadDocument(file, item, { local: true });
});
el('download').addEventListener('click', () => {
  if (!menu.hidden) {
    closeMenu();
    return;
  }
  menu.hidden = false;
  el('download').setAttribute('aria-expanded', 'true');
  menu.querySelector('button').focus();
});
menu.addEventListener('click', event => {
  const action = event.target.closest('button')?.dataset.download;
  if (!action) return;
  closeMenu(true);
  if (action === 'original') void saveOriginal().catch(showError);
  if (action === 'compress') void openCompression();
  if (action === 'print') openPrint();
});
menu.addEventListener('keydown', event => {
  const options = [...menu.querySelectorAll('button:not(:disabled)')];
  const at = options.indexOf(document.activeElement);
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    options[(at + options.length + (event.key === 'ArrowDown' ? 1 : -1)) % options.length]?.focus();
  }
});
document.addEventListener('pointerdown', event => {
  if (!menu.hidden && !menu.contains(event.target) && !el('download').contains(event.target)) closeMenu();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !menu.hidden) closeMenu(true);
  if (mode !== 'document' || compression.open || !menu.hidden || /INPUT|SELECT|TEXTAREA/.test(event.target.tagName)) return;
  if (event.key === 'ArrowLeft') void renderPage(pageNumber - 1);
  if (event.key === 'ArrowRight') void renderPage(pageNumber + 1);
});
el('close-compression').addEventListener('click', () => compression.close());
el('cancel-compression').addEventListener('click', () => compression.close());
el('save-compression').addEventListener('click', () => { void saveCompressed(); });
compression.addEventListener('close', () => { compressionVersion++; compressionResult = null; });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(settings));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[SETTINGS_KEY]) {
    settings = { ...DEFAULT_SETTINGS, ...changes[SETTINGS_KEY].newValue };
    applyTheme(settings);
    refreshChrome();
  }
  const entries = changes[TAB_PREFIX + sourceTabId]?.newValue?.items;
  if (entries && source?.item.id) {
    const entry = entries.find(item => item.id === source.item.id);
    if (entry) {
      source.item = entry;
      refreshChrome();
    }
  }
});

try {
  settings = await readSettings();
  applyTheme(settings);
  setMode('empty');
  const token = new URLSearchParams(location.search).get('job');
  if (token) {
    const key = JOB_PREFIX + token;
    const job = (await chrome.storage.session.get(key))[key];
    if (!job?.items?.length) throw new Error('This scan is no longer available. Open the SciAstra notes and try again.');
    sourceTabId = job.tabId;
    if (job.mode === 'images') {
      gallery = initGallery(job.items, async bytes => {
        const item = { kind: 'pdf', originalName: 'Page images.pdf', number: 1 };
        await loadDocument(new Blob([bytes], { type: 'application/pdf' }), item);
      }, flash, showError);
      openGallery();
    } else {
      flash('Opening notes…', false, true);
      const item = job.items[0];
      const blob = await fetchResource(item.url);
      if (item.kind === 'image') {
        const bytes = await imagesToPdf([blob]);
        await loadDocument(new Blob([bytes]), { ...item, paper: 'slides' }, { originalImage: item });
      } else {
        await loadDocument(blob, item, { start: job.mode });
      }
    }
  }
} catch (error) {
  showError(error);
}
