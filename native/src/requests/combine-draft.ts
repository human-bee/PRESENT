// Manual Combine is a local edit. Keep prose intact and honor explicit template
// fields. Never infer an instruction from text in a message or on the canvas.
const sections = ['Observations', 'Expected behavior', 'Requested changes', 'Sources'];
export const initialDraft = sections.join('\n\n');

export function combineDraft(previous: string, notes: string[]) {
  const entries = new Map(sections.map((name) => [name, new Set<string>()]));
  for (const note of notes) {
    let section = sections[0];
    let block: string[] = [];
    const flush = () => {
      const text = block.join('\n').trim();
      if (text && !previous.includes(text)) entries.get(section)!.add(text);
      block = [];
    };
    for (const line of note.replaceAll('\r\n', '\n').split('\n')) {
      if (sections.includes(line.trim())) {
        flush();
        section = line.trim();
      } else block.push(line);
    }
    flush();
  }
  const lines = previous.split('\n');
  const inserted = new Set<string>();
  const result = lines.flatMap((line) => {
    const section = line.trim(),
      values = entries.get(section);
    if (!values?.size || inserted.has(section)) return [line];
    inserted.add(section);
    return [line, ...values];
  });
  for (const [section, values] of entries) {
    if (values.size && !inserted.has(section)) result.push('', section, ...values);
  }
  return result.join('\n');
}
