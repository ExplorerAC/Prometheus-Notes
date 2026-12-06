
import { displayName } from '../lib/notes.js';
import { iconButton } from '../lib/icons.js';
import { fetchResource, imagesToPdf } from '../lib/pdf.js';

export function initGallery(items, openPdf, flash, reportError) {
  const gallery = items.map(item => ({ item, selected: true }));
  const grid = document.getElementById('images');
  const selection = document.getElementById('selection-count');
  const combine = document.getElementById('combine');
  let busy = false;

  function load(entry) {
    return entry.blob ||= fetchResource(entry.item.url).catch(error => {
      entry.blob = null;
      throw error;
    });
  }

  const observer = new IntersectionObserver(changes => {
    for (const change of changes) {
      if (!change.isIntersecting) continue;
      const image = change.target;
      observer.unobserve(image);
      const entry = gallery.find(value => value.item.id === image.dataset.id);
      if (!entry) continue;
      void load(entry).then(blob => {
        entry.thumbnail ||= URL.createObjectURL(blob);
        image.src = entry.thumbnail;
      }).catch(() => { image.alt = 'Image could not be loaded'; });
    }
  }, { root: document.getElementById('workspace'), rootMargin: '120px' });

  function updateCount() {
    const selected = gallery.filter(entry => entry.selected).length;
    selection.textContent = selected + ' of ' + gallery.length + ' selected';
    combine.disabled = busy || !selected;
  }

  function reorder(entry, delta) {
    const at = gallery.indexOf(entry);
    const to = at + delta;
    if (to < 0 || to >= gallery.length || busy) return;
    [gallery[at], gallery[to]] = [gallery[to], gallery[at]];
    render(entry.item.id, delta);
  }

  function render(focusId, delta) {
    observer.disconnect();
    grid.replaceChildren();
    gallery.forEach((entry, index) => {
      const card = document.createElement('li');
      card.className = 'image-card';
      const name = displayName(entry.item, {});
      const image = document.createElement('img');
      image.dataset.id = entry.item.id;
      image.alt = name;
      if (entry.thumbnail) image.src = entry.thumbnail;

      const footer = document.createElement('div');
      footer.className = 'image-card-footer';
      const label = document.createElement('label');
      const select = document.createElement('input');
      select.type = 'checkbox';
      select.checked = entry.selected;
      select.disabled = busy;
      select.addEventListener('change', () => {
        entry.selected = select.checked;
        updateCount();
      });
      label.append(select, document.createTextNode(name));

      const actions = document.createElement('div');
      actions.className = 'image-reorder';
      const up = iconButton('up', 'Move ' + name + ' earlier');
      const down = iconButton('down', 'Move ' + name + ' later');
      up.disabled = busy || index === 0;
      down.disabled = busy || index === gallery.length - 1;
      up.addEventListener('click', () => reorder(entry, -1));
      down.addEventListener('click', () => reorder(entry, 1));
      actions.append(up, down);
      footer.append(label, actions);
      card.append(image, footer);
      grid.append(card);
      if (!entry.thumbnail) observer.observe(image);
      if (entry.item.id === focusId) {
        const target = delta < 0 ? up : down;
        (target.disabled ? select : target).focus();
      }
    });
    updateCount();
  }

  combine.addEventListener('click', async () => {
    if (busy) return;
    const chosen = gallery.filter(entry => entry.selected);
    if (!chosen.length) return;
    busy = true;
    render();
    flash('Combining images…', false, true);
    try {
      async function* chosenBlobs() {
        for (const entry of chosen) yield await load(entry);
      }
      await openPdf(await imagesToPdf(chosenBlobs()));
    } catch (error) {
      reportError(error);
    } finally {
      busy = false;
      render();
    }
  });
  return { render };
}
