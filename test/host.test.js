// Host-level relay test: a real Cordis context, a temporary DSH home and
// shared folder, and a fake workspace registry. Exercises the workspace-folder
// push, pull, migration, cleanup and config paths end to end.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { Context } from '@deepseek-ai/cordis';
import Relay from '../index.js';
import { projectKey, readSessionHeader } from '../lib/relay.js';

const header = (id, cwd) => `${JSON.stringify({
  type: 'session', version: 4, id, createdAt: 1_700_000_000_000, cwd,
  isSeeded: false, delegationDepth: 0, agentPreset: 'standard',
})}\n`;

function writeLog(dir, id, cwd, body = '{"type":"message","seq":1}\n') {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), Buffer.concat([
    zlib.zstdCompressSync(Buffer.from(header(id, cwd))),
    zlib.zstdCompressSync(Buffer.from(body)),
  ]));
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'relay-host-'));
  const home = join(root, 'home');
  const shared = join(root, 'shared');
  const local = join(root, 'local', 'casz');
  mkdirSync(home, { recursive: true });
  mkdirSync(shared, { recursive: true });
  mkdirSync(local, { recursive: true });
  return { root, home, shared, local };
}

/** The plugin under a real context with the services the relay path asks for. */
function relayFor(env, attached, config = {}) {
  const ctx = new Context();
  ctx.provide('sessions', { get: () => undefined, list: () => [] });
  ctx.provide('workspaceRegistry', {
    async resolveByPath(path) {
      return {
        async attachSession(id) { attached.push({ path, id }) },
      };
    },
    async create(path) { return this.resolveByPath(path) },
    async indexHeaders() {},
  });
  ctx.provide('sessionPersistence', { list: async () => [] });
  return new Relay(ctx, {
    targetDir: env.shared,
    workspaces: [{ name: 'casz', localPath: env.local, repo: '', branch: 'main' }],
    ...config,
  });
}

async function withHome(env, run) {
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = env.home;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
  }
}

test('push files sessions under the workspace-name folder, pull restores them locally', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(env.home, 'sessions', projectKey(env.local), 'session-a'), 'session-a', env.local);
      writeLog(join(env.shared, 'sessions', 'casz', 'session-b'), 'session-b', '/Users/ray/projects/casz', '{"type":"message","seq":2}\n');

      const attached = [];
      const relay = relayFor(env, attached);

      const pushed = await relay.push();
      assert.equal(pushed.workspaces[0].status, 'ok');
      assert.equal(pushed.workspaces[0].copied, 1);
      // The folder is named after the workspace and holds the session as-is.
      const sharedA = await readSessionHeader(join(env.shared, 'sessions', 'casz', 'session-a'));
      assert.equal(sharedA.cwd, env.local);

      // Nothing changed: no second copy.
      const again = await relay.push();
      assert.equal(again.sessions.find((row) => row.id === 'session-a').status, 'unchanged');

      const pulled = await relay.pull();
      assert.equal(pulled.workspaces[0].status, 'ok');
      // A per-session failure is reported in the row, never silently skipped.
      assert.deepEqual(pulled.sessions.filter((row) => row.status === 'failed'), []);
      // Pull rewrites the header to this machine's workspace.
      assert.equal((await readSessionHeader(join(env.home, 'sessions', projectKey(env.local), 'session-b'))).cwd, env.local);
      assert.deepEqual(attached.map((row) => row.id).sort(), ['session-a', 'session-b']);
      assert.equal(attached.every((row) => row.path === env.local), true);

      // The manifest recorded both sessions for this machine.
      const manifest = JSON.parse((await import('node:fs')).readFileSync(join(env.shared, '.relay-manifest.json'), 'utf8'));
      assert.equal(manifest.sessions['session-a'].localPath, env.local);
      assert.equal(manifest.sessions['session-b'].folder, 'casz');
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('push migrates a shared bucket stored under the local spelling into the workspace folder', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(env.shared, 'sessions', projectKey(env.local), 'session-c'), 'session-c', env.local);
      const relay = relayFor(env, []);
      const value = await relay.push();
      assert.equal(value.migrated.length, 1);
      assert.equal(value.migrated[0].status, 'moved', JSON.stringify(value.migrated[0]));
      assert.equal((await readSessionHeader(join(env.shared, 'sessions', 'casz', 'session-c'))).cwd, env.local);
      assert.equal(existsSync(join(env.shared, 'sessions', projectKey(env.local))), false);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('cleanup only moves shared sessions the manifest knows and this machine lost', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      const localB = join(env.home, 'sessions', projectKey(env.local), 'session-b');
      writeLog(join(env.home, 'sessions', projectKey(env.local), 'session-a'), 'session-a', env.local);
      writeLog(localB, 'session-b', env.local);
      const relay = relayFor(env, []);
      await relay.push();
      await relay.pull();
      rmSync(localB, { recursive: true, force: true });

      const dry = await relay.cleanup({ dryRun: true });
      assert.deepEqual(dry.candidates, ['session-b']);
      assert.equal(existsSync(join(env.shared, 'sessions', 'casz', 'session-b')), true);

      const done = await relay.cleanup({});
      assert.deepEqual(done.removed, ['session-b']);
      assert.equal(existsSync(join(env.shared, 'sessions', 'casz', 'session-b')), false);
      assert.equal(existsSync(join(done.trashDir, 'casz', 'session-b')), true);
      // A session this machine still has is never a candidate.
      assert.equal(existsSync(join(env.shared, 'sessions', 'casz', 'session-a')), true);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('pull never deletes a local session the relay does not know', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      const localOnly = join(env.home, 'sessions', projectKey(env.local), 'session-local-only');
      writeLog(localOnly, 'session-local-only', env.local);
      const relay = relayFor(env, []);
      await relay.pull();
      assert.equal(existsSync(localOnly), true);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('saving a different relay folder clears every mapping', async () => {
  const env = setup();
  try {
    const ctx = new Context();
    const updates = [];
    const sub = {
      settings: {
        async update(ns, patch) { updates.push({ ns, patch }) },
        describe: () => [{ ns: 'session-relay', revision: 3 }],
      },
    };
    const relay = new Relay(ctx, {
      targetDir: env.shared,
      workspaces: [{ name: 'casz', localPath: env.local, repo: '', branch: 'main' }],
    });

    await relay.writeConfig(sub, {
      patch: { targetDir: join(env.root, 'other'), workspaces: [{ name: 'casz', localPath: env.local }] },
      expectedRevision: 3,
    });
    assert.deepEqual(updates[0].patch.workspaces, []);

    // The same folder in another spelling keeps the mappings.
    await relay.writeConfig(sub, { patch: { targetDir: `${env.shared}\\` } });
    assert.equal('workspaces' in updates[1].patch, false);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a relay target that does not exist is refused instead of resolved against the drive', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      const ctx = new Context();
      const relay = new Relay(ctx, {
        targetDir: '/Users/ray/Syncthing/DshSessionSync',
        workspaces: [{ name: 'casz', localPath: env.local, repo: '', branch: 'main' }],
      });
      await assert.rejects(() => relay.push(), /不是完全限定路径/);
      await assert.rejects(() => relay.pull(), /不是完全限定路径/);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});
