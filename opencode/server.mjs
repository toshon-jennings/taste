import { contextBlock } from '../src/cli.mjs';
import {
  captureDenied,
  captureEdit,
  capturePrompt,
  captureSessionStart,
  captureTurnEnd,
} from '../src/capture.mjs';

const safe = (fn) => async (...args) => {
  try {
    return await fn(...args);
  } catch {
    // Taste must never be able to break the session it learns from.
  }
};

export default async function TastePlugin({ client, directory, worktree }) {
  const root = worktree || directory;
  const permissions = new Map();

  return {
    'chat.message': safe(async (input, output) => {
      const prompt = output.parts
        .filter((part) => part.type === 'text' && !part.synthetic)
        .map((part) => part.text)
        .join('\n');
      capturePrompt({ session: input.sessionID, prompt }, root);
    }),

    'tool.execute.after': safe(async (input, output) => {
      if (input.tool === 'edit') {
        captureEdit({
          session: input.sessionID,
          tool: input.tool,
          file: input.args.filePath,
          addedText: input.args.newString,
          removedText: input.args.oldString,
        }, root);
        return;
      }

      if (input.tool === 'write') {
        captureEdit({
          session: input.sessionID,
          tool: input.tool,
          file: input.args.filePath,
          addedText: input.args.content,
        }, root);
        return;
      }

      if (input.tool !== 'apply_patch' || !Array.isArray(output.metadata?.files)) return;
      for (const file of output.metadata.files) {
        captureEdit({
          session: input.sessionID,
          tool: input.tool,
          file: file.movePath || file.filePath,
          additions: file.additions,
          deletions: file.deletions,
        }, root);
      }
    }),

    'experimental.chat.system.transform': safe(async (_input, output) => {
      const context = contextBlock({ root, max: 4000 });
      if (context) output.system.push(context);
    }),

    event: safe(async ({ event }) => {
      const properties = event.properties ?? {};

      if (event.type === 'session.created') {
        captureSessionStart({ session: properties.info?.id }, root);
        return;
      }

      if (event.type === 'permission.asked') {
        permissions.set(properties.id, properties);
        return;
      }

      if (event.type === 'permission.replied') {
        const requestID = properties.requestID ?? properties.permissionID;
        const request = permissions.get(requestID);
        permissions.delete(requestID);
        const reply = properties.reply ?? properties.response;
        if (reply !== 'reject' || !request) return;
        captureDenied({
          session: properties.sessionID,
          tool: request.permission,
          input: { patterns: request.patterns, metadata: request.metadata },
        }, root);
        return;
      }

      if (event.type !== 'session.idle') return;
      const message = captureTurnEnd({ session: properties.sessionID }, root);
      if (!message) return;
      await client.tui?.showToast?.({ title: 'Taste', message, variant: 'info' });
    }),
  };
}
