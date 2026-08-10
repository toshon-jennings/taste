import { basename, extname } from 'node:path';
import { resolveLearning } from './settings.mjs';
import { append, unprocessed } from './signals.mjs';
import { detect, track } from './watch.mjs';

const NUDGE_AT = 25;

const enabled = (root) => resolveLearning(root).enabled;

export function captureSessionStart({ session }, root) {
  if (!enabled(root)) return;
  captureRevisions(session, root);
}

export function capturePrompt({ session, prompt }, root) {
  if (!enabled(root)) return;
  captureRevisions(session, root);
  const summary = String(prompt ?? '').trim();
  if (summary.length < 8) return;
  append({ kind: 'prompt', session, summary: summary.slice(0, 2000) }, root);
}

export function captureEdit(
  { session, tool, file, addedText = '', removedText = '', additions, deletions },
  root,
) {
  if (!enabled(root) || !file) return;
  const added = additions ?? String(addedText).split('\n').length;
  const removed = deletions ?? (removedText ? String(removedText).split('\n').length : 0);
  const shape = {
    file: basename(file),
    dir: file.replace(/\/[^/]*$/, ''),
    ext: extname(file) || 'none',
    lines: `+${added}${removed ? `/-${removed}` : ''}`,
  };
  append({ kind: 'edit', session, tool, ...shape, summary: `${shape.file} ${shape.lines}` }, root);
  track(file, root);
}

export function captureDenied({ session, tool, input }, root) {
  if (!enabled(root)) return;
  append({
    kind: 'denied',
    session,
    tool,
    summary: `${tool}: ${JSON.stringify(input ?? {}).slice(0, 300)}`,
  }, root);
}

export function captureTurnEnd({ session }, root) {
  if (!enabled(root)) return;
  append({ kind: 'turn-end', session, summary: '' }, root);
  const pending = unprocessed(root).length;
  if (pending < NUDGE_AT || pending % NUDGE_AT >= 3) return;
  return `taste: ${pending} unprocessed signals. Run /taste-learn to turn them into reviewable preferences.`;
}

function captureRevisions(session, root) {
  for (const revision of detect(root)) append({ session, ...revision }, root);
}
