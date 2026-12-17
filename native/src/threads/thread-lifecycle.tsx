import { useEffect, useState } from 'react';
import type { ThreadEntry, WorkspaceReply } from '../../shared/codex-workspace';
import { workspacePost } from '../workspace-actions';

type Host = ThreadEntry['host'];
export function NewThread({ roomId, onStart }: { roomId: string; onStart: (input: object) => void }) {
  const [show, setShow] = useState(false);
  const [host, setHost] = useState<Host | ''>('');
  const [projects, setProjects] = useState<WorkspaceReply>();
  const [choice, setChoice] = useState('');
  const [title, setTitle] = useState('');
  useEffect(() => {
    if (!show) return;
    let stale = false;
    workspacePost(roomId, { action: 'projects', host: host || undefined }).then((r) => {
      if (!stale) setProjects(r);
    });
    return () => {
      stale = true;
    };
  }, [show, roomId, host]);
  if (!show)
    return (
      <button type="button" onClick={() => setShow(true)}>
        + New thread
      </button>
    );
  return (
    <section className="desk-target">
      <strong>New Codex thread</strong>
      <input
        aria-label="Thread name"
        value={title}
        placeholder="Thread name (optional)"
        maxLength={100}
        onChange={(e) => setTitle(e.target.value)}
      />
      <div>
        <select
          aria-label="Start on host"
          value={host}
          onChange={(e) => {
            setHost(e.target.value as Host | '');
            setProjects(undefined);
            setChoice('');
          }}
        >
          <option value="">
            Default{projects?.defaultHost ? (projects.defaultHost === 'mini' ? ' · Mac Mini' : ' · MacBook') : ''}
          </option>
          <option value="macbook">MacBook</option>
          <option value="mini">Mac Mini</option>
        </select>
        <select aria-label="Start in project" value={choice} onChange={(e) => setChoice(e.target.value)}>
          <option value="">Default · PRESENT</option>
          <option value="none">No project</option>
          {projects?.projects?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <small>
        {!projects
          ? 'Checking projects…'
          : projects.status !== 'connected'
            ? projects.message
            : choice === 'none'
              ? 'Unassigned thread using the authorized PRESENT folder.'
              : 'Only authorized projects on this host are listed.'}
      </small>
      <div>
        <button
          type="button"
          className="primary"
          onClick={() => {
            onStart({
              action: 'start',
              requestId: crypto.randomUUID(),
              host: host || undefined,
              projectId: choice === 'none' ? null : choice || undefined,
              title: title.trim() || undefined,
            });
            setShow(false);
            setTitle('');
          }}
        >
          Start thread
        </button>
        <button type="button" onClick={() => setShow(false)}>
          Cancel
        </button>
      </div>
    </section>
  );
}
