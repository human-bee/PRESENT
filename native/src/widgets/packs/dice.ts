import { packDocument } from './common';
import { rollValues } from './game-state';

export const diceHtml = packDocument(`
<style>
  .dice-toolbar { align-items: end; }
  .dice-toolbar button, .dice-toolbar select { min-height: 34px; }
  .dice-tray {
    display: grid; gap: 11px; padding: 12px; border-radius: 11px;
    border: 1px solid #c6d5c3; background: #e5ede1;
  }
  .dice-faces { display: flex; flex-wrap: wrap; gap: 9px; align-items: center; min-height: 48px; }
  .dice-faces .muted { color: #354b38; }
  .die-face {
    display: grid; place-items: center; width: 48px; height: 48px; padding: 7px;
    border-radius: 10px; border: 1px solid #a4b5a3; background: #fffefa; color: #253d2c;
    box-shadow: 0 2px 0 #a4b5a3;
  }
  .die-face.pips {
    grid-template-columns: repeat(3, 1fr); grid-template-rows: repeat(3, 1fr);
  }
  .pip { width: 6px; height: 6px; border-radius: 50%; }
  .pip.on { background: currentColor; }
  .die-face.polyhedral {
    border: 0; background: #355941; color: #fffefa; box-shadow: none;
    font-weight: 700; font-variant-numeric: tabular-nums; font-size: 20px;
    clip-path: polygon(50% 0, 92% 22%, 98% 68%, 74% 100%, 26% 100%, 2% 68%, 8% 22%);
  }
  .die-face.d4 { clip-path: polygon(50% 0, 100% 95%, 0 95%); padding-top: 13px; }
  .roll-caption { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
  .roll-caption output { font-size: 26px; line-height: 1; color: #253d2c; }
  .roll-caption span { font-size: 12px; color: #354b38; }
  .roll-by { overflow-wrap: anywhere; }
  @media (prefers-reduced-motion: no-preference) {
    .dice-faces.new-roll .die-face { animation: settle-roll 200ms ease-out both; }
    @keyframes settle-roll { from { transform: translateY(-5px) rotate(-7deg); opacity: .72; } to { transform: none; opacity: 1; } }
  }
</style>
<div class="row dice-toolbar">
  <label>Dice<select id="quantity" aria-label="Number of dice"><option>1</option><option>2</option><option>3</option><option>4</option><option>5</option><option>6</option></select></label>
  <label>Sides<select id="sides" aria-label="Dice sides"><option>4</option><option selected>6</option><option>8</option><option>10</option><option>12</option><option>20</option><option>100</option></select></label>
  <label>Layout<select id="layout" aria-label="Dice layout"><option value="wrap">Tray</option><option value="row">Row</option><option value="stack">Column</option></select></label>
  <button id="roll" type="button" class="primary">Roll dice</button>
</div>
<div id="latest" class="dice-tray" aria-live="polite"></div>
<details><summary>Shared roll history</summary><div id="history" class="stack"></div></details>`, `
const rollValues = ${rollValues.toString()};
const latest = document.getElementById('latest');
const history = document.getElementById('history');
const pipPositions = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
let previousRoll;
let previousResult;

function dieFace(value, sides) {
  const pips = sides === 6 ? pipPositions[value] : undefined;
  const face = el('span', {
    className: pips ? 'die-face pips' : 'die-face polyhedral' + (sides === 4 ? ' d4' : ''),
    role: 'img', 'aria-label': value + ' on a d' + sides,
  });
  if (!pips) face.textContent = value;
  else for (let i = 0; i < 9; i++) face.append(el('span', { className: pips.includes(i) ? 'pip on' : 'pip', 'aria-hidden': 'true' }));
  return face;
}

const quantity=document.getElementById('quantity'),sideCount=document.getElementById('sides'),layout=document.getElementById('layout');
for(const field of [quantity,sideCount,layout]) field.onchange=()=>commit({['option:'+field.id]:field.value});
function render() {
  const prefs=state();
  for(const field of [quantity,sideCount,layout]){
    const saved=prefs['option:'+field.id];
    if(saved && Array.from(field.options).some(o=>o.value===saved) && document.activeElement!==field)field.value=saved;
  }
  const rolls = records(state(), 'roll').sort((a, b) => Number(b.at) - Number(a.at) || b.id.localeCompare(a.id));
  const first = rolls[0];
  const result = JSON.stringify(first ?? null);
  if (result !== previousResult) {
    const animate = first && previousResult !== undefined && first.id !== previousRoll;
    const faces = el('div', { className: 'dice-faces' + (animate ? ' new-roll' : '') });
    if (first && Array.isArray(first.values)) {
      const values = first.values.map(Number);
      values.forEach(value => faces.append(dieFace(value, first.sides)));
      const caption = el('div', { className: 'roll-caption' });
      caption.append(el('output', { 'aria-label': 'Roll total' }, values.reduce((sum, value) => sum + value, 0)),
        el('span', {}, 'Total · ' + values.length + 'd' + first.sides));
      const participant = first.actor === actor() ? 'you' : 'participant ' + String(first.actor).slice(0, 6);
      latest.replaceChildren(faces, caption,
        el('small', { className: 'roll-by', title: String(first.actor) }, 'Rolled by ' + participant + ' · ' + timestamp(first.at)));
    } else {
      const example = dieFace(5, 6);
      example.setAttribute('aria-hidden', 'true');
      faces.append(example, el('p', { className: 'muted' }, 'Choose your dice and roll.'));
      latest.replaceChildren(faces);
    }
    previousRoll = first?.id;
    previousResult = result;
  }
  const tray=latest.querySelector('.dice-faces');
  if(tray){tray.style.flexDirection=layout.value==='stack'?'column':'row';tray.style.flexWrap=layout.value==='row'?'nowrap':'wrap';tray.style.overflow='auto';}
  history.replaceChildren();
  for (const roll of rolls) {
    const item = el('div', { className: 'row space' });
    item.append(el('span', {}, (roll.values || []).join(', ') + ' · d' + roll.sides),
      el('small', {}, String(roll.actor) + ' · ' + timestamp(roll.at)),
      button('Remove', () => commit({ ['roll:' + roll.id]: null })));
    history.append(item);
  }
}

document.getElementById('roll').onclick = () => {
  const count = Number(document.getElementById('quantity').value);
  const sides = Number(document.getElementById('sides').value);
  if (records(state(), 'roll').length >= 40) {
    notice.textContent = 'The history holds 40 rolls. Remove an older roll first.';
    return;
  }
  const samples = Array.from(crypto.getRandomValues(new Uint32Array(count)), value => value / 4294967296);
  update('roll', id(), { sides, values: rollValues(sides, samples), actor: actor(), at: Date.now() });
};
window.addEventListener('present:state', render);
render();
`);
