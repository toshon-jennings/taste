#!/usr/bin/env node
/**
 * Signal capture. One script, dispatching on hook_event_name, because every
 * event does the same thing: write one line to the local signal log.
 *
 * What counts as a signal:
 *   UserPromptSubmit   what you asked for, in your words — the strongest source
 *                      of stated preference ("stop using barrel files"). Also
 *                      when we check whether you rewrote anything Claude wrote.
 *   PostToolUse        an edit that survived: which file, which extension, and
 *                      a short shape of the change. Also snapshots the result.
 *   PermissionDenied   a tool call you refused — a negative signal
 *   Stop               turn boundary, and the nudge to distill once evidence piles up
 *   SessionStart       catches revisions made between sessions
 *
 * Nothing is sent anywhere. Nothing is inferred here. This file only records;
 * turning records into rules is a separate, reviewable step (/taste-learn).
 */
import { readFileSync } from 'node:fs';
import {
  captureDenied,
  captureEdit,
  capturePrompt,
  captureSessionStart,
  captureTurnEnd,
} from '../src/capture.mjs';

const read = () => {
  try {
    return JSON.parse(readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
};

const emit = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

function run() {
  const event = read();
  const root = event.cwd || process.env.CLAUDE_PROJECT_DIR;

  switch (event.hook_event_name) {
    case 'SessionStart':
      captureSessionStart({ session: event.session_id }, root);
      return;
    case 'UserPromptSubmit': {
      capturePrompt({ session: event.session_id, prompt: event.prompt }, root);
      return;
    }
    case 'PostToolUse': {
      const file = event.tool_input?.file_path ?? event.tool_input?.notebook_path;
      captureEdit({
        session: event.session_id,
        tool: event.tool_name,
        file,
        addedText: event.tool_input?.new_string ?? event.tool_input?.content,
        removedText: event.tool_input?.old_string,
      }, root);
      return;
    }
    case 'PermissionDenied': {
      captureDenied({ session: event.session_id, tool: event.tool_name, input: event.tool_input }, root);
      return;
    }
    case 'Stop': {
      const message = captureTurnEnd({ session: event.session_id }, root);
      if (message) emit({ systemMessage: message, suppressOutput: true });
      return;
    }
    default:
  }
}

try {
  run();
} catch {
  // A learning system must never be able to break the session it learns from.
}
process.exit(0);
