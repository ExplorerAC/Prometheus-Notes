
import { coverNumber, fetchResource, openPdf, paperFormat } from '../lib/pdf.js';

const queued = new Map();
let processing = false;

function isPdf(bytes) {
  const header = new TextDecoder().decode(bytes.subarray(0, 1024));
  return header.includes('%PDF-');
}

async function inspect(job) {
  const { id, tabId, url } = job;
  const reply = details => chrome.runtime.sendMessage({ action: 'INSPECTED', id, tabId, url, ...details });
  let pdf;
  try {
    const blob = await fetchResource(url);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (job.kind === 'candidate' && !isPdf(bytes)) {
      await reply({ kind: 'ignored', complete: true });
      return;
    }
    pdf = await openPdf(bytes);
    const paper = await paperFormat(bytes, pdf);
    const textNumber = job.lectureNumber || await coverNumber(pdf, false).catch(() => null);
    await reply({ kind: 'pdf', paper, lectureNumber: textNumber, complete: Boolean(textNumber) });
    if (!textNumber) {
      const lectureNumber = await coverNumber(pdf).catch(error => {
        console.warn('Cover OCR:', error);
        return null;
      });
      await reply({ kind: 'pdf', lectureNumber, complete: true });
    }
  } catch (error) {
    await reply({ error: error.message }).catch(() => {});
  } finally {
    if (pdf) await pdf.destroy().catch(() => {});
  }
}

async function processQueue() {
  if (processing) return;
  processing = true;
  try {
    for (const [key, job] of queued) {
      await inspect(job);
      queued.delete(key);
    }
  } finally {
    processing = false;
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.target !== 'inspector' || sender.id !== chrome.runtime.id) return;
  for (const job of message.jobs) {
    const key = message.tabId + ' ' + job.id + ' ' + job.url;
    if (!queued.has(key)) queued.set(key, { ...job, tabId: message.tabId });
  }
  respond({ ok: true });
  void processQueue().catch(console.warn);
});
