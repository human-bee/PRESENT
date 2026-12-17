import { useEffect, useState } from 'react';
import type { SharedRequest } from './request-board';
import { codexThreadLink } from '../../shared/feature-request';
import { describeTarget, reproductionSteps } from '../../shared/dogfood';
import type { FeatureDraft, useFeatureRequests } from './use-feature-requests';

export function FeatureTask({ entry, retests, threads, status, onResult }: {
  status: SharedRequest['status']; entry: FeatureDraft; retests: ReturnType<typeof useFeatureRequests>['retests'];
  threads: ReturnType<typeof useFeatureRequests>['threads'];
  onResult?: (value: FeatureDraft['retest']) => void;
}) {
  const receipt = entry.receipt!;
  const check = threads.checks[entry.id];
  const verified = check?.status === 'verified' && check.threadId === receipt.threadId && check.turnId === receipt.turnId;
  const fix = retests.fixes[entry.id];
  const result = status === 'passed' || status === 'failed' ? status : undefined;
  const [expanded, setExpanded] = useState(retests.readyOnly);
  const [image, setImage] = useState<string>();
  const [error, setError] = useState('');
  const [copy, setCopy] = useState('');
  const load = retests.evidence;
  const trace = entry.trace;
  useEffect(() => {
    if (!expanded || image || !entry.sessionId || !receipt.screenshotAttached) return;
    let current = true;
    void load(entry).then(result => {
      if (!current) return;
      if (result.image) setImage(result.image);
      else setError('The original screenshot is unavailable.');
    }).catch(() => { if (current) setError('The screenshot could not be loaded.'); });
    return () => { current = false; };
  }, [expanded, entry, load, image, receipt.screenshotAttached]);
  async function copyValue(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopy(label + ' copied.');
    } catch { setCopy('Select and copy the text shown here.'); }
  }
  return <article className="feature-task">
    {verified && <a href={codexThreadLink(receipt.threadId)} title={'Open with Codex on the ' + (entry.destination?.host === 'macbook' ? 'MacBook' : 'Mini')}>Open Codex task ↗</a>}
    {entry.destination && <small>Follow-up to “{entry.destination.title}”{(fix || result) && ' · Delivered'}</small>}
    <p>{entry.text}</p>
    <div className="thread-receipt" data-state={check?.status}>
      <div className="request-line">
        <b>{verified ? 'Verified in Codex' : !check ? 'Receipt only' : check.status === 'checking' ? 'Checking Codex…'
          : check.status === 'not_found' ? 'Thread not found' : check.status === 'mismatch' ? 'Receipt mismatch' : 'Couldn’t verify'}</b>
        <button type="button" disabled={check?.status === 'checking'} onClick={() => void threads.verify([entry])}>
          {check ? 'Check again' : 'Verify thread'}</button>
      </div>
      {verified && check.name && <span>{check.name}</span>}
      <small>Thread ID <code>{receipt.threadId}</code></small>
      {check && check.status !== 'checking' && <small role="status">{check.message}</small>}
    </div>
    {!!trace?.discrepancies.length && <p className="feature-mismatch">Reported success differed from the canvas.</p>}
    {fix && onResult && <div className="feature-request-actions retest-actions" role="group" aria-label="Record retest result">
      <small>Retest result</small>
      {(['passed', 'failed'] as const).map(value => <button key={value} type="button" aria-pressed={value === result}
        onClick={() => onResult(value === result ? undefined : { summary: fix.summary, result: value })}>
        {value === 'passed' ? 'Passed' : 'Still broken'}
      </button>)}
    </div>}
    <details open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>{trace ? 'Original command and steps' : 'Request details'}</summary>
      {trace && <>
        <blockquote>{trace.command}</blockquote>
        <ol>{trace.targets.map(id => <li key={id}>{describeTarget(trace, id)}</li>)}</ol>
      </>}
      {image && <img className="feature-capture" src={image} alt="Original canvas screenshot with the reported objects marked"/>}
      {receipt.screenshotAttached && !image && <small>{entry.sessionId ? error || 'Loading screenshot…' : 'The screenshot is in the original Codex task.'}</small>}
      {trace && <>
        <strong>Tool result</strong>
        <p>{trace.tool.message || trace.tool.status}</p>
        <strong>Observed changes</strong>
        <ul>{trace.changes.map((line, index) => <li key={index}>{line}</li>)}</ul>
        {trace.discrepancies.map((line, index) => <p key={index} className="feature-mismatch">{line}</p>)}
        <strong>How to reproduce</strong>
        <ol>{reproductionSteps(trace).map((step, index) => <li key={index}>{step}</li>)}</ol>
        <div className="feature-request-actions">
          <button type="button" onClick={() => void copyValue('Command', trace.command)}>Copy command</button>
          {!!trace.targets.length && <button type="button" className="feature-request-primary" onClick={() => retests.locate(trace)}>Find on canvas</button>}
        </div>
      </>}
      <div className="feature-task-ids">
        {entry.sessionId && <small>Session <code>{entry.sessionId}</code></small>}
        <small>Receipt turn <code>{receipt.turnId}</code></small>
        <small>Request <code>{entry.id}</code></small>
        <button type="button" onClick={() => void copyValue('Task and session', [receipt.threadId, entry.sessionId, entry.id].filter(Boolean).join('\n'))}>Copy IDs</button>
      </div>
      {copy && <small role="status">{copy}</small>}
    </details>
  </article>;
}
