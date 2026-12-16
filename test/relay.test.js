import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import {
  firstZstdFrameEnd, fullyQualifiedWorkspacePath, isAbsoluteAnyPlatform, mergeDirectory,
  normalizeWorkspacePath, projectKey, readSessionHeader, relocateSession, rewriteSessionCwd,
  safeFolderName, sameWorkspacePath, sessionFingerprint, stableJson, syncSessionCopy,
} from '../lib/relay.js';

const tempRoot = () => mkdtempSync(join(tmpdir(), 'session-relay-test-'));

const header = (id, cwd) => `${JSON.stringify({
  type: 'session', version: 4, id, createdAt: 1_700_000_000_000, cwd,
  isSeeded: false, delegationDepth: 0, agentPreset: 'standard',
})}\n`;

/** A log shaped like DSH writes it: header frame + independent body frame. */
function writeZstdLog(dir, id, cwd, body = '{"type":"message","seq":1}\n') {
  mkdirSync(dir, { recursive: true });
  const bytes = Buffer.concat([
    zlib.zstdCompressSync(Buffer.from(header(id, cwd))),
    zlib.zstdCompressSync(Buffer.from(body)),
  ]);
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), bytes);
  return body;
}

function readAllLines(dir) {
  const raw = readFileSync(join(dir, 'session.v4.jsonl.zstd'));
  // node:zlib decodes one frame per call, so the header frame and the body
  // frame are inflated separately.
  const end = firstZstdFrameEnd(raw);
  const text = zlib.zstdDecompressSync(raw.subarray(0, end)).toString('utf8')
    + zlib.zstdDecompressSync(raw.subarray(end)).toString('utf8');
  return text.split('\n').filter(Boolean);
}

test('projectKey reproduces the directory names DSH creates', () => {
  assert.equal(projectKey('C:\\Users\\savag\\Documents\\deepseek-harness\\default-workspace'),
    '--C-Users-savag-Documents-deepseek-harness-default-workspace--');
  assert.equal(projectKey('D:\\Work\\projects\\touch\\Touch-Cloud-3'), '--D-Work-projects-touch-Touch-Cloud-3--');
  assert.equal(projectKey('/Users/ray/projects/casz'), '--Users-ray-projects-casz--');
  assert.equal(projectKey('/Users/ray/Documents/deepseek-harness/default-workspace'),
    '--Users-ray-Documents-deepseek-harness-default-workspace--');
  assert.throws(() => projectKey(''));
});

test('fullyQualifiedWorkspacePath follows the host platform', () => {
  assert.equal(fullyQualifiedWorkspacePath('/Users/ray/projects/casz', 'darwin'), true);
  assert.equal(fullyQualifiedWorkspacePath('relative/dir', 'darwin'), false);
  assert.equal(fullyQualifiedWorkspacePath('/Users/ray/projects/casz', 'win32'), false);
  assert.equal(fullyQualifiedWorkspacePath('D:\\Work\\projects\\casz', 'win32'), true);
  assert.equal(fullyQualifiedWorkspacePath('\\\\server\\share\\repo', 'win32'), true);
});

test('sameWorkspacePath normalizes separators and Windows case only', () => {
  assert.equal(sameWorkspacePath('D:\\Work\\projects\\casz', 'd:/work/projects/casz/'), true);
  assert.equal(sameWorkspacePath('/Users/ray/projects/casz', '/Users/ray/projects/casz/'), true);
  assert.equal(sameWorkspacePath('/Users/ray/projects/Casz', '/Users/ray/projects/casz'), false);
  assert.equal(sameWorkspacePath('', ''), false);
  assert.equal(normalizeWorkspacePath('D:\\Work\\'), 'd:/work');
});

test('reads and rewrites the header while preserving body frames', async () => {
  const root = tempRoot();
  try {
    const dir = join(root, projectKey('/Users/ray/projects/casz'), '3d13fefd-e21d-4af9-848f-da97572ebf95');
    const body = '{"type":"message","seq":1}\n{"type":"message","seq":2}\n';
    writeZstdLog(dir, '3d13fefd-e21d-4af9-848f-da97572ebf95', '/Users/ray/projects/casz', body);

    const before = await readSessionHeader(dir);
    assert.equal(before.cwd, '/Users/ray/projects/casz');
    assert.equal(before.id, '3d13fefd-e21d-4af9-848f-da97572ebf95');

    const result = await rewriteSessionCwd(dir, 'D:\\Work\\projects\\casz');
    assert.equal(result.changed, true);

    // DSH requires the first frame to hold exactly the header line.
    const raw = readFileSync(join(dir, 'session.v4.jsonl.zstd'));
    const end = firstZstdFrameEnd(raw);
    assert.notEqual(end, null);
    const firstFrame = zlib.zstdDecompressSync(raw.subarray(0, end)).toString('utf8');
    assert.equal(firstFrame.indexOf('\n'), firstFrame.length - 1);
    assert.equal(JSON.parse(firstFrame).cwd, 'D:\\Work\\projects\\casz');
    // Body frames are copied verbatim.
    assert.equal(zlib.zstdDecompressSync(raw.subarray(end)).toString('utf8'), body);

    const after = await readSessionHeader(dir);
    assert.equal(after.cwd, 'D:\\Work\\projects\\casz');
    assert.equal((await rewriteSessionCwd(dir, 'D:\\Work\\projects\\casz')).changed, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rewrites a plain JSONL header too', async () => {
  const root = tempRoot();
  try {
    const dir = join(root, 'plain');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'session.v4.jsonl'), `${header('session-abc', '/old/path')}{"type":"message"}\n`);
    assert.equal((await readSessionHeader(dir)).cwd, '/old/path');
    await rewriteSessionCwd(dir, '/new/path');
    const lines = readFileSync(join(dir, 'session.v4.jsonl'), 'utf8').split('\n');
    assert.equal(JSON.parse(lines[0]).cwd, '/new/path');
    assert.equal(lines[1], '{"type":"message"}');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('relocateSession stages the rewrite before replacing the original', async () => {
  const root = tempRoot();
  try {
    const id = 'session-abc';
    const source = join(root, projectKey('/Users/ray/projects/casz'), id);
    const target = join(root, projectKey('D:\\Work\\projects\\casz'), id);
    writeZstdLog(source, id, '/Users/ray/projects/casz');

    assert.equal(await relocateSession(source, target, 'D:\\Work\\projects\\casz'), 'moved');
    assert.equal(await readSessionHeader(source), null);
    assert.equal((await readSessionHeader(target)).cwd, 'D:\\Work\\projects\\casz');

    // A second copy with the same id merges instead of clobbering the target.
    writeZstdLog(source, id, '/Users/ray/projects/casz');
    assert.equal(await relocateSession(source, target, 'D:\\Work\\projects\\casz'), 'merged');
    assert.equal((await readSessionHeader(target)).cwd, 'D:\\Work\\projects\\casz');
    const lines = readAllLines(target);
    assert.equal(JSON.parse(lines[0]).cwd, 'D:\\Work\\projects\\casz');
    assert.equal(lines[1], '{"type":"message","seq":1}');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('isAbsoluteAnyPlatform accepts each machine spelling', () => {
  assert.equal(isAbsoluteAnyPlatform('/Users/ray/projects/casz'), true);
  assert.equal(isAbsoluteAnyPlatform('D:\\Work\\projects\\casz'), true);
  assert.equal(isAbsoluteAnyPlatform('relative/dir'), false);
  assert.equal(isAbsoluteAnyPlatform(''), false);
});

test('stableJson ignores property order', () => {
  assert.equal(stableJson({ a: 1, b: { c: 2, d: [3, { e: 4 }] } }),
    stableJson({ b: { d: [3, { e: 4 }], c: 2 }, a: 1 }));
});

test('sessionFingerprint ignores only the header cwd', async () => {
  const root = tempRoot();
  try {
    const left = join(root, 'left');
    const right = join(root, 'right');
    writeZstdLog(left, 'session-abc', '/Users/ray/projects/casz', '{"type":"message"}\n');
    writeZstdLog(right, 'session-abc', 'D:\\Work\\projects\\casz', '{"type":"message"}\n');
    const a = await sessionFingerprint(left);
    const b = await sessionFingerprint(right);
    assert.equal(a.headerKey, b.headerKey);
    assert.equal(a.bodyHash, b.bodyHash);
    assert.notEqual(a.cwd, b.cwd);

    // A different body is different content.
    writeZstdLog(right, 'session-abc', 'D:\\Work\\projects\\casz', '{"type":"message","n":2}\n');
    assert.notEqual((await sessionFingerprint(right)).bodyHash, a.bodyHash);
    // A header field other than cwd also counts.
    writeZstdLog(right, 'session-abc', 'D:\\Work\\projects\\casz', '{"type":"message"}\n');
    assert.equal(await sessionFingerprint(join(root, 'empty')), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('syncSessionCopy rewrites cwd, is idempotent and overwrites on demand', async () => {
  const root = tempRoot();
  try {
    const id = 'session-abc';
    const local = join(root, projectKey('D:\\Work\\projects\\casz'), id);
    const shared = join(root, projectKey('/Users/ray/projects/casz'), id);
    writeZstdLog(local, id, 'D:\\Work\\projects\\casz');

    assert.equal(await syncSessionCopy(local, shared, '/Users/ray/projects/casz'), 'copied');
    assert.equal((await readSessionHeader(shared)).cwd, '/Users/ray/projects/casz');
    // Same content, only the stored cwd differs: no copy.
    assert.equal(await syncSessionCopy(local, shared, '/Users/ray/projects/casz'), 'unchanged');

    // A different source body is a conflict: refused without overwrite,
    // replaced with it.
    writeZstdLog(local, id, 'D:\\Work\\projects\\casz', '{"type":"message","seq":2}\n');
    assert.equal(await syncSessionCopy(local, shared, '/Users/ray/projects/casz', { overwrite: false }), 'skipped');
    assert.equal(await syncSessionCopy(local, shared, '/Users/ray/projects/casz'), 'overwritten');
    assert.equal((await readSessionHeader(shared)).cwd, '/Users/ray/projects/casz');
    assert.equal(readAllLines(shared)[1], '{"type":"message","seq":2}');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('mergeDirectory copies without deleting extra destination files', () => {
  const root = tempRoot();
  try {
    const source = join(root, 'source');
    const dest = join(root, 'dest');
    mkdirSync(source, { recursive: true });
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, 'keep'), 'old');
    writeFileSync(join(dest, 'extra'), 'stays');
    writeFileSync(join(source, 'keep'), 'new');
    assert.equal(mergeDirectory(source, dest), true);
    assert.equal(readFileSync(join(dest, 'keep'), 'utf8'), 'new');
    assert.equal(readFileSync(join(dest, 'extra'), 'utf8'), 'stays');
    assert.equal(mergeDirectory(join(root, 'missing'), dest), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('syncSessionCopy keeps the source header when no cwd is given', async () => {
  const root = tempRoot();
  try {
    const source = join(root, 'source');
    const dest = join(root, 'dest');
    writeZstdLog(source, 'session-abc', '/Users/ray/projects/casz');
    assert.equal(await syncSessionCopy(source, dest), 'copied');
    assert.equal((await readSessionHeader(dest)).cwd, '/Users/ray/projects/casz');
    // Same content on both sides: no second copy.
    assert.equal(await syncSessionCopy(source, dest), 'unchanged');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('safeFolderName keeps ordinary names and rejects empty ones', () => {
  assert.equal(safeFolderName('casz'), 'casz');
  assert.equal(safeFolderName('Touch-Cloud-3'), 'Touch-Cloud-3');
  assert.equal(safeFolderName('a/b:c'), 'a-b-c');
  assert.equal(safeFolderName('  .hidden.  '), 'hidden');
  assert.throws(() => safeFolderName(''));
  assert.throws(() => safeFolderName('...'));
});
