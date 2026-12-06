
(async function scanPrometheusNotes() {
  if (window.__prometheusScanRunning) return;
  window.__prometheusScanRunning = true;

  const sent = new Map();
  const scannedPositions = new Map();
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const imagePath = /\.(?:avif|gif|jpe?g|jfif|png|webp|bmp|tiff?)$/i;
  const documentPath = /(?:\.pdf$|(?:pdf|viewer|lecture|document|notes|preview))/i;
  let failure;

  function collectResources() {
    const candidates = [];
    const links = new Map();
    for (const link of document.querySelectorAll('a[href]')) {
      links.set(link.href, link.download || link.textContent?.trim().slice(0, 160));
    }

    function add(value, type, label = '', contentType = '') {
      if (!value) return;
      let url;
      try { url = new URL(value, location.href); } catch { return; }
      if (!/^https?:$/.test(url.protocol)) return;
      url.hash = '';
      const path = url.pathname;
      const isMedia = imagePath.test(path) || type === 'image';
      if (!isMedia && !documentPath.test(path) && type !== 'document') return;
      if (url.href === location.href.split('#')[0]) return;
      label = label || links.get(url.href) || '';
      const oldLabel = sent.get(url.href);
      if (oldLabel !== undefined && (oldLabel || !label)) return;
      sent.set(url.href, label);
      candidates.push({ url: url.href, type, label, contentType });
    }

    for (const element of document.querySelectorAll('img, iframe[src], embed[src], object[data], source[src]')) {
      const isImg = element.tagName === 'IMG';
      if (isImg && element.complete && element.naturalWidth > 0 &&
          (element.naturalWidth < 140 || element.naturalHeight < 90)) continue;
      const value = element.currentSrc || element.src || element.data;
      const label = element.getAttribute('aria-label') || element.title || element.alt || '';
      const type = isImg ? 'image' : element.tagName === 'SOURCE' ? '' :
        element.tagName !== 'IFRAME' || documentPath.test(value || '') ? 'document' : '';
      add(value, type, label, element.type || '');
    }

    for (const entry of performance.getEntriesByType('resource')) {
      if (entry.initiatorType === 'script' || entry.initiatorType === 'link') continue;
      const signed = /[?&](?:x-amz-signature|x-goog-signature|key-pair-id)=/i.test(entry.name);
      const type = signed || /\.pdf(?:$|[?#])/i.test(entry.name) ? 'document' : '';
      add(entry.name, type);
    }
    return candidates;
  }

  async function report() {
    const candidates = collectResources();
    for (let offset = 0; offset < candidates.length; offset += 500) {
      await chrome.runtime.sendMessage({ action: 'RESOURCE_CANDIDATES', candidates: candidates.slice(offset, offset + 500) });
    }
  }

  function getScrollableCandidates() {
    const candidates = [];
    const page = document.scrollingElement;
    if (page && page.scrollHeight > page.clientHeight + 5) candidates.push({ element: page, score: 10 });
    for (const element of document.querySelectorAll('body *')) {
      if (!(element instanceof HTMLElement) || element === page || element.clientHeight < 120 ||
          element.clientWidth < 180 || element.scrollHeight <= element.clientHeight + 30) continue;
      const style = getComputedStyle(element);
      if (!/^(?:auto|scroll|overlay)$/.test(style.overflowY) || style.visibility === 'hidden') continue;
      const label = String(element.id) + ' ' + element.className + ' ' + element.getAttribute('aria-label');
      const score = (/viewer|pdf|document|slide|page|reader|note/i.test(label) ? 100 : 0) +
        Math.min(70, element.scrollHeight / 1000) + Math.min(30, element.clientHeight / 20);
      candidates.push({ element, score });
    }
    return candidates.sort((a, b) => b.score - a.score).slice(0, 5);
  }

  async function scrollViewer(element) {
    scannedPositions.set(element, element.scrollTop);
    element.scrollTop = 0;
    await pause(250);
    await report();
    const step = Math.max(80, Math.floor(element.clientHeight * 0.80));
    for (let turn = 0; turn < 400 && element.isConnected; turn++) {
      const maximum = element.scrollHeight - element.clientHeight;
      const position = element.scrollTop;
      if (position >= maximum - 2) {
        await pause(500);
        await report();
        if (element.scrollHeight - element.clientHeight <= position + 2) break;
      }
      element.scrollTop = position + step;
      await pause(135);
      await report();
      if (element.scrollTop <= position && element.scrollTop < element.scrollHeight - element.clientHeight - 2) break;
    }
  }

  try {
    await report();
    for (const { element } of getScrollableCandidates()) await scrollViewer(element);
    await pause(350);
    await report();
  } catch (error) {
    failure = 'The scan ended early. Open the notes and try again.';
    console.warn(error);
  } finally {
    for (const [element, position] of scannedPositions) element.scrollTop = position;
    window.__prometheusScanRunning = false;
    await chrome.runtime.sendMessage({ action: 'SCAN_FINISH', error: failure }).catch(() => {});
  }
})();
