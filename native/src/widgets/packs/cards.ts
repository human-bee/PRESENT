import { packDocument } from './common';
import { shuffleOrder } from './game-state';

export const cardsHtml = packDocument(`
<style>
  .deck-toolbar { align-items: center; }
  .deck-toolbar #count { margin-left: auto; color: #354b38; }
  .card-table {
    display: flex; gap: 14px; flex-wrap: wrap; align-items: flex-start;
    min-height: 168px; padding: 14px; border: 1px solid #c6d5c3; border-radius: 12px;
    background: #e5ede1;
  }
  .deck-card { display: grid; justify-items: stretch; gap: 4px; width: min(86px, 100%); }
  .card-face {
    position: relative; display: grid; place-items: center; width: 100%; aspect-ratio: 0.72;
    border: 1px solid #c1cebd; border-radius: 8px; color: #26332b; background: #fffefa;
    box-shadow: 0 2px 4px #26332b22; font-family: Georgia, serif;
  }
  .card-face.red { color: #992d37; }
  .card-corner {
    position: absolute; inset: 5px auto auto 6px; display: grid; justify-items: center;
    gap: 1px; font-size: 13px; line-height: 1;
  }
  .card-corner:last-child { inset: auto 6px 5px auto; transform: rotate(180deg); }
  .suit-mark { font-size: 38px; line-height: 1; }
  .card-face.back {
    border: 4px solid #f8f8ec; outline: 1px solid #47654e; color: #e1edcf;
    background: repeating-linear-gradient(45deg, #355941 0 4px, #3e674a 4px 8px);
  }
  .card-face.back::before {
    content: ''; position: absolute; inset: 5px; border: 1px solid #c4d6ae;
    border-radius: 4px;
  }
  .deck-insignia { font-size: 20px; }
  .deck-actions { display: flex; justify-content: center; gap: 3px; flex-wrap: wrap; }
  .deck-actions button { padding: 5px; font-size: 11px; background: #f9fbf4; }
  .deck-empty { display: flex; gap: 20px; align-items: center; margin: auto; }
  .deck-empty .card-face {
    width: 60px; transform: rotate(-7deg); box-shadow: 5px 3px 0 #82967e;
  }
  .deck-empty p { max-width: 180px; font-size: 13px; color: #354b38; }
</style>
<div class="row deck-toolbar">
  <button id="draw" class="primary" type="button">Draw card</button>
  <button id="shuffle" type="button">Shuffle deck</button>
  <button id="return" type="button">Return all</button>
  <span id="count" class="badge" aria-live="polite"></span>
</div>
<details><summary>Deck settings</summary><div class="row">
  <label>Cards per deal<select id="deal-count"><option>1</option><option>2</option><option>3</option><option>4</option><option>5</option><option>6</option><option>7</option></select></label>
  <label>Lowest rank<input id="low" type="number" min="1" max="13" value="1"></label>
  <label>Highest rank<input id="high" type="number" min="1" max="13" value="13"></label>
  <label>Ranks<select id="ranks"><option value="face">Faces</option><option value="number">Numbers</option></select></label>
  <label>Layout<select id="layout"><option value="wrap">Table</option><option value="row">Row</option><option value="column">Column</option></select></label>
</div><div id="suit-list" class="row"></div><button type="button" id="apply">Apply to deck</button></details>
<div id="table" class="card-table" aria-label="Cards on table"></div>
<p class="muted">Everyone in the room shares this deck. Face-down values are visible in room data.</p>`, `
const shuffleOrder = ${shuffleOrder.toString()};
const random = count => Array.from(crypto.getRandomValues(new Uint32Array(count)), value => value / 4294967296);
const table = document.getElementById('table');
const draw = document.getElementById('draw');
const shuffle = document.getElementById('shuffle');
const returnAll = document.getElementById('return');
const count = document.getElementById('count');
const suitNames = { '♠': 'spades', '♥': 'hearts', '♦': 'diamonds', '♣': 'clubs' };
const rankNames = { A: 'Ace', J: 'Jack', Q: 'Queen', K: 'King' };
const ids=['deal-count','low','high','ranks','layout'];
const settings=()=>state()['deck-options']||{ 'deal-count':'1', low:'1',high:'13',ranks:'face',layout:'wrap',suits:Object.keys(suitNames) };
const suits=Object.entries(suitNames).map(([mark,name])=>{
 const input=el('input',{type:'checkbox',value:mark,'aria-label':'Include '+name});
 input.checked=true;
 document.getElementById('suit-list').append(field(mark+' '+name,input));
 return input;
});
const readRank=card=>Number(String(card.id).split('-')[1])+1;
document.getElementById('apply').onclick=()=>{
 const options=Object.fromEntries(ids.map(id=>[id,document.getElementById(id).value]));
 options.suits=suits.filter(s=>s.checked).map(s=>s.value);
 if(!options.suits.length||!(+options.low>=1&&+options.high<=13&&+options.low<=+options.high)) {
   notice.textContent='Choose at least one suit and a range within 1–13.';return;
 }
 commit({'deck-options':options});
};
let lastOptions;
const deck = () => {
  const current = state();
  const opts=settings();
  return records(current, 'card').filter(card => card.location === 'deck' && opts.suits.includes(card.suit)
    && readRank(card)>=Number(opts.low) && readRank(card)<=Number(opts.high)).sort((a, b) =>
    Number(current['order:' + a.id]) - Number(current['order:' + b.id]) || a.id.localeCompare(b.id));
};

function cardFace(card) {
  if (!card?.faceUp) {
    const back = el('div', { className: 'card-face back', role: 'img', 'aria-label': 'Face-down card' });
    back.append(el('span', { className: 'deck-insignia', 'aria-hidden': 'true' }, '✦'));
    return back;
  }
  const suit = Object.hasOwn(suitNames, card.suit) ? card.suit : '';
  const rank = settings().ranks==='number'?String(readRank(card)):suit ? String(card.label || '').slice(0, -suit.length) : String(card.label || '');
  const label = suit ? (rankNames[rank] || rank) + ' of ' + suitNames[suit] : rank || 'Revealed card';
  const face = el('div', {
    className: 'card-face' + (suit === '♥' || suit === '♦' ? ' red' : ''),
    role: 'img', 'aria-label': label,
  });
  const corner = () => {
    const mark = el('span', { className: 'card-corner', 'aria-hidden': 'true' });
    mark.append(el('strong', {}, rank), el('span', {}, suit));
    return mark;
  };
  face.append(corner(), el('span', { className: 'suit-mark', 'aria-hidden': 'true' }, suit), corner());
  return face;
}

function returnCard(cardId) {
  update('card', cardId, { location: 'deck', faceUp: false, drawnAt: null, drawnBy: null });
}

function render() {
  const onTable = records(state(), 'card').filter(card => card.location === 'table').sort((a, b) => Number(a.drawnAt) - Number(b.drawnAt));
  const opts=settings();
  if(lastOptions!==JSON.stringify(opts)){
    for(const key of ids)document.getElementById(key).value=opts[key];
    for(const s of suits)s.checked=opts.suits.includes(s.value);
    table.style.flexDirection=opts.layout==='column'?'column':'row';
    table.style.flexWrap=opts.layout==='row'?'nowrap':'wrap';
    table.style.overflow='auto';
    lastOptions=JSON.stringify(opts);
  }
  const remaining = deck().length;
  const focusedAction = table.contains(document.activeElement) && document.activeElement.dataset.cardAction;
  if (count.textContent !== remaining + ' in deck') count.textContent = remaining + ' in deck';
  draw.disabled = remaining === 0;
  shuffle.disabled = remaining < 2;
  returnAll.disabled = onTable.length === 0;
  table.replaceChildren();
  if (!onTable.length) {
    const message = el('div', { className: 'deck-empty' });
    const back = cardFace();
    back.setAttribute('aria-hidden', 'true');
    message.append(back, el('p', {}, 'Draw a card onto the shared table.'));
    table.append(message);
  }
  for (const card of onTable) {
    const item = el('div', { className: 'deck-card', 'data-card-id': card.id });
    const actions = el('div', { className: 'deck-actions' });
    const flip = button(card.faceUp ? 'Hide' : 'Reveal', () => update('card', card.id, { faceUp: !state()['card:' + card.id]?.faceUp }));
    const putBack = button('Return', () => returnCard(card.id));
    flip.dataset.cardAction = 'flip:' + card.id;
    putBack.dataset.cardAction = 'return:' + card.id;
    actions.append(flip, putBack);
    item.append(cardFace(card), actions);
    table.append(item);
  }
  if (focusedAction) {
    const next = Array.from(table.querySelectorAll('button')).find(control => control.dataset.cardAction === focusedAction);
    if (next || !draw.disabled) (next || draw).focus({ preventScroll: true });
  }
}

draw.onclick = () => {
  const patch={}, current=state(), at=Date.now();
  deck().slice(0,Math.min(7,Number(settings()['deal-count']))).forEach((card,i)=>{
    Object.assign(patch,recordPatch(current,'card',card.id,{ location:'table',faceUp:false,drawnAt:at+i,drawnBy:actor() }));
  });
  if(Object.keys(patch).length)commit(patch);
};
shuffle.onclick = () => {
  const cards = deck();
  commit(shuffleOrder(cards.map(card => card.id), random(Math.max(0, cards.length - 1))));
};
returnAll.onclick = () => {
  const current = state(), patch = {};
  for (const card of records(current, 'card').filter(card => card.location === 'table')) {
    Object.assign(patch, recordPatch(current, 'card', card.id, { location: 'deck', faceUp: false, drawnAt: null, drawnBy: null }));
  }
  if (Object.keys(patch).length) commit(patch);
};
window.addEventListener('present:state', render);
render();
`);
