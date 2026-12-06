
import {
  TAB_PREFIX, JOB_PREFIX, IMAGE_SUFFIX, PDF_SUFFIX, filenameFromDisposition, filenameFromUrl,
  hasLectureNumber, resourceUrl, resourceKey, originalDownloadName, downloadURL, isSourceTab,
  readSettings
} from './lib/notes.js';

const MAX_ITEMS = 1800;
const updates = new Map();
let creatingInspector;

function isPageImage(filename) {
  return !/(?:^|[\s/_.-])(?:logo|avatar|favicon|sprite|icon|badge|profile|placeholder)(?=[\s/_.-]|$)/i.test(filename);
}

function captureInfo(candidate, title = '') {
  const url = resourceUrl(candidate.url);
  if (!url) return null;
  const pathname = filenameFromUrl(url);
  const mime = candidate.contentType?.split(';')[0].trim().toLowerCase() || '';
  const originalName = candidate.filename ||
    (PDF_SUFFIX.test(pathname) || IMAGE_SUFFIX.test(pathname) ? pathname : '');
  const isPdf = /^application\/(?:x-)?pdf$/.test(mime) || PDF_SUFFIX.test(originalName);
  const isImage = /^image\/(?:avif|bmp|gif|jpe?g|png|tiff?|webp|x-ms-bmp)$/.test(mime) ||
    IMAGE_SUFFIX.test(originalName) || (!mime && candidate.type === 'image' && !/\.svg$/i.test(pathname));
  const maybePdf = !isImage && (mime === 'application/octet-stream' || candidate.type === 'document') &&
    !/^(?:text\/|application\/(?:json|javascript))/.test(mime) &&
    !/\.(?:js|css|json|html|txt|woff2?|svg)$/i.test(pathname);
  const kind = isPdf ? 'pdf' : isImage && isPageImage(url.pathname) ? 'image' : maybePdf ? 'candidate' : null;
  if (!kind) return null;
  const lecture = !isImage && (
    hasLectureNumber(originalName) || hasLectureNumber(candidate.label) || hasLectureNumber(title)
  );
  return {
    key: resourceKey(url),
    url: url.href,
    kind,
    contentType: mime,
    originalName,
    lectureNumber: lecture || null,
    paper: kind === 'pdf' ? 'checking' : null
  };
}

function serialized(tabId, operation) {
  const next = (updates.get(tabId) || Promise.resolve()).catch(() => {}).then(operation);
  updates.set(tabId, next);
  const clear = () => {
    if (updates.get(tabId) === next) updates.delete(tabId);
  };
  next.then(clear, clear);
  return next;
}

function assignNumbers(items) {
  const used = new Set(items.filter(item => item.kind === 'pdf')
    .flatMap(item => [item.lectureNumber, item.number]).filter(Boolean));
  let nextPdf = 1;
  let nextImage = items.reduce((next, item) => item.kind === 'image' ? Math.max(next, (item.number || 0) + 1) : next, 1);
  for (const item of items) {
    if (item.number) continue;
    if (item.kind === 'pdf') {
      if (item.lectureNumber) {
        item.number = item.lectureNumber;
      } else {
        while (used.has(nextPdf)) nextPdf++;
        item.number = nextPdf;
        used.add(nextPdf);
      }
    }
    if (item.kind === 'image') item.number = nextImage++;
  }
}

async function readTab(tabId) {
  const key = TAB_PREFIX + tabId;
  const legacyKey = 'urls_' + tabId;
  const saved = await chrome.storage.local.get([key, legacyKey]);
  if (saved[key]) return saved[key];
  const items = (Array.isArray(saved[legacyKey]) ? saved[legacyKey] : []).map(raw => {
    const entry = typeof raw === 'string' ? { url: raw } : raw;
    const item = captureInfo(entry || {});
    return item && { ...item, id: crypto.randomUUID() };
  }).filter(Boolean);
  assignNumbers(items);
  return { items, scan: {} };
}

async function updateTab(tabId, change) {
  return serialized(tabId, async () => {
    const state = await readTab(tabId);
    const result = change(state);
    if (result === false) return state;
    await chrome.storage.local.set({ [TAB_PREFIX + tabId]: state });
    return state;
  });
}

async function ensureInspector() {
  if (!creatingInspector) {
    const url = chrome.runtime.getURL('offscreen/inspect.html');
    creatingInspector = (async () => {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [url]
      });
      if (!contexts.length) {
        await chrome.offscreen.createDocument({
          url: 'offscreen/inspect.html',
          reasons: ['WORKERS', 'BLOBS'],
          justification: 'Read lecture numbers and page dimensions locally using PDF and OCR workers.'
        });
      }
    })().finally(() => { creatingInspector = null; });
  }
  await creatingInspector;
}

function queueInspection(tabId, items) {
  const jobs = items.filter(item => (item.kind === 'pdf' || item.kind === 'candidate') &&
    !item.inspected && item.failedUrl !== item.url).map(({ id, url, kind, lectureNumber }) => ({
    id, url, kind, lectureNumber
  }));
  if (!jobs.length) return;
  void ensureInspector()
    .then(() => chrome.runtime.sendMessage({ target: 'inspector', tabId, jobs }))
    .catch(error => console.warn('Could not start document inspection:', error));
}

function addCapture(tabId, candidates) {
  if (tabId < 0 || !candidates.length) return Promise.resolve();
  return serialized(tabId, async () => {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!isSourceTab(tab?.url)) return;
    const state = await readTab(tabId);
    const byKey = new Map(state.items.map(item => [item.key, item]));
    const touched = new Set();
    let changed = false;

    for (const candidate of candidates) {
      const next = captureInfo(candidate, tab.title);
      if (!next) continue;
      const existing = byKey.get(next.key);
      if (!existing) {
        const item = { ...next, id: crypto.randomUUID() };
        byKey.set(item.key, item);
        state.items.push(item);
        touched.add(item);
        changed = true;
        continue;
      }

      const merged = {
        url: next.url,
        kind: existing.kind === 'candidate' ? next.kind : existing.kind,
        contentType: next.contentType || existing.contentType,
        originalName: candidate.filename || existing.originalName || next.originalName,
        lectureNumber: existing.lectureNumber || next.lectureNumber,
        paper: existing.paper || next.paper
      };
      if (existing.url !== next.url && existing.failedUrl) {
        merged.paper = merged.kind === 'pdf' ? 'checking' : null;
      }
      if (Object.entries(merged).some(([key, value]) => existing[key] !== value)) {
        Object.assign(existing, merged);
        changed = true;
      }
      touched.add(existing);
    }

    if (changed) {
      assignNumbers(state.items);
      state.items = state.items.slice(-MAX_ITEMS);
      await chrome.storage.local.set({ [TAB_PREFIX + tabId]: state });
    }
    if (state.scan.running || state.scan.completedAt) queueInspection(tabId, [...touched]);
  });
}

function observeResource(details, withHeaders) {
  if (details.tabId < 0 || details.statusCode >= 400) return;
  const header = key => details.responseHeaders?.find(entry => entry.name.toLowerCase() === key)?.value;
  const candidate = {
    url: details.url,
    contentType: withHeaders ? header('content-type') : '',
    filename: withHeaders ? filenameFromDisposition(header('content-disposition')) : ''
  };
  // Check the resource before reading the originating tab or its capture state.
  if (!captureInfo(candidate)) return;
  void addCapture(details.tabId, [candidate]).catch(console.warn);
}

chrome.webRequest.onHeadersReceived.addListener(details => observeResource(details, true),
  { urls: ['<all_urls>'] }, ['responseHeaders']);
chrome.webRequest.onCompleted.addListener(details => observeResource(details, false),
  { urls: ['<all_urls>'] });

async function startScan(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!isSourceTab(tab.url)) throw new Error('Open a SciAstra notes page to scan.');
  let started = false;
  const state = await updateTab(tabId, current => {
    if (current.scan.running) return false;
    current.scan = { running: true, startedAt: Date.now() };
    started = true;
  });
  if (started) {
    queueInspection(tabId, state.items);
    void chrome.scripting.executeScript({ target: { tabId }, files: ['scripts/content.js'] })
      .catch(error => updateTab(tabId, current => {
        current.scan = { running: false, error: 'Chrome could not start the scan. Reload the notes page and try again.' };
        console.warn(error);
      }).catch(console.warn));
  }
}

async function finishScan(tabId, error) {
  const state = await updateTab(tabId, current => {
    current.scan = { running: false, completedAt: Date.now(), error };
  });
  queueInspection(tabId, state.items);
}

async function applyInspection(message) {
  await updateTab(message.tabId, state => {
    const item = state.items.find(entry => entry.id === message.id && entry.url === message.url);
    if (!item) return false;
    if (message.error) {
      item.failedUrl = message.url;
      if (item.kind === 'pdf') item.paper = 'unknown';
      return;
    }
    if (message.kind) item.kind = message.kind;
    if (message.paper) item.paper = message.paper;
    if (message.lectureNumber) item.lectureNumber = message.lectureNumber;
    if (message.complete) item.inspected = true;
    assignNumbers(state.items);
  });
}

async function openViewer(tabId, ids, mode) {
  const token = crypto.randomUUID();
  const key = JOB_PREFIX + token;
  const state = await readTab(tabId);
  const items = ids.map(id => state.items.find(item => item.id === id)).filter(Boolean);
  if (!items.length) throw new Error('These files are no longer in the scan.');
  if (mode === 'print' && items[0].paper === 'standard') throw new Error('This PDF already uses A4 or Legal paper.');
  await chrome.storage.session.set({ [key]: { items, mode, tabId } });
  try {
    const viewer = await chrome.tabs.create({ url: chrome.runtime.getURL('viewer/viewer.html?job=' + token) });
    await chrome.storage.session.set({ [JOB_PREFIX + 'owner_' + viewer.id]: key });
  } catch (error) {
    await chrome.storage.session.remove(key);
    throw error;
  }
}

async function saveOriginals(tabId, ids, showAll) {
  const [{ items }, settings] = await Promise.all([readTab(tabId), readSettings()]);
  const selected = items.filter(item => ids.includes(item.id) &&
    (item.kind === 'pdf' || (showAll && item.kind === 'image')));
  // Sequential requests keep Chrome's filename conflict handling predictable.
  let saved = 0;
  for (const item of selected) {
    try {
      await downloadURL(item.url, originalDownloadName(item, settings));
      saved++;
    } catch (error) {
      console.warn(error);
    }
  }
  return { saved, total: selected.length };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const from = sender.url || '';
  const extension = chrome.runtime.getURL('');
  let task;
  if (from === chrome.runtime.getURL('offscreen/inspect.html') && message.action === 'INSPECTED') {
    task = applyInspection(message);
  } else if (isSourceTab(from) && sender.tab?.id != null) {
    const tabId = sender.tab.id;
    if (message.action === 'RESOURCE_CANDIDATES') {
      task = addCapture(tabId, (message.candidates || []).slice(0, 500));
    } else if (message.action === 'SCAN_FINISH') {
      task = finishScan(tabId, message.error);
    }
  } else if (from.startsWith(extension) && Number.isInteger(message.tabId)) {
    const { tabId, ids, mode } = message;
    if (message.action === 'START_SCAN') task = startScan(tabId);
    if (message.action === 'READ_TAB') task = updateTab(tabId, () => {}).then(state => {
      queueInspection(tabId, state.items);
      return state;
    });
    if (message.action === 'OPEN_VIEWER' && Array.isArray(ids)) task = openViewer(tabId, ids, mode);
    if (message.action === 'DOWNLOAD_ORIGINALS' && Array.isArray(ids)) {
      task = saveOriginals(tabId, ids, Boolean(message.showAll));
    }
  }
  if (!task) return;
  Promise.resolve(task).then(value => respond({ ok: true, value }))
    .catch(error => respond({ ok: false, error: error.message }));
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status !== 'loading') return;
  void updateTab(tabId, state => {
    if (!state.scan.running) return false;
    state.scan = { running: false };
  }).catch(console.warn);
});

chrome.tabs.onRemoved.addListener(tabId => {
  void serialized(tabId, async () => {
    await chrome.storage.local.remove([TAB_PREFIX + tabId, 'urls_' + tabId, 'meta_' + tabId, 'scan_' + tabId]);
    const owner = JOB_PREFIX + 'owner_' + tabId;
    const result = await chrome.storage.session.get(owner);
    if (result[owner]) await chrome.storage.session.remove([owner, result[owner]]);
  }).catch(console.warn);
});
