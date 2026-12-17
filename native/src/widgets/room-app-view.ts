import { App } from '@modelcontextprotocol/ext-apps';
import { providerView, linearControls } from './room-provider-views';
import type { LinearIssue } from '../../shared/codex-linear';

const app = new App({ name: 'PRESENT room view', version: '1.0.0' }, {});
const main = document.querySelector('main') as HTMLElement;
const styles = document.createElement('style');
styles.textContent = `
  *{box-sizing:border-box}body{font:13px/1.45 system-ui,sans-serif;margin:0;color:#24332e;background:#fff}
  main{padding:18px 20px}h1{font-size:19px;letter-spacing:-.6px;margin:0 0 12px}
  h2{font-size:14px;margin:0 0 7px}form{display:grid;gap:8px}
  label{display:grid;grid-template-columns:80px minmax(0,1fr);align-items:center;color:#46544d;font-size:12px;font-weight:550}
  input,button,select{font:inherit;min-width:0;padding:9px 10px;border-radius:8px;border:1px solid #dde2da;background:#fafbf9;color:inherit}
  button{border:none;cursor:pointer;background:#254332;color:white;justify-self:end;padding:9px 15px}
  article{padding:12px 0;border-top:1px solid #e6e9e4;margin-top:8px;overflow-wrap:anywhere}
  p{margin:4px 0}small{color:#627268;font-size:11px}strong{font-weight:550}select{margin-bottom:4px}
  .issue{display:flex;gap:10px;align-items:center}.issue strong{flex:1}.issue span{background:#edf1e8;padding:3px 8px;border-radius:10px;font-size:11px}
  .status{color:#5b7056;font-size:12px;min-height:18px;margin-top:4px}
  @media(max-width:330px){main{padding:12px}label{grid-template-columns:1fr;gap:3px}}
`;
document.head.append(styles);
styles.textContent += `
  .row{display:flex;align-items:center;gap:8px;margin:9px 0;flex-wrap:wrap}
  .row input{flex:1;min-width:105px} .row select{margin:0}
  .row button{padding:8px 11px} button:hover{background:#365e47}
  summary{font-weight:600;cursor:pointer;color:#355941}
  .forecast-row{display:grid;grid-template-columns:44px 1.3fr 1fr .5fr 1fr;padding:9px 0;border-bottom:1px solid #e6e9e4}
  .forecast-row b{font-variant-numeric:tabular-nums}
  article a{color:#23593b;font-weight:600;text-decoration:underline}
  .source-url{display:block;user-select:all;overflow-wrap:anywhere;margin-bottom:8px}
  @media(max-width:380px){.forecast-row{grid-template-columns:45px 1fr 1fr}}
`;
async function call(name: string, args: Record<string, unknown>) {
  const result = await app.callServerTool({ name, arguments: args }, { timeout: 70000 });
  if (result.isError) {
    const error = result.content?.find((item) => item.type === 'text');
    throw Error(error?.type === 'text' ? error.text : 'The tool could not complete this action.');
  }
}
function element(tag: string, text: string) {
  const result = document.createElement(tag);
  result.textContent = text;
  return result;
}
type Entry = { name: string; yesterday: string; next: string; blocked: string };
const prompts = { name: 'Your name', yesterday: 'Yesterday', next: 'Next', blocked: 'Blocked by' };
function standup() {
  main.innerHTML =
    '<h1>Standup check-in</h1><form></form><div class="status" role="status"></div><div id="updates"></div>';
  const form = main.querySelector('form') as HTMLFormElement;
  for (const [field, title] of Object.entries(prompts)) {
    const label = element('label', title);
    const input = document.createElement('input');
    input.name = field;
    input.maxLength = field === 'name' ? 80 : 300;
    input.required = field === 'name';
    input.placeholder =
      {
        name: 'How should we call you?',
        yesterday: 'What moved forward?',
        next: 'What will you do next?',
        blocked: 'Where do you need help?',
      }[field] ?? '';
    label.append(input);
    form.append(label);
  }
  const submit = document.createElement('button');
  submit.type = 'button';
  submit.textContent = 'Share update';
  form.append(submit);
  const status = main.querySelector('.status') as HTMLElement;
  form.onkeydown = (event) => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      submit.click();
    }
  };
  submit.onclick = async (event) => {
    event.preventDefault();
    if (submit.disabled || !form.reportValidity()) return;
    const entry = Object.fromEntries(new FormData(form));
    if (!entry.yesterday && !entry.next && !entry.blocked) {
      status.textContent = 'Add a progress update or blocker.';
      return;
    }
    submit.disabled = true;
    try {
      const result = await app.callServerTool({ name: 'submit_check_in', arguments: entry });
      status.textContent = result.isError ? 'Check-in failed. Try again.' : 'Shared with the room.';
    } catch {
      status.textContent = 'Check-in failed. Reconnect the app and try again.';
    } finally {
      submit.disabled = false;
    }
  };
}
function renderUpdates(entries: Entry[]) {
  const feed = document.getElementById('updates');
  if (!feed) return;
  feed.replaceChildren(
    ...entries.map((entry) => {
      const card = document.createElement('article');
      card.append(element('h2', entry.name));
      for (const key of ['yesterday', 'next', 'blocked'] as const) {
        if (!entry[key]) continue;
        const row = document.createElement('p');
        row.append(element('small', `${prompts[key]} · `), document.createTextNode(entry[key]));
        card.append(row);
      }
      return card;
    }),
  );
}

function openLink(url: string) {
  void app.openLink({ url }).catch(() => {
    const note = element('small', 'Select the source URL to copy it.');
    main.prepend(note);
  });
}
function issues(account: string, items: LinearIssue[]) {
  main.replaceChildren(element('h1', `${account} · Linear`));
  const filters = document.createElement('select');
  filters.setAttribute('aria-label', 'Filter by issue status');
  filters.add(new Option('All issues', ''));
  for (const value of new Set(items.map((item) => item.status).filter(Boolean)))
    filters.add(new Option(value, value));
  const list = document.createElement('div');
  const layout = element('button', 'Group by status') as HTMLButtonElement;
  layout.type = 'button';
  layout.style.marginLeft = '8px';
  let grouped = false;
  main.append(linearControls(call), filters, layout, list);
  const draw = () => {
    const groups = new Map<string, HTMLElement>();
    list.replaceChildren();
    list.style.cssText = grouped ? 'display:flex;gap:10px;overflow-x:auto;padding-bottom:10px' : '';
    for (const item of items.filter((item) => !filters.value || item.status === filters.value)) {
      const card = document.createElement('article');
      card.className = 'issue';
      const issue = element(item.url ? 'a' : 'small', item.id);
      if (item.url && issue instanceof HTMLAnchorElement) {
        const link = item.url;
        issue.href = link;
        issue.onclick = (e) => {
          e.preventDefault();
          openLink(link);
        };
      }
      card.append(issue, element('strong', item.title));
      if (item.status) card.append(element('span', item.status));
      const status = item.status || 'Other';
      if (!grouped) list.append(card);
      else {
        if (!groups.has(status)) {
          const group = document.createElement('section');
          group.style.cssText = 'min-width:178px;background:#f4f7f1;border-radius:10px;padding:10px;flex:1';
          group.append(element('h2', status));
          groups.set(status, group);
          list.append(group);
        }
        card.style.cssText = 'display:grid;background:white;padding:10px;border-radius:9px';
        groups.get(status)?.append(card);
      }
    }
  };
  layout.onclick = () => {
    grouped = !grouped;
    layout.textContent = grouped ? 'Show list' : 'Group by status';
    draw();
  };
  filters.onchange = draw;
  draw();
}
let refresh: ReturnType<typeof providerView> | undefined;
app.ontoolinput = (params) => {
  const input = params.arguments ?? {};
  if (input.app === 'standup') {
    if (!main.querySelector('form')) standup();
    renderUpdates(Object.values(input.updates ?? {}) as Entry[]);
  } else if (input.app === 'linear_board' && Array.isArray(input.items)) {
    issues(String(input.account), input.items as LinearIssue[]);
  } else if (input.app === 'research' || input.app === 'weather' || input.app === 'video_search') {
    refresh ??= providerView(main, input.app, String(input.query ?? ''), call, openLink);
    refresh(input.updates ?? {});
  }
};
await app.connect();
