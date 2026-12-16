// dsh-session-relay: relay DSH session history between machines and
// bootstrap workspaces on first pull.
//
// Sessions live in $DSH_HOME/sessions/<project-key>/<id>/, attachments in
// $DSH_HOME/attachments/. The relay mirrors these to a targetDir that is
// shared through a cloud folder or NAS. On pull it also creates workspaces
// that are missing locally (git clone when repo is set) and, for mapped
// workspaces, moves the pulled sessions under the local path and rewrites
// their header cwd so DSH attributes them to that workspace.
//
// The Settings page panel (lib/client.js) talks to this plugin through
// loopback-only HTTP routes registered on ctx.webServer; configuration is
// written through ctx.settings so it lands in the profile like any other
// plugin config.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Service } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import {
  fullyQualifiedWorkspacePath, mergeDirectory, normalizeWorkspacePath, projectKey, readSessionHeader,
  relocateSession, safeFolderName, sameWorkspacePath, sessionFingerprint, syncSessionCopy,
} from './lib/relay.js';

export const name = 'dsh-session-relay';

// Both fields are volatile: the Settings panel edits them live and the
// service re-reads them without a remount.
export const Config = z.object({
  // Folder (iCloud Drive, 坚果云, OneDrive, NAS mount...) that carries the
  // relay between machines. Empty default: $HOME/DSH-Sync.
  targetDir: z.string().default('').volatile(),
  // Workspaces to bootstrap and map in both directions.
  // Relay workspaces are folders inside the relay folder, named after the
  // workspace (`name`). `localPath` is the DSH workspace directory this
  // machine keeps; push writes the workspace's sessions into
  // `<targetDir>/sessions/<name>`, pull restores them under `localPath`.
  // `repo` is cloned when `localPath` is missing.
  workspaces: z.array(z.object({
    name: z.string(),
    localPath: z.string().default(''),
    repo: z.string().default(''),
    branch: z.string().default('main'),
    // Legacy fields of the path-only model: read for migration, dropped on save.
    relayPath: z.string().default(''),
    source: z.string().default(''),
    path: z.string().default(''),
  })).default([]).volatile(),
});

const API_ROOT = '/api/session-relay';

function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh');
}

function expand(p) {
  if (!p) return '';
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return join(homedir(), p.slice(2));
  return p;
}

function sessionsRoot() {
  return join(dshHome(), 'sessions');
}

/**
 * Group stored sessions by the workspace path recorded in their header.
 * Project directory names are lossy and platform-dependent, so the header is
 * the only source of truth for which workspace a session belongs to.
 * @param root - sessions root to scan.
 * @returns Map keyed by cwd (or a bucket marker for headerless sessions).
 */
async function workspaceGroups(root) {
  const groups = new Map();
  if (!existsSync(root)) return groups;
  for (const bucket of readdirSync(root, { withFileTypes: true })) {
    if (!bucket.isDirectory()) continue;
    const bucketDir = join(root, bucket.name);
    let entries;
    try { entries = readdirSync(bucketDir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = join(bucketDir, entry.name);
      const header = await readSessionHeader(dir);
      const path = header && header.cwd ? header.cwd : '';
      const key = path === '' ? `\u0000${bucket.name}` : path;
      let group = groups.get(key);
      if (group === undefined) groups.set(key, group = { path, bucket: bucket.name, sessions: [] });
      group.sessions.push({ id: header ? header.id : entry.name, dirName: entry.name, dir });
    }
  }
  return groups;
}

// Session ids are stored as `session-<uuid>` directory names; the host feed and
// the workspace registry may spell them bare, so everything is canonicalised.
function canonicalSessionId(id) {
  if (typeof id !== 'string' || id === '') return '';
  return id.startsWith('session-') ? id : `session-${id}`;
}

function readJsonFile(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

/**
 * Index every session directory under a sessions root (`$DSH_HOME/sessions` or
 * `<targetDir>/sessions`): id -> { workspace, workspacePath, size, mtime }.
 * Sizes and mtimes are the sum/max over the session's own files, which is what
 * the sync comparison runs on.
 */
async function indexSessionDirs(root) {
  const out = new Map();
  if (!existsSync(root)) return out;
  for (const ws of readdirSync(root, { withFileTypes: true })) {
    if (!ws.isDirectory()) continue;
    const wdir = join(root, ws.name);
    let entries;
    try { entries = readdirSync(wdir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const abs = join(wdir, entry.name);
      let size = 0;
      let mtime = 0;
      try {
        for (const file of readdirSync(abs)) {
          const stat = statSync(join(abs, file));
          if (!stat.isFile()) continue;
          size += stat.size;
          if (stat.mtimeMs > mtime) mtime = stat.mtimeMs;
        }
      } catch { continue; }
      const header = await readSessionHeader(abs);
      out.set(entry.name, {
        id: entry.name,
        workspace: ws.name,
        workspacePath: header && header.cwd ? header.cwd : undefined,
        path: abs,
        size,
        mtime,
      });
    }
  }
  return out;
}

/** Titles from the aggregate projection-cache index; older rows fall back per file. */
function projcacheTitles() {
  const out = new Map();
  const aggregate = readJsonFile(join(dshHome(), 'storages', 'session_projcache.json'));
  const sessions = aggregate && typeof aggregate === 'object' ? aggregate.tables?.sessions : undefined;
  if (sessions && typeof sessions === 'object') {
    for (const [rawId, entry] of Object.entries(sessions)) {
      const id = canonicalSessionId(rawId);
      const title = entry && typeof entry === 'object' ? entry.rows?.title?.val : undefined;
      if (typeof title === 'string' && title !== '') out.set(id, title);
    }
  }
  return out;
}

/** Title / creation time from one session's own projection-cache file. */
function projcacheEntry(id) {
  const dir = join(dshHome(), 'storages', 'session_projcache', 'sessions');
  const spellings = id.startsWith('session-') ? [id, id.slice(8)] : [id, `session-${id}`];
  for (const spelling of spellings) {
    const raw = readJsonFile(join(dir, `${spelling}.json`));
    if (raw === null) continue;
    const record = raw && typeof raw === 'object' && raw.record ? raw.record : raw;
    const title = record && typeof record === 'object' ? record.rows?.title?.val : undefined;
    const createdAt = record && typeof record === 'object' ? record.identity?.createdAt : undefined;
    if (typeof title === 'string' && title !== '' || typeof createdAt === 'number') {
      return {
        ...typeof title === 'string' && title !== '' ? { title } : {},
        ...typeof createdAt === 'number' ? { createdAt } : {},
      };
    }
  }
  return null;
}

// One shared comparison, so the panel and the agent tool always agree:
// `synced` (shared copy covers the local one), `behind` (local is newer/bigger),
// `missing` (never pushed), `remote-only` (only exists in the relay folder).
function compareSync(local, shared) {
  if (local && shared) {
    return shared.size >= local.size && shared.mtime >= local.mtime ? 'synced' : 'behind';
  }
  return local ? 'missing' : 'remote-only';
}

// Volatile config leaves arrive as shared references carrying cosmokit's
// `volatile.write` symbol; the loader commits live updates into them, so they
// have to be unwrapped wherever they sit in the tree.
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write');

function plain(value) {
  if (value !== null && typeof value === 'object' && VOLATILE_WRITE in value) return plain(value.get());
  if (Array.isArray(value)) return value.map(plain);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = plain(child);
    return out;
  }
  return value;
}

function plainWorkspaces(value) {
  const list = plain(value);
  if (!Array.isArray(list)) return [];
  return list.filter((w) => w !== null && typeof w === 'object').map((w) => ({
    name: typeof w.name === 'string' ? w.name : '',
    // An entry stored by the path-only model keeps its workspace in `path`.
    localPath: firstPath(w.localPath, w.path),
    repo: typeof w.repo === 'string' ? w.repo : '',
    branch: typeof w.branch === 'string' ? w.branch : 'main',
  }));
}

function firstPath(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return '';
}

/**
 * The usable mappings of one config: a local workspace that is fully
 * qualified for this platform and a relay folder name derived from the
 * workspace name, with neither side used twice (one relay folder maps to one
 * local workspace and the other way round).
 * @param config - normalized relay config.
 * @returns mapping list.
 */
function workspaceMappings(config) {
  const names = new Set();
  const localKeys = new Set();
  const mappings = [];
  for (const ws of config.workspaces) {
    const localPath = ws.localPath.trim();
    if (localPath === '' || !fullyQualifiedWorkspacePath(localPath)) continue;
    let name;
    try { name = safeFolderName(ws.name.trim() || basename(localPath)); } catch { continue; }
    const nameKey = name.toLowerCase();
    const localKey = normalizeWorkspacePath(localPath);
    if (names.has(nameKey) || localKeys.has(localKey)) continue;
    names.add(nameKey);
    localKeys.add(localKey);
    mappings.push({ name, localPath, repo: ws.repo, branch: ws.branch });
  }
  return mappings;
}

/** The folder one mapping owns inside the relay folder. */
function relayWorkspaceDir(target, mapping) {
  return join(target, 'sessions', mapping.name);
}

/** Workspace folders inside the relay, with their session counts. */
function relayFolders(root) {
  if (!existsSync(root)) return [];
  const folders = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    let sessions = 0;
    try {
      sessions = readdirSync(join(root, entry.name), { withFileTypes: true }).filter((child) => child.isDirectory()).length;
    } catch { /* an unreadable folder reports 0 */ }
    folders.push({ name: entry.name, sessions });
  }
  return folders.sort((a, b) => a.name.localeCompare(b.name));
}

/** First workspace group whose recorded header path equals `path`. */
function findGroup(groups, path) {
  for (const group of groups.values()) {
    if (group.path !== '' && sameWorkspacePath(group.path, path)) return group;
  }
  return undefined;
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function awaitExecFile(cmd, args) {
  return new Promise((res, rej) => {
    execFile(cmd, args, (err, stdout) => err ? rej(err) : res(String(stdout || '').trim()));
  });
}

function renderJson(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

function isLoopback(request) {
  const address = request.socket && request.socket.remoteAddress;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address)) return false;
  const host = request.headers.host;
  if (typeof host !== 'string') return false;
  try {
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(`http://${host}`).hostname)) return false;
  } catch { return false; }
  return request.headers['sec-fetch-site'] !== 'cross-site';
}

async function readBody(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 64 * 1024) throw new Error('Request body is too large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function send(response, code, value) {
  response.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  });
  response.end(JSON.stringify(value));
}

class SessionRelayService extends Service {
  static Config = Config;

  constructor(ctx, config) {
    super(ctx, 'sessionRelay');
    this.config = config;
    // The inventory walks every session directory; push/pull invalidate it.
    this.sessionsCache = { at: 0, value: null };
    this.installTools(ctx);
    this.installHttp(ctx);
  }

  // ---- agent tools -------------------------------------------------------

  installTools(ctx) {
    let installed = false;
    const install = (tools) => {
      if (installed) return;
      installed = true;
      const disposers = [];
      const register = (tool) => disposers.push(tools.register(tool));
      register(defineTool({
        name: 'session_relay_push',
        description: 'Push this machine\'s session history and attachments to the shared relay folder. Run before leaving the machine so the next machine can pull them. Requires a relay folder to be saved in Settings → Session Relay first.',
        parameters: {},
        output: { schema: { type: 'json' }, render: renderJson },
        execute: async () => this.push(),
      }));
      register(defineTool({
        name: 'session_relay_pull',
        description: 'Pull session history and attachments from the shared relay folder into this machine, creating missing workspaces on first pull. Run after arriving on a new machine. Requires a relay folder to be saved in Settings → Session Relay first.',
        parameters: {},
        output: { schema: { type: 'json' }, render: renderJson },
        execute: async () => this.pull(),
      }));
      register(defineTool({
        name: 'session_relay_status',
        description: 'Show the relay target folder, its shared session workspaces, local workspaces, and configured workspace bootstrapping.',
        parameters: {},
        output: { schema: { type: 'json' }, render: renderJson },
        execute: async () => this.status(),
      }));
      ctx.effect(() => () => {
        for (const dispose of disposers.reverse()) dispose();
      }, 'session-relay tools');
    };
    const current = ctx.get('tools');
    if (current !== undefined) install(current);
    ctx.inject(['tools'], (toolsCtx) => install(toolsCtx.tools));
  }

  // ---- Settings page HTTP API -------------------------------------------

  installHttp(ctx) {
    let installed = false;
    const install = (sub) => {
      if (installed) return;
      if (sub.webServer === undefined || sub.settings === undefined) return;
      installed = true;
      // The panel owns this plugin's whole configuration surface, so the
      // schema-derived auto page would only duplicate it.
      try { sub.settings.configure({ auto: false }); } catch { /* already configured */ }
      const routes = [
        { path: `${API_ROOT}/config`, operation: async () => this.describeConfig(sub) },
        { path: `${API_ROOT}/config/update`, operation: async (input) => this.writeConfig(sub, input) },
        { path: `${API_ROOT}/push`, operation: async () => this.push() },
        { path: `${API_ROOT}/pull`, operation: async () => this.pull() },
        { path: `${API_ROOT}/cleanup`, operation: async (input) => this.cleanup(input) },
        { path: `${API_ROOT}/status`, operation: async () => this.status() },
        { path: `${API_ROOT}/sessions`, operation: async () => this.sessions() },
      ].map((item) => ({
        kind: 'exact',
        path: item.path,
        handler: async (request, response) => {
          if (!isLoopback(request)) return send(response, 403, { ok: false, message: 'loopback-only endpoint' });
          if (request.method !== 'POST') return send(response, 405, { ok: false, message: 'POST required' });
          try {
            send(response, 200, { ok: true, value: await item.operation(await readBody(request)) });
          } catch (error) {
            send(response, 400, {
              ok: false,
              message: error instanceof Error ? error.message : String(error),
              ...error && error.code !== undefined ? { code: error.code } : {},
              ...error && error.expected !== undefined ? { expected: error.expected, actual: error.actual } : {},
            });
          }
        },
      }));
      ctx.effect(() => {
        const disposers = routes.map((route) => sub.webServer.register(route));
        return () => { for (const dispose of disposers) dispose(); };
      }, 'session-relay: settings routes');
    };
    // Only ever touch `webServer`/`settings` on the injected context: reading
    // them off the outer `ctx` throws `cannot get property "webServer" without
    // inject` before the dependency arrives.
    ctx.inject(['webServer', 'settings'], install);
  }

  describeConfig(sub) {
    const descriptor = sub.settings.describe().find((row) => row.ns === 'session-relay');
    const config = this.readConfig();
    return {
      config,
      revision: descriptor ? descriptor.revision : 0,
      schema: descriptor ? descriptor.schema : undefined,
    };
  }

  async writeConfig(sub, input) {
    const patch = input && typeof input.patch === 'object' && input.patch !== null ? input.patch : {};
    const next = { ...patch };
    // A different relay folder invalidates every mapping: mappings are chosen
    // from that folder's workspace list, so they are cleared here and the
    // panel reloads the list of the new folder.
    if (typeof next.targetDir === 'string'
      && normalizeWorkspacePath(next.targetDir.trim()) !== normalizeWorkspacePath(this.readConfig().targetDir.trim())) {
      next.workspaces = [];
    }
    await sub.settings.update('session-relay', next, input ? input.expectedRevision : undefined);
    const descriptor = sub.settings.describe().find((row) => row.ns === 'session-relay');
    return { config: this.readConfig(), revision: descriptor ? descriptor.revision : 0 };
  }

  readConfig() {
    const raw = plain(this.config) || {};
    return {
      targetDir: typeof raw.targetDir === 'string' ? raw.targetDir : '',
      workspaces: plainWorkspaces(raw.workspaces),
    };
  }

  // ---- relay -------------------------------------------------------------

  targetDir() {
    const t = expand(this.readConfig().targetDir || '');
    return t || join(homedir(), 'DSH-Sync');
  }

  /**
   * Sync is only allowed once a relay folder has been saved: without one there
   * is no destination to write to, and silently falling back to the default
   * folder would push a machine's sessions somewhere the user never chose.
   * The path must also be fully qualified on this machine: a POSIX spelling on
   * Windows would be resolved against the current drive and create
   * directories outside the user's intent.
   */
  requireTarget() {
    const config = this.readConfig();
    if (config.targetDir.trim() === '') {
      throw new Error('尚未设置接力文件夹目录：请先在「设置 → 会话接力 → 功能设置」中填写并保存接力文件夹路径。');
    }
    const target = this.targetDir();
    if (!fullyQualifiedWorkspacePath(target)) {
      throw new Error(`接力文件夹路径在本机不是完全限定路径：'${target}'。请改为本机可访问的目录（例如 C:\\Syncthing\\DshSessionSync）。`);
    }
    if (!existsSync(target)) {
      throw new Error(`接力文件夹不存在：'${target}'。请先确认云盘 / Syncthing 等已挂载，再在设置里填写该目录。`);
    }
    return target;
  }

  /**
   * Push: this machine's mapped sessions -> shared folder.
   *
   * Every session of a mapped local workspace is stored in that workspace's
   * relay folder (`<targetDir>/sessions/<name>`, created from the workspace
   * name), so the shared folder only ever holds relay workspaces and both
   * machines read the same layout. The header keeps the pusher's spelling;
   * pull rewrites it for the receiving machine. A conflicting shared copy is
   * overwritten: push wins.
   */
  async push() {
    const target = this.requireTarget();
    const mappings = workspaceMappings(this.readConfig());
    if (mappings.length === 0) {
      throw new Error('尚未配置可用的工作区映射：请为接力工作区选择本机工作区目录。');
    }
    // Attachments are content-addressed, so they are merged, never deleted.
    const attachments = mergeDirectory(join(dshHome(), 'attachments'), join(target, 'attachments'));
    const migrated = await this.migrateSharedWorkspaces(target, mappings);
    const groups = await workspaceGroups(sessionsRoot());
    const workspaces = [];
    const sessions = [];
    for (const mapping of mappings) {
      const summary = {
        name: mapping.name, localPath: mapping.localPath,
        copied: 0, overwritten: 0, unchanged: 0, skippedRunning: 0, failed: 0,
      };
      if (!existsSync(mapping.localPath)) {
        workspaces.push({ ...summary, status: 'local-missing' });
        continue;
      }
      const folder = relayWorkspaceDir(target, mapping);
      mkdirSync(folder, { recursive: true });
      const group = findGroup(groups, mapping.localPath);
      if (group === undefined) {
        workspaces.push({ ...summary, status: 'no-sessions' });
        continue;
      }
      for (const session of group.sessions) {
        if (this.isLive(session.id)) { summary.skippedRunning += 1; continue; }
        const destDir = join(folder, session.dirName);
        try {
          // The shared copy keeps the pusher's own header; pull rewrites it.
          const outcome = await syncSessionCopy(session.dir, destDir, undefined, { overwrite: true });
          summary[outcome] += 1;
          sessions.push({ id: session.id, folder: mapping.name, localPath: mapping.localPath, status: outcome });
        } catch (error) {
          summary.failed += 1;
          sessions.push({
            id: session.id, folder: mapping.name, localPath: mapping.localPath,
            status: 'failed', error: messageOf(error),
          });
        }
      }
      workspaces.push({ ...summary, status: 'ok' });
    }
    await this.recordManifest(target, sessions, 'push');
    this.sessionsCache.at = 0;
    return { targetDir: target, attachments, migrated, workspaces, sessions };
  }

  /** Whether the Host currently holds this Session live (open in a client, running, ...). */
  isLive(id) {
    const live = this.ctx.get('sessions');
    if (live === undefined || typeof live.get !== 'function') return false;
    for (const spelling of [id, id.startsWith('session-') ? id.slice(8) : `session-${id}`]) {
      try { if (live.get(spelling) !== undefined) return true } catch { /* ignore */ }
    }
    return false;
  }

  // Bootstrap configured workspaces that do not exist locally yet.
  async bootstrapWorkspaces() {
    const results = [];
    for (const ws of this.readConfig().workspaces) {
      const path = expand(ws.localPath);
      // A path that is only rooted (e.g. a POSIX path on Windows) would be
      // resolved against the process drive; refuse instead of creating it.
      if (!path || !fullyQualifiedWorkspacePath(path)) {
        results.push({ name: ws.name, path, status: 'invalid' });
        continue;
      }
      if (existsSync(path)) {
        results.push({ name: ws.name, path, status: 'exists' });
        continue;
      }
      try {
        mkdirSync(dirname(path), { recursive: true });
        if (ws.repo) {
          const out = await awaitExecFile('git', [
            'clone', '--branch', ws.branch || 'main', ws.repo, path,
          ]);
          results.push({ name: ws.name, path, status: 'cloned', repo: ws.repo, clone: out });
        } else {
          mkdirSync(path, { recursive: true });
          results.push({ name: ws.name, path, status: 'created-empty' });
        }
      } catch (e) {
        results.push({ name: ws.name, path, status: 'failed', error: String(e.message || e) });
      }
    }
    return results;
  }

  /**
   * One-time, idempotent migration of the shared folder from the old layout,
   * where each machine stored its sessions under its own path spelling, to
   * the relay layout: sessions of a bucket recorded as a mapped local path are
   * moved into that mapping's relay folder.
   */
  async migrateSharedWorkspaces(target, mappings) {
    const root = join(target, 'sessions');
    if (!existsSync(root)) return [];
    const results = [];
    for (const group of (await workspaceGroups(root)).values()) {
      if (group.path === '') continue;
      const mapping = mappings.find((m) => sameWorkspacePath(m.localPath, group.path));
      if (mapping === undefined) continue;
      if (group.bucket.toLowerCase() === mapping.name.toLowerCase()) continue;
      for (const session of group.sessions) {
        try {
          const destDir = join(root, mapping.name, session.dirName);
          // The header keeps its own spelling; each machine rewrites on pull.
          const status = await relocateSession(session.dir, destDir);
          results.push({ id: session.id, from: group.path, to: mapping.name, status });
        } catch (error) {
          results.push({ id: session.id, from: group.path, to: mapping.name, status: 'failed', error: messageOf(error) });
        }
      }
      try {
        if (readdirSync(join(root, group.bucket)).length === 0) rmSync(join(root, group.bucket), { recursive: true, force: true });
      } catch { /* the bucket may already be gone */ }
    }
    return results;
  }

  /** Path of the shared sync manifest. */
  manifestFile(target) {
    return join(target, '.relay-manifest.json');
  }

  /** Read the shared manifest; a missing or damaged file reads as an empty one. */
  readManifest(target) {
    try {
      const value = JSON.parse(readFileSync(this.manifestFile(target), 'utf8'));
      if (value !== null && typeof value === 'object' && value.sessions !== null && typeof value.sessions === 'object') {
        return { version: 1, ...value, sessions: value.sessions };
      }
    } catch { /* first run or a damaged file */ }
    return { version: 1, sessions: {} };
  }

  /**
   * Merge this run's per-session results into the shared manifest. Entries are
   * kept per session id with the newest `at` winning, so both machines can
   * write it without erasing each other's history.
   */
  async recordManifest(target, rows, direction) {
    if (!existsSync(target)) return;
    const manifest = this.readManifest(target);
    const at = new Date().toISOString();
    for (const row of rows) {
      if (row.status === 'running-skipped' || row.status === 'failed') continue;
      const previous = manifest.sessions[row.id];
      if (previous && typeof previous.at === 'string' && previous.at > at) continue;
      manifest.sessions[row.id] = {
        ...previous,
        folder: row.folder,
        localPath: row.localPath,
        status: row.status,
        lastSync: direction,
        at,
      };
    }
    manifest.updatedAt = at;
    manifest[direction === 'push' ? 'lastPush' : 'lastPull'] = at;
    writeFileSync(this.manifestFile(target), `${JSON.stringify(manifest, null, 2)}\n`);
  }

  /**
   * Remove shared sessions that this machine pulled before and no longer has
   * locally. Only ids the manifest recorded for a mapped local workspace are
   * candidates, so a session another machine created and this one never
   * pulled is never touched. Removed sessions go to `.relay-trash` instead of
   * being deleted. With `dryRun` nothing moves and only the candidates return.
   */
  async cleanup({ dryRun = false } = {}) {
    const target = this.requireTarget();
    const mappings = workspaceMappings(this.readConfig());
    const manifest = this.readManifest(target);
    const candidates = [];
    for (const mapping of mappings) {
      const sharedRoot = relayWorkspaceDir(target, mapping);
      if (!existsSync(sharedRoot)) continue;
      for (const entry of readdirSync(sharedRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const record = manifest.sessions[entry.name];
        if (record === undefined || typeof record.localPath !== 'string') continue;
        if (!sameWorkspacePath(record.localPath, mapping.localPath)) continue;
        if (existsSync(join(sessionsRoot(), projectKey(mapping.localPath), entry.name))) continue;
        candidates.push({ id: entry.name, source: join(sharedRoot, entry.name), folder: mapping.name });
      }
    }
    if (dryRun || candidates.length === 0) {
      return { dryRun, candidates: candidates.map((row) => row.id), removed: [], trashDir: null };
    }
    const trash = join(target, '.relay-trash', new Date().toISOString().replace(/[:.]/g, '-'));
    const removed = [];
    for (const row of candidates) {
      try {
        const dest = join(trash, row.folder, row.id);
        mkdirSync(dirname(dest), { recursive: true });
        renameSync(row.source, dest);
        removed.push(row.id);
      } catch { /* the returned lists report what moved */ }
    }
    return { dryRun: false, candidates: candidates.map((row) => row.id), removed, trashDir: removed.length > 0 ? trash : null };
  }

  /**
   * Attach synced sessions to the workspace that owns their local path, so
   * they appear in the sidebar without waiting for a one-time history
   * bootstrap that already ran on this machine.
   */
  async attachSessions(rows) {
    const wanted = rows.filter((row) => row.localPath !== undefined
      && (row.status === 'copied' || row.status === 'overwritten' || row.status === 'unchanged'));
    if (wanted.length === 0) return [];
    const registry = this.ctx.get('workspaceRegistry');
    if (registry === undefined) {
      return wanted.map((row) => ({ id: row.id, workspace: row.localPath, status: 'registry-unavailable' }));
    }
    const ids = new Set(wanted.map((row) => row.id));
    const headers = [];
    const persistence = this.ctx.get('sessionPersistence');
    if (persistence !== undefined && typeof persistence.list === 'function') {
      try {
        for (const snapshot of await persistence.list()) {
          if (snapshot && snapshot.header && ids.has(snapshot.header.id)) headers.push(snapshot.header);
        }
      } catch { /* per-session attach reports the failure below */ }
    }
    // The registry memoizes headers from startup; refresh the synced ids so
    // attachSession validates the rewritten cwd instead of the old one.
    if (headers.length > 0 && typeof registry.indexHeaders === 'function') {
      try { await registry.indexHeaders(headers); } catch { /* attach reports it */ }
    }
    const results = [];
    for (const row of wanted) {
      try {
        let entity = await registry.resolveByPath(row.localPath);
        if (entity === undefined) entity = await registry.create(row.localPath);
        await entity.attachSession(row.id);
        results.push({ id: row.id, workspace: row.localPath, status: 'attached' });
      } catch (error) {
        results.push({ id: row.id, workspace: row.localPath, status: 'attach-failed', error: messageOf(error) });
      }
    }
    return results;
  }

  /**
   * Pull: shared folder -> this machine's mapped workspaces.
   *
   * Only the relay folders of mapped workspaces are read, and local sessions
   * the relay does not know are never deleted. Each copied session gets this
   * machine's workspace path in its header. A conflicting local copy is
   * overwritten: pull wins. Synced sessions are attached to their workspace.
   */
  async pull() {
    const target = this.requireTarget();
    const mappings = workspaceMappings(this.readConfig());
    if (mappings.length === 0) {
      throw new Error('尚未配置可用的工作区映射：请为接力工作区选择本机工作区目录。');
    }
    const boot = await this.bootstrapWorkspaces();
    // Attachments are content-addressed, so they are merged, never deleted.
    const attachments = mergeDirectory(join(target, 'attachments'), join(dshHome(), 'attachments'));
    const migrated = await this.migrateSharedWorkspaces(target, mappings);
    const workspaces = [];
    const sessions = [];
    for (const mapping of mappings) {
      const summary = {
        name: mapping.name, localPath: mapping.localPath,
        copied: 0, overwritten: 0, unchanged: 0, skippedRunning: 0, failed: 0,
      };
      if (!existsSync(mapping.localPath)) {
        workspaces.push({ ...summary, status: 'local-missing' });
        continue;
      }
      const folder = relayWorkspaceDir(target, mapping);
      if (!existsSync(folder)) {
        workspaces.push({ ...summary, status: 'no-shared-sessions' });
        continue;
      }
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const sourceDir = join(folder, entry.name);
        // The stored header is the authority on the session id spelling.
        const header = await readSessionHeader(sourceDir);
        const id = header === null ? entry.name : header.id;
        if (this.isLive(id)) {
          summary.skippedRunning += 1;
          sessions.push({ id, folder: mapping.name, localPath: mapping.localPath, status: 'running-skipped' });
          continue;
        }
        const destDir = join(sessionsRoot(), projectKey(mapping.localPath), entry.name);
        try {
          const outcome = await syncSessionCopy(sourceDir, destDir, mapping.localPath, { overwrite: true });
          summary[outcome] += 1;
          sessions.push({ id, folder: mapping.name, localPath: mapping.localPath, status: outcome });
        } catch (error) {
          summary.failed += 1;
          sessions.push({
            id, folder: mapping.name, localPath: mapping.localPath,
            status: 'failed', error: messageOf(error),
          });
        }
      }
      workspaces.push({ ...summary, status: 'ok' });
    }
    const attached = await this.attachSessions(sessions);
    await this.recordManifest(target, sessions, 'pull');
    this.sessionsCache.at = 0;
    return {
      targetDir: target, attachments, migrated, workspaces, sessions,
      sessionsAttached: attached,
      localWorkspaces: (await workspaceGroups(sessionsRoot())).size,
    };
  }

  async status() {
    const target = this.targetDir();
    const config = this.readConfig();
    const mappings = workspaceMappings(config);
    const local = await workspaceGroups(sessionsRoot());
    const folders = relayFolders(join(target, 'sessions'));
    // A local workspace is accounted when a mapping names its path.
    const isMapped = (path) => mappings.some((m) => sameWorkspacePath(m.localPath, path));
    return {
      targetDir: target,
      configured: config.targetDir.trim() !== '',
      sharedExists: existsSync(join(target, 'sessions')),
      sharedSessionDirs: folders.map((folder) => ({
        dirName: folder.name,
        absPath: join(target, 'sessions', folder.name),
        sessions: folder.sessions,
      })),
      localWorkspaces: [...local.values()]
        .filter((group) => group.path !== '')
        .map((group) => ({ path: group.path, sessions: group.sessions.length, mapped: isMapped(group.path) })),
      configuredWorkspaces: config.workspaces.map((ws) => ({
        name: ws.name, localPath: ws.localPath,
        exists: existsSync(expand(ws.localPath)), repo: !!ws.repo,
      })),
      relayFolders: folders,
      mappings: mappings.map((m) => {
        const localGroup = findGroup(local, m.localPath);
        const folder = folders.find((entry) => entry.name.toLowerCase() === m.name.toLowerCase());
        return {
          name: m.name,
          localPath: m.localPath,
          localExists: existsSync(m.localPath),
          localSessions: localGroup === undefined ? 0 : localGroup.sessions.length,
          sharedSessions: folder === undefined ? 0 : folder.sessions,
        };
      }),
    };
  }

  /**
   * Session inventory with per-session relay state: the union of the local
   * sessions root and the relay folder's sessions root, titled from the
   * projection cache and ordered by last activity. Cached for a few seconds so
   * opening the panel is cheap; push/pull drop the cache.
   */
  async sessions() {
    const now = Date.now();
    if (this.sessionsCache.value !== null && now - this.sessionsCache.at < 15000) {
      return this.sessionsCache.value;
    }
    const target = this.targetDir();
    const local = await indexSessionDirs(join(dshHome(), 'sessions'));
    const shared = await indexSessionDirs(join(target, 'sessions'));
    const titles = projcacheTitles();
    const archived = this.archivedSessionIds();
    const feed = this.feedSessions();
    const ids = [...new Set([...local.keys(), ...shared.keys()])];
    const rows = [];
    for (const id of ids) {
      const localEntry = local.get(id) ?? null;
      const sharedEntry = shared.get(id) ?? null;
      const extra = titles.has(id) ? null : projcacheEntry(id);
      const feedItem = feed ? feed.get(id) : undefined;
      const mtime = localEntry ? localEntry.mtime : (sharedEntry ? sharedEntry.mtime : 0);
      // The two sides deliberately differ in the header cwd, so a size/mtime
      // comparison would always report a pending push. Compare the content
      // instead whenever both copies exist.
      let sync = compareSync(localEntry, sharedEntry);
      if (localEntry !== null && sharedEntry !== null) {
        const [a, b] = await Promise.all([
          sessionFingerprint(localEntry.path), sessionFingerprint(sharedEntry.path),
        ]);
        if (a !== null && b !== null && a.headerKey === b.headerKey && a.bodyHash === b.bodyHash) sync = 'synced';
      }
      rows.push({
        id,
        ...(titles.get(id) ?? extra?.title) !== undefined ? { title: titles.get(id) ?? extra.title } : {},
        ...extra?.createdAt !== undefined ? { createdAt: extra.createdAt } : {},
        lastActivityAt: feedItem?.updatedAt ?? (mtime > 0 ? Math.round(mtime) : undefined),
        workspacePath: localEntry ? localEntry.workspacePath : (sharedEntry ? sharedEntry.workspacePath : undefined),
        sizeBytes: localEntry ? localEntry.size : (sharedEntry ? sharedEntry.size : undefined),
        running: feedItem?.running === true,
        archived: archived.has(id),
        sync,
        local: localEntry ? { size: localEntry.size, mtime: Math.round(localEntry.mtime) } : null,
        shared: sharedEntry ? { size: sharedEntry.size, mtime: Math.round(sharedEntry.mtime) } : null,
      });
    }
    rows.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0) || a.id.localeCompare(b.id));
    const counts = { synced: 0, behind: 0, missing: 0, 'remote-only': 0, total: rows.length };
    for (const row of rows) counts[row.sync] += 1;
    const value = {
      targetDir: target,
      configured: this.readConfig().targetDir.trim() !== '',
      rows,
      counts,
    };
    this.sessionsCache = { at: now, value };
    return value;
  }

  /** Last-activity / running facts from the host session feed, when present. */
  feedSessions() {
    try {
      const feed = this.ctx.get('sessionController');
      if (feed === undefined || typeof feed.list !== 'function') return null;
      const response = feed.list({});
      const items = response && Array.isArray(response.items) ? response.items : [];
      const out = new Map();
      for (const item of items) {
        const id = canonicalSessionId(item?.sessionId);
        if (id !== '') out.set(id, item);
      }
      return out;
    } catch {
      return null;
    }
  }

  /** Ids the workspace registry marks archived, canonicalised. */
  archivedSessionIds() {
    try {
      const registry = this.ctx.get('workspaceRegistry');
      const raw = registry ? registry.archivedSessionIds : undefined;
      if (raw === undefined) return new Set();
      const out = new Set();
      for (const id of raw) {
        const canonical = canonicalSessionId(id);
        if (canonical !== '') out.add(canonical);
      }
      return out;
    } catch {
      return new Set();
    }
  }
}

export default SessionRelayService;
