// Host-level relay test: a real Cordis context, a temporary DSH home and relay
// folder, and a fake workspace registry. Exercises the index file, the machine
// identity, whole-folder push/pull with backups, and the mapping paths.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  // The Host's session directory for `local` — what the index stores.
  const sessionDir = join(home, 'sessions', projectKey(local));
  mkdirSync(home, { recursive: true });
  mkdirSync(shared, { recursive: true });
  mkdirSync(local, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });
  return { root, home, shared, local, sessionDir };
}

/** The plugin under a real context with the services the relay path asks for. */
function relayFor(env, attached, config = {}) {
  // Recording doubles for the projection cache: `primed` collects the sessions
  // a pull re-checkpointed, and `cacheRows` decides which records still match
  // the header they are served for.
  const primed = [];
  const checked = [];
  let cacheRows = () => undefined;
  const ctx = new Context();
  ctx.provide('sessions', {
    get: () => undefined,
    list: () => [],
    prepare: (data) => ({ id: data.header.id }),
  });
  ctx.provide('workspaceRegistry', {
    list: () => [{ id: 'ws-casz', title: 'casz', path: env.local }],
    async resolveByPath(path) {
      return {
        async attachSession(id) { attached.push({ path, id }) },
      };
    },
    async create(path) { return this.resolveByPath(path) },
    async indexHeaders() {},
  });
  ctx.provide('sessionData', {
    async open(id) { return { id, header: { id }, async close() {} } },
  });
  ctx.provide('sessionProjectionCache', {
    checkpointRowsForHeader(header) { checked.push(header.id); return cacheRows(header); },
    async write(session) { primed.push(session.id); },
  });
  const relay = new Relay(ctx, {
    targetDir: env.shared,
    machineName: 'test-machine',
    machineId: 'TESTMACH',
    workspaces: [{ name: 'casz', localPath: env.sessionDir, repo: '', branch: 'main' }],
    ...config,
  });
  relay.primed = primed;
  relay.checked = checked;
  relay.setCacheRows = (decide) => { cacheRows = decide; };
  return relay;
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

const localBucket = (env) => env.sessionDir;
const relayBucket = (env) => join(env.shared, 'sessions', 'casz');
const indexFile = (env) => join(env.shared, 'relay-index.json');

/**
 * A settings service that behaves like the real one: it mutates the config
 * object in place, bumps a revision on every write, and refuses a write whose
 * `expectedRevision` is stale.
 */
function fakeSettings(config) {
  const state = { revision: 1, updates: [] };
  return {
    state,
    async update(ns, patch, expected) {
      if (typeof expected === 'number' && expected !== state.revision) {
        throw new Error(`settings namespace "${ns}" changed since it was read (expected revision ${expected}, now ${state.revision})`);
      }
      Object.assign(config, patch);
      state.revision += 1;
      state.updates.push(patch);
    },
    describe: () => [{ ns: 'session-relay', revision: state.revision }],
  };
}

test('push copies the whole local bucket and creates the index on first use', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(localBucket(env), 'session-a'), 'session-a', env.local);
      const relay = relayFor(env, []);
      // A settings context is what lets the legacy mapping list be cleared
      // once the index owns it; the panel is the only writer after that.
      const updates = [];
      relay.settingsCtx = {
        async update(ns, patch) { updates.push({ ns, patch }) },
        describe: () => [{ ns: 'session-relay', revision: 1 }],
      };

      const pushed = await relay.push();
      assert.equal(pushed.ok, 1);
      assert.equal(pushed.total, 1);
      // The relay side is a whole-folder copy, not a per-session merge.
      assert.equal((await readSessionHeader(join(relayBucket(env), 'session-a'))).cwd, env.local);

      // The index was created from the folder contents and holds this machine.
      const index = JSON.parse(readFileSync(indexFile(env), 'utf8'));
      assert.equal(index.version, 1);
      assert.deepEqual(index.workspaces.map((row) => row.folder), ['casz']);
      assert.equal(index.workspaces[0].hosts.TESTMACH.localPath, env.sessionDir);

      // The legacy mapping list is folded in once and then cleared.
      assert.deepEqual(updates.at(-1).patch, { workspaces: [] });
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a second push backs up the relay side before replacing it', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(localBucket(env), 'session-a'), 'session-a', env.local);
      const relay = relayFor(env, []);
      await relay.push();

      writeLog(join(localBucket(env), 'session-b'), 'session-b', env.local, '{"type":"message","seq":2}\n');
      const pushed = await relay.push();
      assert.equal(pushed.ok, 1);
      assert.notEqual(pushed.results[0].backup, '');
      // The backup holds the previous relay copy, the relay folder holds both.
      assert.equal(existsSync(join(pushed.results[0].backup, 'session-a')), true);
      assert.equal(existsSync(join(pushed.results[0].backup, 'session-b')), false);
      assert.equal(existsSync(join(relayBucket(env), 'session-b')), true);
      assert.match(pushed.results[0].backup, /TESTMACH_PUSH_\d{8}-\d{6}$/);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('pull backs up the local side, replaces it and rewrites every header', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(localBucket(env), 'session-local'), 'session-local', env.local);
      writeLog(join(relayBucket(env), 'session-a'), 'session-a', '/Users/ray/projects/casz');
      writeLog(join(relayBucket(env), 'session-b'), 'session-b', '/Users/ray/projects/casz');
      const attached = [];
      const relay = relayFor(env, attached);

      const pulled = await relay.pull();
      assert.equal(pulled.ok, 1);
      // The local side was backed up before it was replaced.
      assert.equal(existsSync(join(pulled.results[0].backup, 'session-local')), true);
      // The relay copy wins wholesale: the local-only session is gone.
      assert.equal(existsSync(join(localBucket(env), 'session-local')), false);
      assert.equal((await readSessionHeader(join(localBucket(env), 'session-a'))).cwd, env.local);
      assert.equal((await readSessionHeader(join(localBucket(env), 'session-b'))).cwd, env.local);
      assert.deepEqual(attached.map((row) => row.id).sort(), ['session-a', 'session-b']);
      assert.equal(attached.every((row) => row.path === env.local), true);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a pull re-checkpoints the projection cache for the sessions it wrote', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(relayBucket(env), 'session-a'), 'session-a', '/Users/ray/projects/casz');
      writeLog(join(relayBucket(env), 'session-b'), 'session-b', '/Users/ray/projects/casz');
      const relay = relayFor(env, []);

      const pulled = await relay.pull();
      assert.equal(pulled.ok, 1);
      // The rewritten cwd no longer matches the record written on the other
      // machine, so both sessions are re-checkpointed against the new identity.
      assert.equal(pulled.results[0].primed, 2);
      assert.deepEqual([...relay.checked].sort(), ['session-a', 'session-b']);
      assert.deepEqual([...relay.primed].sort(), ['session-a', 'session-b']);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a pull leaves a projection record that still matches the header alone', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      // Same-machine pull: the header keeps this machine's path, so the stored
      // record is still valid and the session must not be reopened.
      writeLog(join(relayBucket(env), 'session-same'), 'session-same', env.local);
      const relay = relayFor(env, []);
      relay.setCacheRows((header) => (header.cwd === env.local ? { title: { ver: 1, seq: 1, val: 'kept' } } : undefined));

      const pulled = await relay.pull();
      assert.equal(pulled.ok, 1);
      assert.equal(pulled.results[0].primed, 0);
      assert.deepEqual(relay.checked, ['session-same']);
      assert.deepEqual(relay.primed, []);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('repairing titles re-checkpoints every mapped local session directory', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(env.sessionDir, 'session-a'), 'session-a', env.local);
      const relay = relayFor(env, []);

      const repaired = await relay.repairTitles();
      assert.equal(repaired.ok, 1);
      assert.equal(repaired.results[0].primed, 1);
      assert.deepEqual(relay.primed, ['session-a']);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('pull rewrites cwd from the mapping projectPath without asking the registry', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      // The index knows both sides of the mapping up front.
      writeFileSync(indexFile(env), JSON.stringify({
        version: 1,
        workspaces: [{ folder: 'casz', createdAt: '2026-01-01T00:00:00.000Z', hosts: {
          TESTMACH: { name: 'test-machine', localPath: env.sessionDir, projectPath: env.local, updatedAt: '2026-01-01T00:00:00.000Z' },
        } }],
      }));
      writeLog(join(relayBucket(env), 'session-a'), 'session-a', '/elsewhere/casz');
      const attached = [];
      // No registry entry for this session directory: only the mapping answers.
      const ctx = new Context();
      ctx.provide('sessions', { get: () => undefined, list: () => [] });
      ctx.provide('workspaceRegistry', {
        list: () => [],
        async resolveByPath(path) { return { async attachSession(id) { attached.push({ path, id }) } } },
        async create(path) { return this.resolveByPath(path) },
      });
      const relay = new Relay(ctx, {
        targetDir: env.shared, machineName: 'test-machine', machineId: 'TESTMACH', workspaces: [],
      });

      const pulled = await relay.pull();
      assert.equal(pulled.ok, 1);
      assert.equal((await readSessionHeader(join(localBucket(env), 'session-a'))).cwd, env.local);
      assert.deepEqual(attached.map((row) => row.path), [env.local]);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('pull refuses a workspace that has a live session', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(localBucket(env), 'session-running'), 'session-running', env.local);
      writeLog(join(relayBucket(env), 'session-a'), 'session-a', '/Users/ray/projects/casz');
      const ctx = new Context();
      ctx.provide('sessions', { get: (id) => (id === 'session-running' ? { id } : undefined) });
      const relay = new Relay(ctx, {
        targetDir: env.shared, machineId: 'TESTMACH', machineName: 'test',
        workspaces: [{ name: 'casz', localPath: env.sessionDir }],
      });

      const pulled = await relay.pull();
      assert.equal(pulled.ok, 0);
      assert.equal(pulled.failed, 1);
      assert.match(pulled.results[0].error, /正在运行/);
      // Nothing was touched.
      assert.equal(existsSync(join(localBucket(env), 'session-running')), true);
      assert.equal(existsSync(join(localBucket(env), 'session-a')), false);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('the index is built from the folders already in the relay folder', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      mkdirSync(join(env.shared, 'sessions', 'alpha'), { recursive: true });
      mkdirSync(join(env.shared, 'sessions', 'beta'), { recursive: true });
      const relay = relayFor(env, [], { workspaces: [] });
      const value = await relay.workspaces();
      assert.deepEqual(value.rows.map((row) => row.folder), ['alpha', 'beta']);
      assert.equal(value.rows.every((row) => row.mapped === false), true);
      assert.equal(value.indexPath, indexFile(env));
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('adding and removing a mapping rewrites the index', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      const relay = relayFor(env, [], { workspaces: [] });
      await relay.addWorkspace({ folder: 'casz', localPath: env.sessionDir });
      let value = await relay.workspaces();
      assert.equal(value.rows[0].mapped, true);
      assert.equal(value.rows[0].localPath, env.sessionDir);
      // The project path travels with the mapping so pull never needs the
      // registry to work out what the session directory belongs to.
      const stored = JSON.parse(readFileSync(indexFile(env), 'utf8'));
      assert.equal(stored.workspaces[0].hosts.TESTMACH.projectPath, env.local);

      await relay.removeWorkspace({ folder: 'casz' });
      value = await relay.workspaces();
      // No machine maps it any more, so the folder leaves the index.
      assert.deepEqual(value.rows, []);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('an explicitly chosen project path is stored as given', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      const relay = relayFor(env, [], { workspaces: [] });
      const saved = await relay.addWorkspace({ folder: 'casz', localPath: env.sessionDir, projectPath: '/somewhere/else' });
      assert.equal(saved.projectPath, '/somewhere/else');
      await assert.rejects(
        () => relay.addWorkspace({ folder: 'casz', localPath: env.local }),
        /要在会话目录下/,
      );
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('editing a mapping updates the machine slot', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      const relay = relayFor(env, [], { workspaces: [] });
      await relay.addWorkspace({ folder: 'casz', localPath: env.sessionDir, projectPath: env.local });
      // The card editor re-points the same relay folder at another session
      // directory and project directory on this machine.
      const edited = await relay.addWorkspace({ folder: 'casz', localPath: join(env.home, 'sessions', 'default'), projectPath: '/elsewhere/project' });
      assert.equal(edited.localPath, join(env.home, 'sessions', 'default'));
      assert.equal(edited.projectPath, '/elsewhere/project');
      const stored = JSON.parse(readFileSync(indexFile(env), 'utf8'));
      assert.deepEqual(stored.workspaces, [{ folder: 'casz', createdAt: stored.workspaces[0].createdAt, hosts: { TESTMACH: {
        name: 'test-machine',
        localPath: join(env.home, 'sessions', 'default'),
        projectPath: '/elsewhere/project',
        updatedAt: stored.workspaces[0].hosts.TESTMACH.updatedAt,
      } } }]);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('backups are listed newest first and pruned to the newest ten', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(localBucket(env), 'session-a'), 'session-a', env.local);
      const relay = relayFor(env, []);
      for (let index = 0; index < 12; index += 1) {
        writeLog(join(localBucket(env), `session-${index}`), `session-${index}`, env.local);
        await relay.push();
      }
      const value = await relay.backups();
      const backups = value.groups[0].backups;
      assert.equal(backups.length, 10);
      // Newest first, so the first entry is the most recent push.
      assert.ok(backups[0].at >= backups[backups.length - 1].at);
      assert.match(backups[0].name, /TESTMACH_PUSH_/);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('two machines sharing one relay folder exchange a workspace', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(localBucket(env), 'session-a'), 'session-a', env.local);
      const relayA = relayFor(env, [], { machineId: 'MACHINEA' });
      assert.equal((await relayA.push()).ok, 1);

      // Machine B: its own DSH home and its own spelling of the same workspace.
      const homeB = join(env.root, 'home-b');
      const localB = join(env.root, 'local-b', 'casz');
      mkdirSync(homeB, { recursive: true });
      mkdirSync(localB, { recursive: true });
      const sessionB = join(homeB, 'sessions', projectKey(localB));
      mkdirSync(sessionB, { recursive: true });
      const previous = process.env.DSH_HOME;
      process.env.DSH_HOME = homeB;
      try {
        const ctx = new Context();
        ctx.provide('sessions', { get: () => undefined });
        ctx.provide('workspaceRegistry', {
          list: () => [{ id: 'ws-b', title: 'casz', path: localB }],
        });
        const relayB = new Relay(ctx, {
          targetDir: env.shared,
          machineId: 'MACHINEB',
          machineName: 'home',
          workspaces: [{ name: 'casz', localPath: sessionB }],
        });
        const pulled = await relayB.pull();
        assert.equal(pulled.ok, 1);
        assert.equal(
          (await readSessionHeader(join(sessionB, 'session-a'))).cwd,
          localB,
        );
        // Both machines now own a slot in the same index entry.
        const index = JSON.parse(readFileSync(indexFile(env), 'utf8'));
        assert.deepEqual(Object.keys(index.workspaces[0].hosts).sort(), ['MACHINEA', 'MACHINEB']);
      } finally {
        process.env.DSH_HOME = previous;
      }
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('the workspaces list reports the revision after its own writes', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      // The shape the real profile uses: identity empty, legacy mappings with
      // the old `path` spelling.
      const config = {
        targetDir: env.shared,
        machineName: '',
        machineId: '',
        workspaces: [{ name: 'casz', path: env.local, repo: '', branch: 'main' }],
      };
      const ctx = new Context();
      ctx.provide('sessions', { get: () => undefined });
      const relay = new Relay(ctx, config);
      const settings = fakeSettings(config);
      relay.settingsCtx = settings;

      const value = await relay.workspaces();
      // Identity minted (one write) + legacy list folded and cleared (another).
      assert.equal(settings.state.revision, 3);
      assert.equal(value.revision, 3);
      assert.equal(value.machineId.length, 8);
      assert.equal(value.rows[0].localPath, env.sessionDir);
      assert.deepEqual(config.workspaces, []);

      // Saving against the reported revision succeeds; a stale one is refused.
      const saved = await relay.writeConfig({ patch: { targetDir: env.shared }, expectedRevision: value.revision });
      assert.equal(saved.revision, 4);
      await assert.rejects(
        () => relay.writeConfig({ patch: { targetDir: env.shared }, expectedRevision: value.revision }),
        /changed since it was read/,
      );
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a volatile settings update is visible to the next read', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      const attached = [];
      const ctx = new Context();
      ctx.provide('sessions', { get: () => undefined, list: () => [] });
      ctx.provide('workspaceRegistry', {
        async resolveByPath(path) {
          return { async attachSession(id) { attached.push({ path, id }) } };
        },
        async create(path) { return this.resolveByPath(path) },
        async indexHeaders() {},
      });
      // Cordis hands the plugin a snapshot at activation; a settings edit
      // replaces the descriptor's value instead of mutating that snapshot.
      const relay = new Relay(ctx, { targetDir: '', machineName: '', machineId: '', workspaces: [] });
      const live = { value: { targetDir: '', machineName: '', machineId: '', workspaces: [] }, revision: 1 };
      relay.settingsCtx = {
        describe: () => [{ ns: 'session-relay', value: live.value, revision: live.revision }],
      };
      live.value = { targetDir: env.shared, machineName: 'macos', machineId: 'MACHINEA', workspaces: [] };
      assert.equal(relay.readConfig().targetDir, env.shared);
      const ws = await relay.workspaces();
      assert.equal(ws.error, '');
      assert.equal(ws.rows.length, 0);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a saved target directory is what the next read returns', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      const ctx = new Context();
      ctx.provide('sessions', { get: () => undefined, list: () => [] });
      let revision = 1;
      const relay = new Relay(ctx, {
        targetDir: '', machineName: 'macos', machineId: 'MACHINEA', workspaces: [],
      });
      // A settings write replaces the descriptor's value, exactly as a real
      // volatile update does.
      const live = { value: { targetDir: '', machineName: 'macos', machineId: 'MACHINEA', workspaces: [] } };
      relay.settingsCtx = {
        async update(ns, patch) {
          live.value = { ...live.value, ...patch };
          revision += 1;
        },
        describe() { return [{ ns: 'session-relay', value: live.value, revision }] },
      };
      const saved = await relay.writeConfig({ patch: { targetDir: env.shared }, expectedRevision: revision });
      assert.equal(saved.config.targetDir, env.shared);
      const again = await relay.describeConfig();
      assert.equal(again.config.targetDir, env.shared);
      assert.equal(again.revision, revision);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('localWorkspaces lists the session directories sorted by title', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      const ctx = new Context();
      ctx.provide('sessions', { get: () => undefined, list: () => [] });
      ctx.provide('workspaceRegistry', {
        list: () => [
          { title: 'zeta', path: '/tmp/zeta' },
          { title: 'casz', path: env.local },
          { title: '', path: '' },
        ],
      });
      const other = join(env.home, 'sessions', projectKey('/tmp/zeta'));
      mkdirSync(other, { recursive: true });
      const relay = new Relay(ctx, { targetDir: env.shared, machineName: 'm', machineId: 'MACHINEA', workspaces: [] });
      const value = relay.localWorkspaces();
      // Every entry is a directory under the Host's sessions root, labelled
      // with the workspace it belongs to and carrying its project path.
      assert.deepEqual(value.rows.map((row) => row.title), ['casz', 'zeta']);
      assert.deepEqual(value.rows.map((row) => row.projectPath), [env.local, '/tmp/zeta']);
      assert.deepEqual(value.rows.map((row) => row.path), [env.sessionDir, other]);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('an index written with project paths is rewritten to session directories', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      // What an older release left behind: the project directory, not the
      // session directory the Host stores sessions in.
      writeFileSync(indexFile(env), JSON.stringify({
        version: 1,
        workspaces: [{ folder: 'casz', createdAt: '2026-01-01T00:00:00.000Z', hosts: {
          TESTMACH: { name: 'test-machine', localPath: env.local, updatedAt: '2026-01-01T00:00:00.000Z' },
        } }],
      }));
      const relay = relayFor(env, []);
      const { index } = await relay.readWorkspaces();
      assert.equal(index.workspaces[0].hosts.TESTMACH.localPath, env.sessionDir);
      // And the rewritten file is what the next read sees.
      const stored = JSON.parse(readFileSync(indexFile(env), 'utf8'));
      assert.equal(stored.workspaces[0].hosts.TESTMACH.localPath, env.sessionDir);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a relay target that does not exist is refused', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      const relay = relayFor(env, [], { targetDir: join(env.root, 'missing') });
      await assert.rejects(() => relay.push(), /接力文件夹不存在/);
      await assert.rejects(() => relay.pull(), /接力文件夹不存在/);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('initialize creates the folder layout and the index when the relay folder is missing', async () => {
  const env = setup();
  const fresh = join(env.root, 'fresh-relay');
  try {
    await withHome(env, async () => {
      const relay = relayFor(env, [], { targetDir: fresh });
      assert.equal(existsSync(fresh), false);

      const first = await relay.initialize();
      assert.equal(first.initialized, true);
      assert.equal(first.writable, true);
      assert.deepEqual(first.created, ['.', 'sessions', '.backup']);
      assert.deepEqual(first.added, []);
      assert.equal(existsSync(join(fresh, 'sessions')), true);
      assert.equal(existsSync(join(fresh, '.backup')), true);
      assert.equal(existsSync(join(fresh, 'relay-index.json')), true);
      // The legacy mapping list is folded into the new index.
      assert.deepEqual(
        JSON.parse(readFileSync(join(fresh, 'relay-index.json'), 'utf8')).workspaces.map((row) => row.folder),
        ['casz'],
      );

      // Idempotent: a second run reports nothing new.
      const second = await relay.initialize();
      assert.deepEqual(second.created, []);
      assert.deepEqual(second.added, []);
      assert.equal(second.folders, 1);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('initialize folds relay folders the index never saw into it', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      // An index written elsewhere knows only one folder; the folder on disk
      // has a second one the index has never heard of.
      writeFileSync(indexFile(env), JSON.stringify({
        version: 1,
        workspaces: [{ folder: 'casz', createdAt: '2026-01-01T00:00:00.000Z', hosts: {} }],
      }));
      mkdirSync(join(env.shared, 'sessions', 'other-project'), { recursive: true });

      const relay = relayFor(env, []);
      const result = await relay.initialize();
      assert.deepEqual(result.added, ['other-project']);
      // The index and `sessions/` already existed; only `.backup` was missing.
      assert.deepEqual(result.created, ['.backup']);
      assert.deepEqual(
        JSON.parse(readFileSync(indexFile(env), 'utf8')).workspaces.map((row) => row.folder).sort(),
        ['casz', 'other-project'],
      );
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('initialize refuses to run without a relay folder', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      const relay = relayFor(env, [], { targetDir: '' });
      await assert.rejects(() => relay.initialize(), /还没有设定接力文件夹/);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('renaming a workspace moves the relay folder and its backups, and rewrites the index', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(localBucket(env), 'session-a'), 'session-a', env.local);
      const relay = relayFor(env, []);
      // The legacy mapping list is cleared through the settings context; a
      // settings context that ignores the write would re-seed `casz` on every
      // read and put the old name back after the rename.
      const settings = fakeSettings(relay.config);
      relay.settingsCtx = settings;
      await relay.push();
      // A second push leaves a backup behind, so the rename has both trees to move.
      writeLog(join(localBucket(env), 'session-b'), 'session-b', env.local);
      await relay.push();
      const before = JSON.parse(readFileSync(indexFile(env), 'utf8'));
      assert.equal(before.workspaces[0].folder, 'casz');

      const renamed = await relay.renameWorkspace({ folder: 'casz', next: 'casz-renamed' });
      assert.equal(renamed.changed, true);
      assert.deepEqual(renamed.moved, ['sessions', '.backup']);

      // Both relay-side trees followed the name, and the old one is gone.
      assert.equal(existsSync(join(env.shared, 'sessions', 'casz-renamed')), true);
      assert.equal(existsSync(join(env.shared, 'sessions', 'casz')), false);
      assert.equal(existsSync(join(env.shared, '.backup', 'casz-renamed')), true);
      assert.equal(existsSync(join(env.shared, '.backup', 'casz')), false);
      assert.equal(existsSync(join(relayBucket(env), 'session-a')), false);
      assert.equal(existsSync(join(env.shared, 'sessions', 'casz-renamed', 'session-a')), true);

      // The index entry is the only record of the name, and it now says so.
      const after = JSON.parse(readFileSync(indexFile(env), 'utf8'));
      assert.deepEqual(after.workspaces.map((row) => row.folder), ['casz-renamed']);
      // This machine's slot survived the rename untouched.
      assert.equal(after.workspaces[0].hosts.TESTMACH.localPath, env.sessionDir);
      assert.equal(after.workspaces[0].hosts.TESTMACH.projectPath, env.local);

      // The renamed folder still pushes and pulls through the same mapping.
      const workspaces = await relay.workspaces();
      assert.deepEqual(workspaces.rows.map((row) => row.folder), ['casz-renamed']);
      assert.equal(workspaces.rows[0].mapped, true);
      const pushed = await relay.push();
      assert.equal(pushed.ok, 1);
      assert.equal(pushed.results[0].folder, 'casz-renamed');
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a rename to a name that is already taken is refused', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(localBucket(env), 'session-a'), 'session-a', env.local);
      const relay = relayFor(env, []);
      await relay.push();
      // A second folder exists on the relay side but is not in the index.
      mkdirSync(join(env.shared, 'sessions', 'taken'), { recursive: true });

      await assert.rejects(() => relay.renameWorkspace({ folder: 'casz', next: 'taken' }), /已经有这个文件夹/);
      // The mapping is intact after the refusal.
      const after = JSON.parse(readFileSync(indexFile(env), 'utf8'));
      assert.deepEqual(after.workspaces.map((row) => row.folder), ['casz']);
      assert.equal(existsSync(join(env.shared, 'sessions', 'casz')), true);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('renaming to the same name changes nothing', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(localBucket(env), 'session-a'), 'session-a', env.local);
      const relay = relayFor(env, []);
      await relay.push();
      const renamed = await relay.renameWorkspace({ folder: 'casz', next: 'casz' });
      assert.equal(renamed.changed, false);
      assert.deepEqual(renamed.moved, []);
      assert.equal(existsSync(join(env.shared, 'sessions', 'casz')), true);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a folder note is stored on the folder and survives a rename', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(localBucket(env), 'session-a'), 'session-a', env.local);
      const relay = relayFor(env, []);
      await relay.push();

      const saved = await relay.setWorkspaceNote({ folder: 'casz', note: '主项目 · 前端' });
      assert.deepEqual(saved, { folder: 'casz', note: '主项目 · 前端' });

      const stored = JSON.parse(readFileSync(indexFile(env), 'utf8'));
      assert.equal(stored.workspaces[0].note, '主项目 · 前端');
      // Every machine that maps the folder reads the same note from the folder.
      const workspaces = await relay.workspaces();
      assert.equal(workspaces.rows[0].note, '主项目 · 前端');

      await relay.renameWorkspace({ folder: 'casz', next: 'casz-renamed' });
      const after = JSON.parse(readFileSync(indexFile(env), 'utf8'));
      assert.equal(after.workspaces[0].folder, 'casz-renamed');
      assert.equal(after.workspaces[0].note, '主项目 · 前端');
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('an empty note clears the description, and re-mapping keeps it', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(localBucket(env), 'session-a'), 'session-a', env.local);
      const relay = relayFor(env, []);
      await relay.push();
      await relay.setWorkspaceNote({ folder: 'casz', note: '主项目' });

      // Adding the same mapping again without a note must not wipe it.
      await relay.addWorkspace({ folder: 'casz', localPath: env.sessionDir, projectPath: env.local });
      let stored = JSON.parse(readFileSync(indexFile(env), 'utf8'));
      assert.equal(stored.workspaces[0].note, '主项目');

      await relay.setWorkspaceNote({ folder: 'casz', note: '   ' });
      stored = JSON.parse(readFileSync(indexFile(env), 'utf8'));
      assert.equal('note' in stored.workspaces[0], false);
      const workspaces = await relay.workspaces();
      assert.equal(workspaces.rows[0].note, '');
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a note is refused for an unknown folder and when it is too long', async () => {
  const env = setup();
  try {
    await withHome(env, async () => {
      writeLog(join(localBucket(env), 'session-a'), 'session-a', env.local);
      const relay = relayFor(env, []);
      await relay.push();

      await assert.rejects(() => relay.setWorkspaceNote({ folder: 'missing', note: 'x' }), /没有这个目录/);
      await assert.rejects(
        () => relay.setWorkspaceNote({ folder: 'casz', note: 'x'.repeat(201) }),
        /不能超过 200 个字符/);
      // The refusal changed nothing.
      const stored = JSON.parse(readFileSync(indexFile(env), 'utf8'));
      assert.equal('note' in stored.workspaces[0], false);
    });
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});
