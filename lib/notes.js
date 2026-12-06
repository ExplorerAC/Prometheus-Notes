
export const APP_NAME = 'Prometheus Notes';
export const SETTINGS_KEY = 'prometheusSettings';
export const DEFAULT_SETTINGS = Object.freeze({
  theme: 'system',
  showAll: false,
  originalNames: false,
  namingStyle: 'Lecture',
  slidesPerSheet: 2
});

export const TAB_PREFIX = 'prometheus_tab_';
export const JOB_PREFIX = 'prometheus_job_';

const MIME_EXTENSIONS = {
  'application/pdf': '.pdf',
  'application/x-pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'image/avif': '.avif',
  'image/tiff': '.tiff'
};

export const IMAGE_SUFFIX = /\.(?:avif|gif|jpe?g|jfif|png|webp|bmp|tiff?)$/i;
export const PDF_SUFFIX = /\.pdf$/i;

export function isSourceTab(url) {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && /(?:^|\.)app\.sciastra\.com$/i.test(parsed.hostname);
  } catch {
    return false;
  }
}

export function resourceUrl(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

export function resourceKey(url) {
  const key = new URL(url);
  const names = [...key.searchParams.keys()];
  const cloudFront = names.some(name => /^key-pair-id$/i.test(name)) &&
    names.some(name => /^signature$/i.test(name));
  for (const name of names) {
    if (/^x-(?:amz|goog)-/i.test(name) ||
        (cloudFront && /^(?:key-pair-id|signature|expires|policy)$/i.test(name))) {
      key.searchParams.delete(name);
    }
  }
  key.searchParams.sort();
  return key.href;
}

export function hasLectureNumber(value) {
  const text = String(value || '').replace(/[_\u2010-\u2015]/g, ' ');
  const match = text.match(/\b(?:lec(?:ture)?|notes)\.?\s*(?:(?:no|number)\.?\s*)?[:#.\s-]*0*(\d{1,4}|[Il])(?=\b|$)/i);
  if (!match) return null;
  const number = /^[Il]$/i.test(match[1]) ? 1 : Number(match[1]);
  return number > 0 ? number : null;
}

export function filenameFromUrl(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
  } catch {
    return '';
  }
}

export function filenameFromDisposition(header = '') {
  const extended = header.match(/filename\*\s*=\s*(?:UTF-8|ISO-8859-1)'[^']*'([^;]+)/i)?.[1];
  if (extended) {
    try { return decodeURIComponent(extended.trim().replace(/^"|"$/g, '')); } catch {}
  }
  return (header.match(/filename\s*=\s*(?:"((?:\\.|[^"])*)"|([^;]+))/i)?.slice(1)
    .find(Boolean) || '').trim();
}

export function extensionFor(item) {
  if (item.kind === 'pdf') return '.pdf';
  const knownExt = MIME_EXTENSIONS[item.contentType];
  if (knownExt) return knownExt;
  return String(item.originalName || filenameFromUrl(item.url)).match(IMAGE_SUFFIX)?.[0].toLowerCase() || '';
}

export function displayName(item, settings) {
  return item.kind === 'pdf'
    ? settings.namingStyle + ' ' + (item.lectureNumber || item.number || 1) + '.pdf'
    : 'Page ' + (item.number || 1) + extensionFor(item);
}

export function safeFilename(value) {
  const clean = String(value || '').replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const reserved = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?=\.|$)/i.test(clean);
  const name = (reserved ? '_' : '') + (clean || 'Document');
  if (name.length <= 160) return name;
  const extension = name.match(/\.[a-z0-9]{1,6}$/i)?.[0] || '';
  return name.slice(0, 160 - extension.length) + extension;
}

export function originalDownloadName(item, settings) {
  if (!settings.originalNames || !item.originalName) return displayName(item, settings);
  const original = safeFilename(item.originalName);
  const ext = extensionFor(item);
  return ext && !original.toLowerCase().endsWith(ext) &&
    !(item.kind === 'image' && IMAGE_SUFFIX.test(original)) ? original + ext : original;
}

export async function readSettings() {
  const result = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...result[SETTINGS_KEY] };
}

const systemTheme = () => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

export function currentTheme(settings) {
  return settings.theme === 'system' ? systemTheme() : settings.theme;
}

export function applyTheme(settings) {
  document.documentElement.dataset.theme = currentTheme(settings);
}

export function printUnavailable(item) {
  if (item.paper === 'checking') return 'Checking PDF paper size';
  if (item.paper === 'standard') return 'Print Ready is unavailable for A4 or Legal PDFs';
  return '';
}

export function sheetCountLabel(count) {
  return count + (count === 1 ? ' sheet' : ' sheets');
}

export async function downloadURL(url, name) {
  return chrome.downloads.download({
    url,
    filename: APP_NAME + '/' + safeFilename(name),
    saveAs: false,
    conflictAction: 'uniquify'
  });
}

export async function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  try {
    const id = await downloadURL(url, name);
    const release = delta => {
      if (delta.id !== id || !['complete', 'interrupted'].includes(delta.state?.current)) return;
      chrome.downloads.onChanged.removeListener(release);
      URL.revokeObjectURL(url);
    };
    chrome.downloads.onChanged.addListener(release);
    const [download] = await chrome.downloads.search({ id });
    if (download) release({ id, state: { current: download.state } });
    return id;
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}
