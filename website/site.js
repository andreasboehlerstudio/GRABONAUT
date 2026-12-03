'use strict';
const byId = id => document.getElementById(id);
const menu = byId('navigation');
const menuButton = byId('menubtn');
function navigation(open) {
  menu.classList.toggle('open', open);
  menuButton.setAttribute('aria-expanded', String(open));
  menuButton.setAttribute('aria-label', open ? 'Menü schließen' : 'Menü öffnen');
}
menuButton.addEventListener('click', () => navigation(!menu.classList.contains('open')));
document.addEventListener('click', e => { if (!menuButton.contains(e.target)) navigation(false); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && menu.classList.contains('open')) {
    navigation(false);
    menuButton.focus();
  }
});

const preview = byId('preview');
const zoom = byId('imageview');
const modes = document.querySelectorAll('[data-mode]');
modes.forEach(toggle => toggle.addEventListener('click', () => {
  const dark = toggle.dataset.mode === 'dark';
  preview.src = dark ? 'assets/dashboard.png' : 'assets/light.png';
  preview.alt = 'GRABONAUT mit Beispielaufträgen im ' + (dark ? 'dunklen' : 'hellen') + ' Design';
  modes.forEach(button => button.setAttribute('aria-pressed', String(button === toggle)));
}));
byId('zoom').addEventListener('click', () => {
  zoom.querySelector('img').src = preview.src;
  zoom.showModal();
});
byId('dismiss').addEventListener('click', () => zoom.close());
zoom.addEventListener('click', event => { if (event.target === zoom) zoom.close(); });

const boxes = [...document.querySelectorAll('.links-demo input')];
const nameField = byId('packname');
const selected = () => boxes.filter(box => box.checked);
function update() {
  const files = selected();
  const total = files.reduce((sum, box) => sum + Number(box.dataset.size), 0);
  byId('total').textContent = files.length + (files.length === 1 ? ' Datei' : ' Dateien') + ' · ' + total + ' MB';
  byId('pack').disabled = files.length === 0;
}
function view(done) {
  byId('selection').hidden = done;
  byId('result').hidden = !done;
  (done ? byId('revise') : nameField).focus({ preventScroll: true });
}
boxes.forEach(box => box.addEventListener('change', update));
byId('pack').addEventListener('click', () => {
  if (!selected().length) return;
  byId('pkg-title').textContent = nameField.value.trim() || nameField.defaultValue;
  byId('pkg-meta').textContent = byId('total').textContent;
  byId('contents').replaceChildren(...selected().map(box => {
    const row = document.createElement('li');
    row.textContent = box.closest('label').querySelector('span').textContent;
    return row;
  }));
  view(true);
});
byId('revise').addEventListener('click', () => view(false));
byId('reset').addEventListener('click', () => {
  nameField.value = nameField.defaultValue;
  boxes.forEach(box => { box.checked = true; });
  update();
  view(false);
});
update();
