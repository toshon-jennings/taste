import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import TastePlugin from '../opencode/server.mjs';
import { contextBlock } from '../src/cli.mjs';
import { HALF_LIFE_DAYS, INJECT_FLOOR, confidence, decay, observe } from '../src/confidence.mjs';
import { changedRegion } from '../src/diff.mjs';
import { projectRoot } from '../src/paths.mjs';
import { append, cursor, readAll, setCursor, unprocessed } from '../src/signals.mjs';
import { detect, isTrackable, orphans, track, tracked } from '../src/watch.mjs';
import { merge, parse, serialize, slug, upsert, write } from '../src/store.mjs';

let passed = 0;
const tests = [];
const test = (name, fn) => {
  tests.push({ name, fn });
};

const DAY = 86_400_000;
const NOW = Date.parse('2026-07-28T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

// ---------------------------------------------------------------- confidence

test('a brand-new observation is not yet believed', () => {
  const e = observe({ confirms: 0, contradicts: 0 }, 'confirm', { now: NOW });
  assert.equal(confidence(e, NOW).toFixed(2), '0.50');
  assert.ok(confidence(e, NOW) < 0.51, 'one sighting must stay below the injection floor');
});

test('repeated confirmations raise confidence monotonically', () => {
  let e = { confirms: 0, contradicts: 0 };
  let prev = 0;
  for (let i = 0; i < 8; i++) {
    e = observe(e, 'confirm', { now: NOW });
    const c = confidence(e, NOW);
    assert.ok(c > prev, `step ${i} did not increase`);
    prev = c;
  }
  assert.ok(prev > 0.7 && prev < 1, `8 confirmations should be confident but not certain, got ${prev}`);
});

test('one or two sightings stay below the injection floor, three clears it', () => {
  let e = { confirms: 0, contradicts: 0 };
  const at = [];
  for (let i = 0; i < 3; i++) {
    e = observe(e, 'confirm', { now: NOW });
    at.push(confidence(e, NOW));
  }
  assert.ok(at[0] < INJECT_FLOOR, `one sighting reached the model at ${at[0]}`);
  assert.ok(at[1] < INJECT_FLOOR, `two sightings reached the model at ${at[1]}`);
  assert.ok(at[2] >= INJECT_FLOOR, `three sightings did not reach the model at ${at[2]}`);
});

test('a stated preference clears the floor on its own', () => {
  const e = observe({ confirms: 0, contradicts: 0 }, 'confirm', { weight: 3, now: NOW });
  assert.ok(confidence(e, NOW) >= INJECT_FLOOR);
});

test('a contradiction pulls confidence back down', () => {
  let e = { confirms: 0, contradicts: 0 };
  for (let i = 0; i < 5; i++) e = observe(e, 'confirm', { now: NOW });
  const before = confidence(e, NOW);
  const after = confidence(observe(e, 'contradict', { now: NOW }), NOW);
  assert.ok(after < before, 'contradiction must lower confidence');
});

test('evidence decays with the stated half-life', () => {
  assert.equal(decay(HALF_LIFE_DAYS * DAY).toFixed(6), '0.500000');
  const e = { confirms: 10, contradicts: 0, last: iso(NOW - HALF_LIFE_DAYS * DAY) };
  const fresh = { confirms: 10, contradicts: 0, last: iso(NOW) };
  assert.ok(confidence(e, NOW) < confidence(fresh, NOW), 'stale evidence must count for less');
});

test('decayed running totals match replaying the event list', () => {
  // Incremental decay-then-add is the cheap form of summing lambda^age per event.
  let incremental = { confirms: 0, contradicts: 0 };
  const times = [NOW - 200 * DAY, NOW - 120 * DAY, NOW - 30 * DAY];
  for (const t of times) incremental = observe(incremental, 'confirm', { now: t });
  const replayed = times.reduce((sum, t) => sum + decay(NOW - t), 0);
  const incrementalAtNow = incremental.confirms * decay(NOW - Date.parse(incremental.last));
  assert.ok(Math.abs(replayed - incrementalAtNow) < 0.01, `${replayed} vs ${incrementalAtNow}`);
});

// --------------------------------------------------------------------- store

test('parse and serialize round-trip', () => {
  const data = { package: 'typescript', entries: [] };
  upsert(data, 'Prefer type aliases over interfaces', 'confirm', { note: 'seen in api/', source: 'edit', now: NOW });
  upsert(data, 'Never use default exports', 'confirm', { source: 'stated', now: NOW });
  const round = parse(serialize(data));
  assert.equal(round.package, 'typescript');
  assert.equal(round.entries.length, 2);
  const e = round.entries.find((x) => x.id === slug('Never use default exports'));
  assert.equal(e.rule, 'Never use default exports');
  assert.deepEqual(e.sources, ['stated']);
  assert.equal(e.confirms, 1);
});

test('upsert matches an existing rule instead of duplicating it', () => {
  const data = { package: 'cli', entries: [] };
  upsert(data, 'Prefer flags over positional args', 'confirm', { now: NOW });
  const { isNew } = upsert(data, 'prefer flags over positional args', 'confirm', { now: NOW });
  assert.equal(isNew, false);
  assert.equal(data.entries.length, 1);
  assert.equal(data.entries[0].confirms, 2);
});

test('entries serialize highest-confidence first', () => {
  const data = { package: 'x', entries: [] };
  upsert(data, 'Weak rule', 'confirm', { now: NOW });
  for (let i = 0; i < 5; i++) upsert(data, 'Strong rule', 'confirm', { now: NOW });
  const order = parse(serialize(data)).entries.map((e) => e.rule);
  assert.deepEqual(order, ['Strong rule', 'Weak rule']);
});

test('malformed metadata survives parsing and is flagged', () => {
  const text = '## Some rule\n<!-- taste {not json} -->\n';
  const e = parse(text).entries[0];
  assert.equal(e.rule, 'Some rule');
  assert.ok(e._malformed, 'lint needs to see that the metadata was unreadable');
});

test('a hand-written heading with no metadata still parses', () => {
  const e = parse('# notes\n\n## Keep functions under 40 lines\n\nBecause reviews.\n').entries[0];
  assert.equal(e.id, 'keep-functions-under-40-lines');
  assert.equal(e.confirms, 0);
  assert.equal(e.note, 'Because reviews.');
});

test('merge unions by id without inflating evidence', () => {
  const a = { package: 'p', entries: [] };
  upsert(a, 'Shared rule', 'confirm', { now: NOW });
  upsert(a, 'Shared rule', 'confirm', { now: NOW });
  upsert(a, 'Only local', 'confirm', { now: NOW });
  const b = { package: 'p', entries: [] };
  upsert(b, 'Shared rule', 'confirm', { now: NOW });
  upsert(b, 'Only remote', 'confirm', { now: NOW });

  const { data, added, updated } = merge(a, b);
  assert.equal(added, 1, 'one genuinely new rule');
  assert.equal(updated, 1, 'one rule known on both sides');
  assert.equal(data.entries.length, 3);
  const shared = data.entries.find((e) => e.id === slug('Shared rule'));
  assert.equal(shared.confirms, 2, 'max, not sum — a round trip must not manufacture confidence');
});

test('merging the same package twice is idempotent', () => {
  const a = { package: 'p', entries: [] };
  upsert(a, 'Stable rule', 'confirm', { now: NOW });
  const once = merge({ package: 'p', entries: [] }, a).data;
  const twice = merge(once, a).data;
  assert.equal(twice.entries.length, 1);
  assert.equal(twice.entries[0].confirms, once.entries[0].confirms);
});

test('slug is stable and bounded', () => {
  assert.equal(slug('Prefer `type` over interface!'), 'prefer-type-over-interface');
  assert.ok(slug('x'.repeat(200)).length <= 60);
  assert.equal(slug('!!!'), 'entry');
});

// -------------------------------------------------------------------- paths

test('an unmarked directory resolves to itself, not to an ancestor', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taste-'));
  try {
    delete process.env.CLAUDE_PROJECT_DIR;
    assert.equal(projectRoot(dir), resolve(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLAUDE_PROJECT_DIR wins when Claude Code sets it', () => {
  process.env.CLAUDE_PROJECT_DIR = '/somewhere/else';
  try {
    assert.equal(projectRoot('/tmp'), '/somewhere/else');
  } finally {
    delete process.env.CLAUDE_PROJECT_DIR;
  }
});

// ---------------------------------------------------------------- diff/watch

test('changedRegion isolates a single localized edit', () => {
  const before = ['a', 'b', 'OLD', 'd', 'e'];
  const after = ['a', 'b', 'NEW', 'd', 'e'];
  const r = changedRegion(before, after);
  assert.equal(r.line, 3);
  assert.deepEqual(r.removed, ['OLD']);
  assert.deepEqual(r.added, ['NEW']);
});

test('changedRegion handles pure insertion and pure deletion', () => {
  const ins = changedRegion(['a', 'c'], ['a', 'b', 'c']);
  assert.deepEqual(ins.removed, []);
  assert.deepEqual(ins.added, ['b']);
  const del = changedRegion(['a', 'b', 'c'], ['a', 'c']);
  assert.deepEqual(del.removed, ['b']);
  assert.deepEqual(del.added, []);
});

test('identical content yields an empty region', () => {
  const r = changedRegion(['a', 'b'], ['a', 'b']);
  assert.deepEqual(r.removed, []);
  assert.deepEqual(r.added, []);
});

const sandbox = (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'taste-w-'));
  mkdirSync(join(dir, '.claude'), { recursive: true });
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const asyncSandbox = async (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'taste-a-'));
  mkdirSync(join(dir, '.claude'), { recursive: true });
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('a hand edit after Claude writes is detected once, with the diff', () => {
  sandbox((dir) => {
    const file = join(dir, 'parser.ts');
    writeFileSync(file, 'const a = 1;\nconst b = 2;\n');
    track(file, dir);

    assert.deepEqual(detect(dir), [], 'nothing changed yet');

    writeFileSync(file, 'const a = 1;\nconst renamed = 2;\n');
    const found = detect(dir);
    assert.equal(found.length, 1);
    assert.equal(found[0].kind, 'revision');
    assert.equal(found[0].file, 'parser.ts');
    assert.deepEqual(found[0].removed, ['const b = 2;']);
    assert.deepEqual(found[0].added, ['const renamed = 2;']);

    assert.deepEqual(detect(dir), [], 'the same revision must not be reported twice');
  });
});

test("Claude's own later edit is not mistaken for a human revision", () => {
  sandbox((dir) => {
    const file = join(dir, 'x.ts');
    writeFileSync(file, 'one\n');
    track(file, dir);
    // Claude edits again: the write is followed by a re-track, as the hook does.
    writeFileSync(file, 'one\ntwo\n');
    track(file, dir);
    assert.deepEqual(detect(dir), [], 'a tracked write must never look like a correction');
  });
});

test('secrets and oversized files are never snapshotted', () => {
  sandbox((dir) => {
    const env = join(dir, '.env');
    writeFileSync(env, 'API_KEY=sk-live-real\n');
    assert.equal(isTrackable(env), false);
    assert.equal(track(env, dir), false);

    const big = join(dir, 'big.json');
    writeFileSync(big, 'x'.repeat(300 * 1024));
    assert.equal(isTrackable(big), false);

    const ok = join(dir, 'fine.ts');
    writeFileSync(ok, 'ok\n');
    assert.equal(track(ok, dir), true);
  });
});

test('a deleted file is untracked instead of crashing detection', () => {
  sandbox((dir) => {
    const file = join(dir, 'gone.ts');
    writeFileSync(file, 'bye\n');
    track(file, dir);
    rmSync(file);
    assert.deepEqual(detect(dir), []);
    assert.equal(tracked(dir), 0);
  });
});

test('tracking stays bounded and leaves no orphan snapshots', () => {
  sandbox((dir) => {
    for (let i = 0; i < 60; i++) {
      const f = join(dir, `f${i}.ts`);
      writeFileSync(f, `line ${i}\n`);
      track(f, dir);
    }
    assert.equal(tracked(dir), 50, 'oldest entries must be evicted');
    assert.equal(orphans(dir), 0, 'evicted entries must not leave snapshot files behind');
  });
});

// --------------------------------------------------------------- OpenCode

test('OpenCode adapter captures signals, injects taste, and nudges without host-specific storage', () =>
  asyncSandbox(async (dir) => {
    const toasts = [];
    const hooks = await TastePlugin({
      client: { tui: { showToast: async (input) => toasts.push(input) } },
      directory: dir,
      worktree: dir,
    });
    const file = join(dir, 'parser.ts');

    await hooks['chat.message'](
      { sessionID: 'ses_open' },
      { parts: [{ type: 'text', text: 'Always prefer guard clauses', synthetic: false }] },
    );

    writeFileSync(file, 'if (!input) return [];\n');
    await hooks['tool.execute.after'](
      { tool: 'write', sessionID: 'ses_open', args: { filePath: file, content: 'if (!input) return [];\n' } },
      { metadata: {} },
    );
    writeFileSync(file, 'if (!value) return [];\n');
    await hooks['chat.message'](
      { sessionID: 'ses_open' },
      { parts: [{ type: 'text', text: 'Continue with the parser', synthetic: false }] },
    );

    const second = join(dir, 'lexer.ts');
    writeFileSync(second, 'export const lex = () => [];\n');
    await hooks['tool.execute.after'](
      { tool: 'apply_patch', sessionID: 'ses_open', args: { patchText: 'patch' } },
      {
        metadata: {
          files: [{ filePath: second, additions: 1, deletions: 0 }],
        },
      },
    );

    await hooks.event({
      event: {
        type: 'permission.asked',
        properties: {
          id: 'per_open',
          sessionID: 'ses_open',
          permission: 'bash',
          patterns: ['git push'],
          metadata: {},
        },
      },
    });
    await hooks.event({
      event: {
        type: 'permission.replied',
        properties: { requestID: 'per_open', sessionID: 'ses_open', reply: 'reject' },
      },
    });

    const data = { package: 'typescript', entries: [] };
    upsert(data, 'Prefer guard clauses', 'confirm', { source: 'stated', weight: 3 });
    write('project', 'typescript', data, dir);
    const system = [];
    await hooks['experimental.chat.system.transform']({}, { system });

    while (unprocessed(dir).length < 24) append({ kind: 'edit', session: 'ses_open', summary: 'fixture' }, dir);
    await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'ses_open' } } });

    const signals = readAll(dir);
    assert.ok(signals.some((signal) => signal.kind === 'prompt'));
    assert.ok(signals.some((signal) => signal.kind === 'revision' && signal.file === 'parser.ts'));
    assert.ok(signals.some((signal) => signal.kind === 'edit' && signal.file === 'lexer.ts'));
    assert.ok(signals.some((signal) => signal.kind === 'denied' && signal.tool === 'bash'));
    assert.equal(signals.at(-1).kind, 'turn-end');
    assert.ok(system.some((entry) => entry.includes('Prefer guard clauses')));
    assert.ok(contextBlock({ root: dir }).includes('Prefer guard clauses'));
    assert.equal(toasts.length, 1);
    assert.match(toasts[0].message, /25 unprocessed signals/);
  }));

test('signal batches read and consume only the next unprocessed records', () =>
  asyncSandbox(async (dir) => {
    for (let i = 0; i < 5; i++) append({ kind: 'prompt', session: 'ses_batch', summary: `signal ${i}` }, dir);
    setCursor(1, dir);

    const next = execFileSync(process.execPath, [resolve('bin/taste.mjs'), 'signals', '--next', '2', '--json'], {
      cwd: dir,
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(next.map((signal) => signal.summary), ['signal 1', 'signal 2']);

    execFileSync(process.execPath, [resolve('bin/taste.mjs'), 'signals', '--consume', '2'], { cwd: dir });
    assert.equal(cursor(dir), 3);
    assert.equal(unprocessed(dir).length, 2);
  }));

test('Claude hook still delegates prompt capture to the shared adapter', () =>
  asyncSandbox(async (dir) => {
    execFileSync(process.execPath, [resolve('hooks/capture.mjs')], {
      cwd: dir,
      input: JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        cwd: dir,
        session_id: 'ses_claude',
        prompt: 'Always prefer early returns',
      }),
    });
    const signals = readAll(dir);
    assert.equal(signals.length, 1);
    assert.equal(signals[0].kind, 'prompt');
    assert.equal(signals[0].session, 'ses_claude');
  }));

for (const { name, fn } of tests) {
  try {
    await fn();
    passed++;
  } catch (e) {
    console.error(`FAIL  ${name}\n      ${e.message}`);
    process.exitCode = 1;
  }
}

console.log(`${passed} passed${process.exitCode ? ', with failures' : ''}`);
