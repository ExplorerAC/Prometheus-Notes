
import {
  DEFAULT_SETTINGS, SETTINGS_KEY, TAB_PREFIX, applyTheme, currentTheme, displayName,
  isSourceTab, printUnavailable, readSettings
} from '../lib/notes.js';
import { icon, iconButton, labelButton } from '../lib/icons.js';

const find = id => document.getElementById(id);
const themeButton = find('theme-toggle');
const settingsButton = find('settings-toggle');
const settingsPanel = find('settings');
const scanButton = find('scan-btn');
const downloadAll = find('download-all-btn');
const list = find('files');
const menu = find('download-menu');
const printChoice = menu.querySelector('[data-download="print"]');
const imageAction = find('image-action');
const inputs = [...settingsPanel.querySelectorAll('[data-setting]')];
const rowById = new Map();

let settings = { ...DEFAULT_SETTINGS };
let state = { items: [], scan: {} };
let tab;
let visible = [];
let images = [];
let selection = null;
let notice = '';
let busy = false;

settingsButton.innerHTML = icon('settings');
scanButton.insertAdjacentHTML('afterbegin', icon('scan'));
downloadAll.insertAdjacentHTML('afterbegin', icon('download'));
find('empty-icon').innerHTML = icon('paper');

async function send(action, extra = {}) {
  const response = await chrome.runtime.sendMessage({ action, tabId: tab.id, ...extra });
  if (!response?.ok) throw new Error(response?.error || 'The extension could not complete the request.');
  return response.value;
}

function showNotice(text, error = false) {
  notice = text;
  find('status').textContent = text;
  find('status').dataset.error = String(error);
}

function syncSettings() {
  applyTheme(settings);
  const dark = currentTheme(settings) === 'dark';
  themeButton.innerHTML = icon(dark ? 'moon' : 'sun');
  themeButton.setAttribute('aria-checked', String(dark));
  themeButton.title = dark ? 'Switch to light theme' : 'Switch to dark theme';
  for (const field of inputs) {
    const value = settings[field.dataset.setting];
    if (field.type === 'checkbox') field.checked = value;
    else field.value = String(value);
  }
}

async function setPreference(key, value) {
  settings = { ...settings, [key]: value };
  syncSettings();
  render();
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

function reportError(error) {
  showNotice(error.message, true);
}

themeButton.addEventListener('click', () => {
  void setPreference('theme', currentTheme(settings) === 'dark' ? 'light' : 'dark').catch(reportError);
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncSettings);
settingsButton.addEventListener('click', () => {
  closeMenu();
  settingsPanel.hidden = !settingsPanel.hidden;
  settingsButton.setAttribute('aria-expanded', String(!settingsPanel.hidden));
});
for (const field of inputs) {
  field.addEventListener('change', () => {
    const key = field.dataset.setting;
    const value = field.type === 'checkbox' ? field.checked :
      key === 'slidesPerSheet' ? Number(field.value) : field.value;
    void setPreference(key, value).catch(reportError);
  });
}

function closeMenu(restoreFocus = false) {
  if (selection) {
    selection.anchor.setAttribute('aria-expanded', 'false');
    if (restoreFocus) selection.anchor.focus();
  }
  selection = null;
  menu.hidden = true;
}

function syncMenu() {
  if (!selection) return;
  const item = visible.find(entry => entry.id === selection.id);
  if (!item) {
    closeMenu();
    return;
  }
  const reason = printUnavailable(item);
  printChoice.disabled = Boolean(reason);
  printChoice.title = reason || 'Print-ready A4';
  const box = selection.anchor.getBoundingClientRect();
  menu.style.left = Math.max(6, Math.min(innerWidth - menu.offsetWidth - 6, box.right - menu.offsetWidth)) + 'px';
  const top = box.bottom + menu.offsetHeight + 8 <= innerHeight ? box.bottom + 3 : box.top - menu.offsetHeight - 3;
  menu.style.top = Math.max(5, top) + 'px';
}

function openMenu(id, anchor) {
  if (selection?.id === id) {
    closeMenu(true);
    return;
  }
  closeMenu();
  selection = { id, anchor };
  anchor.setAttribute('aria-expanded', 'true');
  menu.hidden = false;
  syncMenu();
  menu.querySelector('button').focus();
}

function openViewer(ids, mode) {
  return send('OPEN_VIEWER', { ids, mode });
}

function createRow(id) {
  const node = document.createElement('li');
  node.className = 'file';
  const name = document.createElement('button');
  name.type = 'button';
  name.className = 'file-name';
  const text = document.createElement('span');
  name.append(text);
  name.addEventListener('click', () => { void openViewer([id], 'document').catch(reportError); });

  const download = iconButton('download', 'Download');
  download.classList.add('ghost');
  download.addEventListener('click', () => {
    const item = visible.find(entry => entry.id === id);
    if (item?.kind === 'pdf') openMenu(id, download);
    else void save([id], true).catch(reportError);
  });

  const print = iconButton('print', 'Print Ready');
  print.classList.add('ghost');
  print.addEventListener('click', () => { void openViewer([id], 'print').catch(reportError); });

  node.append(name, download, print);
  return { node, name, text, download, print, kind: null };
}

function renderRow(item, position) {
  let row = rowById.get(item.id);
  if (!row) {
    row = createRow(item.id);
    rowById.set(item.id, row);
  }
  const name = displayName(item, settings);
  row.text.textContent = name;
  row.name.title = item.originalName || name;
  if (row.kind !== item.kind) {
    row.name.querySelector('svg')?.remove();
    row.name.insertAdjacentHTML('afterbegin', icon(item.kind === 'pdf' ? 'paper' : 'images'));
    row.kind = item.kind;
  }
  labelButton(row.download, 'Download ' + name);
  if (item.kind === 'pdf') {
    row.download.setAttribute('aria-haspopup', 'menu');
    if (selection?.id !== item.id) row.download.setAttribute('aria-expanded', 'false');
  } else {
    row.download.removeAttribute('aria-haspopup');
    row.download.removeAttribute('aria-expanded');
  }
  row.print.hidden = item.kind !== 'pdf';
  const reason = printUnavailable(item);
  row.print.disabled = Boolean(reason);
  labelButton(row.print, 'Print Ready for ' + name);
  if (reason) row.print.title = reason;

  const other = list.children[position];
  if (other !== row.node) list.insertBefore(row.node, other || null);
}

function render() {
  const source = isSourceTab(tab?.url);
  const pdfs = state.items.filter(item => item.kind === 'pdf');
  images = state.items.filter(item => item.kind === 'image');
  visible = state.items.filter(item => item.kind === 'pdf' || (settings.showAll && item.kind === 'image'));
  const imageOnly = !pdfs.length && images.length > 0;
  const scanning = Boolean(state.scan.running);

  scanButton.disabled = !source || scanning;
  scanButton.lastChild.textContent = scanning ? 'Scanning…' : 'Scan Pages';
  downloadAll.disabled = busy || !visible.length;
  find('count').textContent = settings.showAll
    ? visible.length + (visible.length === 1 ? ' file' : ' files')
    : pdfs.length + (pdfs.length === 1 ? ' PDF' : ' PDFs');
  if (scanning) showNotice('Scanning…');
  else if (state.scan.error) showNotice(state.scan.error, true);
  else if (notice === 'Scanning…') showNotice('');

  imageAction.hidden = !imageOnly;
  if (imageOnly) {
    imageAction.innerHTML = icon('images') + 'View ' + images.length + ' page ' + (images.length === 1 ? 'image' : 'images');
  }
  find('empty').hidden = visible.length > 0 || imageOnly;
  find('empty-text').textContent = !source ? 'Open a SciAstra notes page to scan.' : scanning
    ? 'Looking for notes…' : state.scan.completedAt ? 'No PDFs or page images found.' : 'Scan the current notes page.';
  find('local-btn').hidden = source;

  const shown = new Set(visible.map(item => item.id));
  for (const [id, row] of rowById) {
    if (shown.has(id)) continue;
    row.node.remove();
    rowById.delete(id);
  }
  visible.forEach(renderRow);
  syncMenu();
}

async function save(ids, showAll) {
  busy = true;
  showNotice('Starting downloads…');
  render();
  try {
    const result = await send('DOWNLOAD_ORIGINALS', { ids, showAll });
    const count = result.saved;
    if (!result.total || count < result.total) {
      showNotice(count + ' of ' + result.total + ' downloads started', true);
    } else {
      showNotice(count + (count === 1 ? ' download started' : ' downloads started'));
    }
  } finally {
    busy = false;
    render();
  }
}

scanButton.addEventListener('click', () => {
  showNotice('');
  scanButton.disabled = true;
  void send('START_SCAN').catch(error => {
    scanButton.disabled = false;
    reportError(error);
  });
});
downloadAll.addEventListener('click', () => { void save(visible.map(item => item.id), settings.showAll).catch(reportError); });
imageAction.addEventListener('click', () => { void openViewer(images.map(item => item.id), 'images').catch(reportError); });
find('local-btn').addEventListener('click', () => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('viewer/viewer.html') }).catch(reportError);
});
menu.addEventListener('click', event => {
  const action = event.target.closest('button')?.dataset.download;
  if (!action || !selection) return;
  const { id } = selection;
  closeMenu(true);
  const request = action === 'original' ? save([id], false) : openViewer([id], action);
  void request.catch(reportError);
});
menu.addEventListener('keydown', event => {
  const items = [...menu.querySelectorAll('button:not(:disabled)')];
  const at = items.indexOf(document.activeElement);
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    items[(at + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length]?.focus();
  }
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (selection) closeMenu(true);
  else if (!settingsPanel.hidden) {
    settingsPanel.hidden = true;
    settingsButton.setAttribute('aria-expanded', 'false');
    settingsButton.focus();
  }
});
document.addEventListener('pointerdown', event => {
  if (selection && !menu.contains(event.target) && !selection.anchor.contains(event.target)) closeMenu();
});
list.addEventListener('scroll', syncMenu);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[SETTINGS_KEY]) {
    settings = { ...DEFAULT_SETTINGS, ...changes[SETTINGS_KEY].newValue };
    syncSettings();
  }
  const update = changes[TAB_PREFIX + tab?.id];
  if (update?.newValue) state = update.newValue;
  if (update || changes[SETTINGS_KEY]) render();
});

try {
  [settings, [tab]] = await Promise.all([readSettings(), chrome.tabs.query({ active: true, currentWindow: true })]);
  syncSettings();
  if (isSourceTab(tab?.url)) state = await send('READ_TAB');
  render();
} catch (error) {
  reportError(error);
  render();
}
