
const shapes = {
  scan: '<path d="M8 4H5a1 1 0 0 0-1 1v3m12-4h3a1 1 0 0 1 1 1v3m0 8v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M4 12h16"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M5 16v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3"/>',
  print: '<path d="M7 8V3h10v5m0 10h2a2 2 0 0 0 2-2v-5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v5a2 2 0 0 0 2 2h2m0-4h10v7H7zm10-2h1"/>',
  paper: '<path d="M7 3h7l4 4v14H6V4a1 1 0 0 1 1-1zm7 0v5h4M9 12h6m-6 4h6"/>',
  images: '<rect x="5" y="3" width="16" height="15" rx="2"/><path d="M17 21H5a2 2 0 0 1-2-2V7m2 7 4-4 3 3 3-2 6 5m-6-8h.01"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2m10-10h-2M4 12H2m17.1-7.1-1.4 1.4M6.3 17.7l-1.4 1.4m14.2 0-1.4-1.4M6.3 6.3 4.9 4.9"/>',
  moon: '<path d="M20.5 15a8.7 8.7 0 0 1-11.4-11A9 9 0 1 0 20.5 15Z"/>',
  settings: '<path d="M10.3 3.4h3.4l.6 2.3 2 .9 2.1-1.1 2.4 2.4-1.1 2.1.9 2 2.3.6v3.4l-2.3.6-.9 2 1.1 2.1-2.4 2.4-2.1-1.1-2 .9-.6 2.3h-3.4l-.6-2.3-2-.9-2.1 1.1-2.4-2.4 1.1-2.1-.9-2L1 16v-3.4l2.3-.6.9-2-1.1-2.1 2.4-2.4 2.1 1.1 2-.9.7-2.3Z" transform="translate(0 -2) scale(.97)"/><circle cx="11.6" cy="12" r="3"/>',
  invert: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 1 0 0 17z" fill="currentColor" stroke="none"/>',
  left: '<path d="m14 6-6 6 6 6"/>',
  right: '<path d="m10 6 6 6-6 6"/>',
  up: '<path d="m6 14 6-6 6 6"/>',
  down: '<path d="m6 10 6 6 6-6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  external: '<path d="M13 5h6v6m0-6-8 8m6 1v5H5V7h5"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5zm-9 9 9 5 9-5m-18 4 9 5 9-5"/>'
};

export function icon(name) {
  return '<svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 24 24" ' +
    'fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' +
    (shapes[name] || '') + '</svg>';
}

export function iconButton(name, label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-button';
  button.innerHTML = icon(name);
  labelButton(button, label);
  return button;
}

export function labelButton(button, label) {
  button.title = label;
  button.setAttribute('aria-label', label);
}
