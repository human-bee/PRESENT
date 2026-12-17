import { createContext, useContext, useState } from 'react';
import { stopEventPropagation } from 'tldraw';
import { FEATURE_REQUEST_LIMIT } from '../../shared/feature-request';
import type { useFeatureRequests } from './use-feature-requests';
import type { SavedRequest } from './saved-command';

export type Controls = {
  roomId: string;
  drafts: ReturnType<typeof useFeatureRequests>;
  canSend: boolean;
  viewer: boolean;
};
export const FeatureRequestsContext = createContext<Controls | null>(null);
export function SavedEditor({ draft, close }: { draft: SavedRequest; close: () => void }) {
  const controls = useContext(FeatureRequestsContext);
  const [text, setText] = useState(draft.text);
  const [error, setError] = useState('');
  return (
    <div
      className="request-draft"
      onPointerDown={stopEventPropagation}
      onPointerUp={stopEventPropagation}
      onDoubleClick={stopEventPropagation}
      onWheel={stopEventPropagation}
      onKeyDown={stopEventPropagation}
      onKeyUp={stopEventPropagation}
    >
      <textarea
        autoFocus
        aria-label="Edit saved request"
        value={text}
        maxLength={FEATURE_REQUEST_LIMIT}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="feature-request-actions">
        <button
          type="button"
          className="request-primary"
          disabled={!text.trim()}
          onClick={() => {
            try {
              if (controls?.drafts.savedRequests.edit(draft, text)) close();
              else setError('This draft changed or is locked. Cancel and reopen to review the latest version.');
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Could not save this edit.');
            }
          }}
        >
          Save changes
        </button>
        <button type="button" onClick={close}>
          Cancel
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
