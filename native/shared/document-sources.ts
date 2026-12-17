import type { RoomObject } from './room';

export const MAX_CONTEXT_SOURCE_CHARS = 6000;
export const MAX_SELECTED_DOCUMENT_SOURCES = 4;

export function readDocumentText(object: RoomObject) {
  const state = object.data.state;
  const markdown =
    state && typeof state === 'object' && 'markdown' in state ? state.markdown : undefined;
  return object.data.capability === 'document' && typeof markdown === 'string' ? markdown : '';
}

/** Explicitly selected document content. Room listings carry only titles and positions. */
export function selectedDocumentSources(objects: readonly RoomObject[], selection: readonly string[]) {
  const selected = new Set(selection);
  const documents = objects
    .filter((object) => selected.has(object.id) && readDocumentText(object).trim())
    .slice(0, MAX_SELECTED_DOCUMENT_SOURCES);
  const perDocument = documents.length
    ? Math.min(MAX_CONTEXT_SOURCE_CHARS, Math.floor(12000 / documents.length))
    : 0;
  return documents.map((object) => {
    const markdown = readDocumentText(object);
    return {
      id: object.id,
      title: object.title,
      text: markdown.slice(0, perDocument),
      truncated: markdown.length > perDocument,
    };
  });
}
