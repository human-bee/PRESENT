import { taskPriorities, taskStatuses } from '../../../shared/task-details';
import { packDocument } from './common';

export const kanbanHtml = packDocument(`
<style>
  .task-meta { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .task-meta small { color: #52634d; }
  .task-details summary { margin-bottom: 0; }
  .task-details[open] summary { margin-bottom: 8px; }
  .task-details label + label { margin-top: 8px; }
  .task-board-wide { grid-template-columns: repeat(4,minmax(0,1fr)); }
  .task-board-wide .task { min-width: 0; padding: 8px; }
  @media(max-width: 620px) { .task-board-wide { grid-template-columns: repeat(2,minmax(0,1fr)); } }
  @media(max-width: 410px) { .task-board-wide { grid-template-columns: 1fr; } }
</style>
<div><h2>Task board</h2></div>
<form id="add" class="row">
  <label class="grow">Task<input id="new-task" required maxlength="300" placeholder="What needs to happen?"></label>
  <label class="grow">Owner<input id="new-owner" maxlength="80" placeholder="Name or team"></label>
  <button id="add-button" class="primary" type="button">Add task</button>
</form>
<div id="board" class="cols" aria-label="Task columns"></div>`, `
const statuses = ${JSON.stringify(taskStatuses)};
const priorities = ${JSON.stringify(taskPriorities)};
const board = document.getElementById('board');
const form = document.getElementById('add');
const titleField = document.getElementById('new-task');
const ownerField = document.getElementById('new-owner');

function cardFor(task, status, open) {
  const card = el('article', { className: 'task panel', 'data-task-id': task.id });
  const title = textInput(task.title, 'Task title', 300);
  const owner = textInput(task.owner, 'Task owner', 80);
  title.dataset.editKey = task.id + ':title';
  owner.dataset.editKey = task.id + ':owner';
  title.oninput = () => update('task', task.id, { title: title.value });
  owner.oninput = () => update('task', task.id, { owner: owner.value });

  const due = typeof task.dueDate === 'string' ? task.dueDate : '';
  const priority = priorities.includes(task.priority) ? task.priority : 'medium';
  const showPriority = priority[0].toUpperCase() + priority.slice(1);
  const meta = el('div', { className: 'task-meta' });
  meta.append(el('small', {}, showPriority + ' priority'));
  if (due) meta.append(el('small', {}, 'Due ' + due));

  const details = el('details', { className: 'task-details' });
  details.open = open.has(task.id);
  const date = el('input', { type: 'date', 'aria-label': 'Task due date' });
  date.value = due;
  date.onchange = () => update('task', task.id, { dueDate: date.value || null });
  const rank = choice(priorities, priority, 'Task priority', value => update('task', task.id, { priority: value }));
  for (const option of rank.options) option.textContent = option.value[0].toUpperCase() + option.value.slice(1);
  details.append(el('summary', {}, 'Due date and priority'), field('Due date', date), field('Priority', rank));

  card.append(field('Task', title), field('Owner', owner),
    choice(statuses, status, 'Task status', value => update('task', task.id, { status: value })),
    meta, details, button('Delete', () => commit({ ['task:' + task.id]: null }), 'danger'));
  return card;
}

function render() {
  const focus = rememberFocus(board);
  const open = new Set(Array.from(board.querySelectorAll('details[open]'), item => item.closest('[data-task-id]')?.dataset.taskId));
  const tasks = records(state(), 'task').sort((a, b) => Number(a.at) - Number(b.at));
  const hasBlocked = tasks.some(task => task.status === 'Blocked');
  board.classList.toggle('task-board-wide', hasBlocked);
  board.replaceChildren();
  for (const status of statuses) {
    if (status === 'Blocked' && !hasBlocked) continue;
    const column = el('section', { className: 'panel' });
    const items = tasks.filter(task => (statuses.includes(task.status) ? task.status : 'To do') === status);
    column.append(el('h3', {}, status + ' · ' + items.length));
    for (const task of items) column.append(cardFor(task, status, open));
    if (!items.length) column.append(empty(status === 'To do' ? 'Add a task to begin.' : 'Nothing here yet.'));
    board.append(column);
  }
  restoreFocus(board, focus);
}

function addTask() {
  if (!titleField.value.trim()) return;
  if (records(state(), 'task').length >= 40) {
    notice.textContent = 'This board holds up to 40 tasks. Remove a completed task first.';
    return;
  }
  if (update('task', id(), { title: titleField.value.trim(), owner: ownerField.value.trim(), status: 'To do',
    priority: 'medium', at: Date.now(), createdBy: actor() })) {
    form.reset();
    titleField.focus();
  }
}

document.getElementById('add-button').onclick = addTask;
form.onkeydown = event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  addTask();
};
window.addEventListener('present:state', render);
render();
`);
