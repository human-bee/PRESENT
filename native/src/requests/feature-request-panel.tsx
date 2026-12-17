import { useContext, useEffect, useId, useState, type TouchEvent } from 'react';
import { HTMLContainer, stopEventPropagation, useEditor, useValue } from 'tldraw';
import type { ClassicShape } from '../../shared/classic-shapes';
import { FEATURE_REQUEST_LIMIT, exactThreadId, codexThreadLink } from '../../shared/feature-request';
import { commandReport, describeTarget, reportDetail } from '../../shared/dogfood';
import { roomUrl } from '../identity';
import { Icon } from '../icons';
import { draftPrompt,type FeatureDraft } from './use-feature-requests';
import {workspacePost} from '../workspace-actions';
import { arrangeRequests, foldRequests } from './request-layout';
import { verdicts } from './auto-retest';
import { labels } from './request-piece';
import { isRetest, publicRows, requestRows } from './request-board';
import './requests.css';
import { FeatureTask } from './feature-task';
import { findRequests } from './use-request-threads';
import { matchesRequest, requestTitle } from '../../shared/feature-request';

import { FeatureRequestsContext, type Controls, SavedEditor } from './saved-editor';
export { FeatureRequestsContext } from './saved-editor';

type Board = ClassicShape<'custom'>;

export function FeatureRequestShape({ shape }: { shape: Board }) {
  const controls = useContext(FeatureRequestsContext);
  return <HTMLContainer className="request-board" id={shape.id} data-private="true"
    style={{ width: shape.props.w, height: shape.props.h, pointerEvents: 'all' }}>
    {controls ? <RequestControls {...controls} shape={shape}/> : <strong>Feature requests</strong>}
  </HTMLContainer>;
}

function QueueStatus({entry,roomId,delivered}:{entry:FeatureDraft;roomId:string;delivered:(turnId:string)=>void}){
 const [checking,setChecking]=useState(false);
 const [notice,setNotice]=useState('');
 const check=async()=>{
    const to=entry.destination;
    if(!to?.host||!entry.codexSubmissionId||checking)return;
    setChecking(true);
    try{
      const reply=await workspacePost(roomId,{action:'queueReceipt',host:to.host,threadId:to.threadId,requestId:entry.id,submissionId:entry.codexSubmissionId,text:entry.text,image:entry.preview});
      if(!['delivered','queued'].includes(reply.status)){setNotice(reply.message);return;}
      if(reply.thread?.host!==to.host||reply.thread.id!==to.threadId||reply.submissionId!==entry.codexSubmissionId||reply.screenshotAttached!==!!entry.preview){
        setNotice('The receipt did not match this request. Open the original Codex thread.');return;
      }
      if(reply.status==='delivered'&&reply.turnId)delivered(reply.turnId);
      setNotice(reply.message);
    }finally{setChecking(false);}
 };
 return <div className="thread-receipt">
   <small>Codex Queue · Receipt {entry.codexSubmissionId}</small>
   {entry.codexDeliveryTurnId?<small>Delivery verified{entry.codexScreenshotIncluded?' with screenshot':''}</small>:<>
   <small role="status">{notice||(entry.codexScreenshotIncluded?'Screenshot verified in queue. Delivery pending.':'Delivery pending.')}</small>
   <button type="button" disabled={checking} onClick={()=>void check()}>{checking?'Checking…':'Check delivery'}</button></>}
 </div>;
}

function RequestControls({ shape, roomId, drafts, canSend, viewer }: Controls & { shape: Board }) {
  const editor = useEditor();
  const title = useId();
  const [includeRoom, setIncludeRoom] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const { sending, retests, report, threads } = drafts;
  const { readyOnly, fixes } = retests;
  const [editing, setEditing] = useState<import('./saved-command').SavedRequest>();
  const [expandedId, setExpandedId] = useState<string>();
  const entries = drafts.entries.filter(entry => !entry.boardId || entry.boardId === shape.id || !editor.getShape(entry.boardId));
  const shared = useValue('request records', () => publicRows(editor, shape), [editor, shape]);
  const rows = requestRows(editor, shape, entries, fixes, shared);
  const active = rows.find(row => row.id === drafts.active?.id)?.local;
  const saved = rows.flatMap(row => row.local?.status === 'saved' && row.local.text.trim() ? [row.local] : []);
  const pieces = rows.filter(row => shared.has(row.id) && row.status !== 'discarded' && row.status !== 'open');
  const readyCount = rows.filter(row => row.status === 'ready').length;
  const searching = !readyOnly && !!threads.query.trim();
  const threadId = searching && canSend ? exactThreadId(threads.query) : undefined;
  const resolved = threadId && threads.directCheck?.threadId === threadId ? threads.directCheck : undefined;
  const matches = new Set(findRequests(entries, threads.query, threads.checks).map(entry => entry.id));
  const history = rows.filter(row => readyOnly ? isRetest(row) : searching
    ? matches.has(row.id) || matchesRequest(threads.query, row.id, row.title, row.text, row.fix)
    : row.id !== active?.id);
  const receipts = history.flatMap(row => row.local?.receipt ? [row.local] : []);
  const tab = report !== undefined ? 'report' : readyOnly ? 'ready' : 'all';
  const pending = !!active && sending.includes(active.id);
  const roomLink = includeRoom ? roomUrl(roomId).href : undefined;
  const touch = (event: TouchEvent) => editor.markEventAsHandled(event);
  const interactive = {
    onPointerDown: stopEventPropagation, onPointerUp: stopEventPropagation, onDoubleClick: stopEventPropagation,
    onTouchStart: touch, onTouchEnd: touch, onWheel: stopEventPropagation,
    onKeyDown: stopEventPropagation, onKeyUp: stopEventPropagation,
  };

  useEffect(() => setExpandedId(undefined), [tab, threads.query]);

  useEffect(() => {
    if (!copyStatus) return;
    const timer = setTimeout(() => setCopyStatus(''), 2500);
    return () => clearTimeout(timer);
  }, [copyStatus]);

  const latestPending = [...entries].reverse().find(e => e.approvalPending && e.status === 'queued')?.id;
  useEffect(() => {
    if (!latestPending) return;
    setExpandedId(latestPending);
    const timer = setTimeout(() => {
      const node = document.getElementById(shape.id)?.querySelector<HTMLElement>('[data-request-id="' + latestPending + '"]');
      const list = node?.closest<HTMLElement>('.request-scroll');
      if (node && list) list.scrollTop += (node.getBoundingClientRect().top - list.getBoundingClientRect().top) / editor.getZoomLevel() - 6;
    }, 80);
    return () => clearTimeout(timer);
  }, [latestPending, editor, shape.id]);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus('Request copied.');
    } catch { setCopyStatus('Select the request text to copy it manually.'); }
  }

  return <section aria-labelledby={title} className="request-card" data-spread={!!shape.meta.requestConstellation}>
    <header title="Drag to move">
      <svg className="request-stars" aria-hidden="true" viewBox="0 0 28 24" fill="currentColor">
        <path d="M4 15 12 5 23 10 15 20 4 15" stroke="currentColor" strokeWidth="1.5" opacity=".58" fill="none"/>
        <circle cx="4" cy="15" r="3"/><circle cx="12" cy="5" r="3.5"/><circle cx="23" cy="10" r="3"/><circle cx="15" cy="20" r="2"/>
      </svg>
      <h2 id={title}>Feature requests</h2>
      {!viewer && <button type="button" {...interactive} disabled={pending}
        className="request-primary" onClick={() => drafts.open(undefined, undefined, true)}><Icon name="plus" size={15}/> New draft</button>}
    </header>
    <div className="request-controls" {...interactive}>
      <nav aria-label="Feature requests">
        <button type="button" aria-pressed={tab === 'all'} onClick={drafts.showAll}>Requests</button>
        <button type="button" aria-pressed={tab === 'ready'} onClick={() => { drafts.showAll(); void retests.showReady(false); }}>
          Ready to retest <span>{readyCount}</span>
        </button>
        {canSend && <button type="button" aria-pressed={tab === 'report'} aria-label="Report what just happened"
          onClick={() => void drafts.file({ mode: 'report', scope: 'viewport' })}>Last action</button>}
      </nav>
      {tab === 'all' && <div className="request-search">
        <input type="search" aria-label="Search feature requests" placeholder="Search title, text or thread ID"
          maxLength={200} value={threads.query} onChange={event => threads.setQuery(event.target.value)}/>
        {searching && <button type="button" onClick={() => threads.setQuery('')}>Clear</button>}
      </div>}
      <div className="request-scroll" key={tab + (active?.id ?? '') + searching} data-private="true">
        {report !== undefined ? <CommandReport report={report}/> : <>
          {threadId && <div className="thread-receipt" data-state={resolved?.status}>
            <div><b>Codex thread</b><button type="button" disabled={resolved?.status === 'checking'}
              onClick={() => void threads.resolve(threadId)}>Check in Codex</button></div>
            {resolved?.status === 'verified' && <a href={codexThreadLink(threadId)}>{resolved.name || threadId} ↗</a>}
            {resolved && <small role="status">{resolved.message}</small>}
          </div>}
          {canSend && threads.warning && <small role="status">{threads.warning} <button type="button" onClick={() => void threads.load()}>Refresh</button></small>}
          {readyOnly && retests.status && <small role="status">{retests.status}</small>}
          {readyOnly && !readyCount && !retests.status && <p>No fixes are waiting for a retest.</p>}
          {!readyOnly && (!active || searching) && !history.length && <p>{threadId ? 'No local requests match this thread.' : searching ? 'No matching requests.' : 'No requests yet.'}</p>}
          {!readyOnly && !searching && active && <div className="request-draft">
            <div className="request-line">
              <strong className="request-state" data-status={active.error ? 'needs_attention' : 'open'}>
                {pending ? 'Sending…' : active.error ? 'Needs attention' : 'Open draft'}
              </strong>
              <small>{active.boardId ? 'Shared with room' : 'Only in this browser'}</small>
            </div>
            <textarea aria-label="What should change?" value={active.text} rows={5} maxLength={FEATURE_REQUEST_LIMIT}
              disabled={pending} readOnly={viewer} placeholder="What should change? Include steps to reproduce the problem."
              onChange={event => drafts.change(active.id, { text: event.target.value, error: undefined })}/>
            {active.error && <p className="request-error" role="status">{active.error}</p>}
            {canSend && <div className="request-options">
              <label><input type="checkbox" checked={!!active.preview || !!active.evidence || !!active.trace} disabled={pending || !!active.trace}
                onChange={event => drafts.change(active.id, { evidence: event.target.checked ? { scope: 'viewport' } : undefined,preview:undefined,attachmentId:undefined })}/>
                {active.preview?'Include saved screenshot':'Attach canvas screenshot'}</label>
              <label><input type="checkbox" checked={includeRoom} disabled={pending}
                onChange={event => setIncludeRoom(event.target.checked)}/>Include room link</label>
            </div>}
            <div className="feature-request-actions">
              {canSend && <button type="button" className="request-primary" disabled={!active.text.trim() || pending}
                onClick={() => void drafts.sendEntries([active], includeRoom)}>
                {pending ? 'Sending…' : active.error ? 'Retry send' : 'Send to Codex'}</button>}
              {!viewer && <button type="button" disabled={!active.text.trim() || pending} onClick={() => { drafts.save(active.id); setExpandedId(active.id); }}>Save draft</button>}
              <button type="button" disabled={!active.text.trim()} onClick={() => void copy(draftPrompt(active, roomLink))}>Copy request</button>
              {!viewer && <button type="button" className="request-discard" disabled={pending} onClick={() => drafts.discard(active.id)}>Discard</button>}
            </div>
          </div>}
          {!readyOnly && history.length > 0 && <div className="request-line request-history-title">
            <strong>{history.length} {searching ? history.length === 1 ? 'match' : 'matches' : history.length === 1 ? 'request' : 'requests'}</strong>
            {!viewer && !searching && pieces.length > 0 && <button type="button" className="request-spread"
              title="Arrange linked request cards on the canvas"
              onClick={() => arrangeRequests(editor, shape, pieces.map(row => row.id), true)}>
              <Icon name="rooms" size={14}/>{shape.meta.requestConstellation ? 'Gather' : 'Constellation'}
            </button>}
            {!viewer && !searching && shape.meta.requestConstellation === true &&
              <button type="button" title="Fold linked cards into the board" onClick={() => foldRequests(editor, shape)}>Fold</button>}
            {canSend && receipts.length > 1 && <button type="button"
              disabled={receipts.some(entry => threads.checks[entry.id]?.status === 'checking')}
              onClick={() => void threads.verify(receipts)}>Verify {searching ? 'matches' : 'threads'}</button>}
            {!searching && canSend && saved.length > 1 && <button type="button" disabled={!!editing || saved.some(entry => sending.includes(entry.id))}
              onClick={() => void drafts.sendEntries(saved, includeRoom)}>Send {saved.length} saved</button>}
          </div>}
          {history.map((row, index) => {
            const entry = row.local;
            const editable = drafts.savedRequests.lookup(shape.id, row.id);
            const replay = row.status === 'ready' && entry ? retests.replays[entry.id] : undefined;
            const expanded = expandedId === undefined ? history.length === 1 || (readyOnly && index === 0) : expandedId === row.id;
            const status = sending.includes(row.id) ? 'Sending…' : row.approvalPending ? 'Held for review' : entry?.codexDeliveryTurnId?'Delivered in Codex':entry?.codexSubmissionId ? 'Queued in Codex' : labels[row.status];
            if (row.status === 'discarded') return <div key={row.id} className="request-removed">{status}</div>;
            return <article key={row.id} className="request-row" data-request-id={row.id} data-status={row.status} data-expanded={expanded}>
              <button type="button" className="request-summary" aria-expanded={expanded}
                onClick={() => { if (!expanded) drafts.savedRequests.remember(shape.id,row.id); setExpandedId(expanded ? '' : row.id); }}>
                <strong className="request-state">{status}</strong>
                <span className="request-headline">{row.title || requestTitle(row.text)}</span>
                <span className="request-expand">{expanded ? 'Less' : 'Show full request'}</span>
              </button>
              {row.fix && <p className="feature-fix">{row.fix}</p>}
              {row.status === 'ready' && row.check && <div className="auto-retest" data-result={row.check}>
                <span>Auto-check · <b>{verdicts[row.check]}</b></span>
                {expanded && replay?.verdict === row.check && <>
                  <small>{replay.detail}</small>
                  {replay.images && <div>{replay.images.map((src, index) => <figure key={index}>
                    <img src={src} alt={index ? 'After replay' : 'Before replay'}/>
                    <figcaption>{index ? 'After replay' : 'Before replay'}</figcaption>
                  </figure>)}</div>}
                </>}
              </div>}
              {expanded && <div className="request-detail">
                {entry?.receipt ? <FeatureTask entry={entry} retests={retests} threads={threads} status={row.status}
                  onResult={canSend && row.fix === fixes[row.id]?.summary ? retest => drafts.change(entry.id, { retest }) : undefined}/> : <>
                  {entry?.destination && <div className="thread-receipt"><span>Destination · {entry.destination.title}</span>
                    {entry.approvalPending && <small>Waiting for your approval to send</small>}
                    <small>{entry.destination.host === 'macbook' ? 'MacBook' : entry.destination.host === 'mini' ? 'Mini' : 'Codex'} · <code>{codexThreadLink(entry.destination.threadId)}</code></small></div>}
                  {entry?.codexSubmissionId && !viewer && <QueueStatus entry={entry} roomId={roomId} delivered={turnId=>drafts.change(entry.id,{codexDeliveryTurnId:turnId})}/>}
                  {entry?.preview && !viewer && <>{!entry.codexSubmissionId&&<small>Screenshot saved on this device</small>}<img className="feature-capture" src={entry.preview} alt="Saved screenshot for this request"/></>}
                  {editing?.id === row.id ? <SavedEditor draft={editing} close={() => setEditing(undefined)}/> : <p>{row.text}</p>}
                  {entry?.error && <p className="request-error" role="status">{entry.error}</p>}
                </>}
                {row.text && editing?.id !== row.id && <div className="feature-request-actions">
                  {editable && <button type="button" disabled={!!editing || sending.includes(row.id)}
                    onClick={() => { drafts.savedRequests.remember(shape.id,row.id); setEditing(editable); }}>Edit draft</button>}
                  {(entry?.status === 'saved' || entry?.approvalPending) && !viewer && <>
                    {canSend && <button type="button" className="request-primary" disabled={sending.includes(entry.id)}
                      onClick={() => void drafts.sendEntries([entry], includeRoom)}>{entry.error ? 'Retry send' : 'Send to Codex'}</button>}
                    {!entry.approvalPending && <button type="button" disabled={pending || sending.includes(entry.id)} onClick={() => drafts.open(entry.id)}>Resume</button>}
                    <button type="button" disabled={sending.includes(entry.id)} onClick={() => drafts.discard(entry.id)}>Discard</button>
                  </>}
                  <button type="button" onClick={() => void copy(entry?.trace ? entry.text : row.text)}>Copy full text</button>
                  {!entry && !editable && <small>Shared · Read only</small>}
                </div>}
              </div>}
            </article>;
          })}
        </>}
      </div>
      {copyStatus && <small className="request-copy" role="status">{copyStatus}</small>}
    </div>
  </section>;
}

function CommandReport({ report }: { report: NonNullable<Controls['drafts']['report']> | null }) {
  const result = report && commandReport(report.trace);
  return <>
    <strong>Last voice command</strong>
    <small className="request-private">Only in this tab · Nothing sent to Codex</small>
      {report && result ? <article className="feature-task command-report">
        <blockquote>{result.command}</blockquote>
        {result.targets.length > 0 && <details>
          <summary>Canvas targets ({result.targets.length})</summary>
          <ol>{result.targets.map(id => <li key={id}>{describeTarget(report.trace, id)}</li>)}</ol>
        </details>}
        <strong>What changed</strong>
        <ul>{result.changes.map((change, index) => <li key={index}>{reportDetail(report.trace, change)}</li>)}</ul>
        {result.errors.length > 0 && <><strong>Errors</strong>
          {result.errors.map((error, index) => <p key={index} className="feature-mismatch">{error}</p>)}</>}
        {result.discrepancies.length > 0 && <><strong>Discrepancies</strong>
          {result.discrepancies.map((issue, index) => <p key={index} className="feature-mismatch">{reportDetail(report.trace, issue)}</p>)}</>}
        {!result.errors.length && !result.discrepancies.length && <p>No errors or discrepancies recorded.</p>}
        {report.image ? <img className="feature-capture" src={report.image} alt="Canvas when the command ran"/> :
          <small>The original screenshot is unavailable.</small>}
        <small>Session <code>{result.sessionId}</code></small>
      </article> : <p>No previous voice command is available in this room and tab.</p>}
  </>;
}
