// dsh-session-relay: relay DSH session history between machines and
// bootstrap workspaces on first pull.
//
// Sessions live in $DSH_HOME/sessions/<encoded-workspace>/session-<id>/,
// attachments in $DSH_HOME/attachments/. The relay mirrors these to a
// targetDir that is shared through a cloud folder or NAS. On pull it also
// creates workspaces that are missing locally (git clone when repo is set).
//
// The Settings page panel (lib/client.js) talks to this plugin through
// loopback-only HTTP routes registered on ctx.webServer; configuration is
// written through ctx.settings so it lands in the profile like any other
// plugin config.

import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Service } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';

export const name = 'dsh-session-relay';

// Both fields are volatile: the Settings panel edits them live and the
// service re-reads them without a remount.
export const Config = z.object({
  // Folder (iCloud Drive, 坚果云, OneDrive, NAS mount...) that carries the
  // relay between machines. Empty default: $HOME/DSH-Sync.
  targetDir: z.string().default('').volatile(),
  // Workspaces to bootstrap on pull: path must match the machine that
  // recorded the sessions, repo is cloned when the local path is missing.
  workspaces: z.array(z.object({
    name: z.string(),
    path: z.string(),
    repo: z.string().default(''),
    branch: z.string().default('main'),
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

function encodeWorkspace(absPath) {
  return `--${absPath.replace(/^\//, '').replace(/\//g, '--')}--`;
}

function decodeWorkspace(dirName) {
  if (!dirName.startsWith('--') || !dirName.endsWith('--')) return null;
  const leaf = dirName.slice(2, -2);
  return '/' + leaf.replace(/--/g, '/');
}

function sessionsRoot() {
  return join(dshHome(), 'sessions');
}

function listWorkspaceDirs() {
  return listWorkspaceDirsIn(sessionsRoot());
}

function listWorkspaceDirsIn(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => ({ dirName: e.name, absPath: decodeWorkspace(e.name) }))
    .filter((w) => w.absPath !== null);
}

function countSessions(workspaceAbsPath) {
  const root = join(sessionsRoot(), encodeWorkspace(workspaceAbsPath));
  if (!existsSync(root)) return 0;
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith('session-')).length;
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
function indexSessionDirs(root) {
  const out = new Map();
  if (!existsSync(root)) return out;
  for (const ws of readdirSync(root, { withFileTypes: true })) {
    if (!ws.isDirectory()) continue;
    const wdir = join(root, ws.name);
    let entries;
    try { entries = readdirSync(wdir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('session-')) continue;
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
      out.set(entry.name, {
        id: entry.name,
        workspace: ws.name,
        workspacePath: decodeWorkspace(ws.name),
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
    path: typeof w.path === 'string' ? w.path : '',
    repo: typeof w.repo === 'string' ? w.repo : '',
    branch: typeof w.branch === 'string' ? w.branch : 'main',
  }));
}

// Mirror src onto dest like `rsync -a --delete`, with a Node fallback.
function mirror(src, dest) {
  return new Promise((res, rej) => {
    if (!existsSync(src)) return res(null); // nothing to sync
    mkdirSync(dest, { recursive: true });
    execFile('rsync', [
      '-a', '--delete',
      '--exclude=.DS_Store', '--exclude=*.lock', '--exclude=session.lock',
      join(src, '/'), join(dest, '/'),
    ], (err, stdout) => {
      if (!err) return res('ok');
      try { mirrorNode(src, dest); res('node-fallback'); } catch (e) { rej(e); }
    });
  });
}

function mirrorNode(src, dest) {
  if (!existsSync(src)) return;
  mkdirSync(dest, { recursive: true });
  const wanted = new Set();
  const excluded = (name) => name === '.DS_Store' || name.endsWith('.lock');
  const walk = (s, d) => {
    for (const e of readdirSync(s, { withFileTypes: true })) {
      const sp = join(s, e.name);
      const dp = join(d, e.name);
      if (e.isDirectory()) {
        if (excluded(e.name)) continue;
        mkdirSync(dp, { recursive: true }); walk(sp, dp);
      }
      else if (!e.name.startsWith('.') && !excluded(e.name)) {
        copyFileSync(sp, dp);
        wanted.add(dp.replace(dest + '/', ''));
      }
    }
  };
  walk(src, dest);
  // delete extra entries under dest
  const prune = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const dp = join(d, e.name);
      const rel = dp.replace(dest + '/', '');
      if (e.isDirectory()) { prune(dp); }
      else if (!wanted.has(rel) && !e.name.startsWith('.') && !excluded(e.name)) rmSync(dp, { force: true });
    }
  };
  prune(dest);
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
    await sub.settings.update('session-relay', patch, input ? input.expectedRevision : undefined);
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
   * is no destination to mirror into, and silently falling back to the default
   * folder would push a machine's sessions somewhere the user never chose.
   */
  requireTarget() {
    if (this.readConfig().targetDir.trim() === '') {
      throw new Error('尚未设置接力文件夹目录：请先在「设置 → 会话接力 → 功能设置」中填写并保存接力文件夹路径。');
    }
    return this.targetDir();
  }

  // Push: local sessions -> shared folder (run on the machine you leave).
  async push() {
    const target = this.requireTarget();
    const jobs = ['sessions', 'attachments'].map((name) =>
      mirror(join(dshHome(), name), join(target, name)));
    const [s, a] = await Promise.all(jobs);
    this.sessionsCache.at = 0;
    return {
      targetDir: target,
      mode: s === 'node-fallback' && a === 'node-fallback' ? 'node-fallback' : 'rsync',
      detail: `${basename(target)}/sessions + attachments 已推送(${s ? 'ok' : 'skipped'},${a ? 'ok' : 'skipped'})`,
    };
  }

  // Bootstrap configured workspaces that do not exist locally yet.
  async bootstrapWorkspaces() {
    const results = [];
    for (const ws of this.readConfig().workspaces) {
      const path = expand(ws.path);
      if (!path) { results.push({ name: ws.name, path: '', status: 'invalid' }); continue; }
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
    // Workspaces referenced by synced sessions but not configured:
    for (const w of listWorkspaceDirs()) {
      if (!existsSync(w.absPath)) {
        try {
          mkdirSync(w.absPath, { recursive: true });
          results.push({ name: basename(w.absPath), path: w.absPath, status: 'created-unconfigured' });
        } catch { /* ignore */ }
      }
    }
    return results;
  }

  // Pull: shared folder -> local sessions, then bootstrap workspaces.
  async pull() {
    const target = this.requireTarget();
    const localBefore = listWorkspaceDirs().map((w) => w.dirName);
    const [s, a] = await Promise.all([
      mirror(join(target, 'sessions'), join(dshHome(), 'sessions')),
      mirror(join(target, 'attachments'), join(dshHome(), 'attachments')),
    ]);
    this.sessionsCache.at = 0;
    const boot = await this.bootstrapWorkspaces();
    const localAfter = listWorkspaceDirs();
    const added = localAfter.filter((w) => !localBefore.includes(w.dirName)).map((w) => decodeWorkspace(w.dirName));
    return {
      targetDir: target,
      mode: s === 'node-fallback' && a === 'node-fallback' ? 'node-fallback' : 'rsync',
      workspacesBootstrapped: boot,
      sessionsNowAvailable: added.map((p) => ({ workspace: p, sessions: countSessions(p) })),
      localWorkspaces: localAfter.length,
    };
  }

  status() {
    const target = this.targetDir();
    const shared = listWorkspaceDirsIn(join(target, 'sessions'));
    const mapped = new Set();
    for (const ws of this.readConfig().workspaces) {
      try { mapped.add(expand(ws.path)); } catch { /* ignore malformed entries */ }
    }
    return {
      targetDir: target,
      configured: this.readConfig().targetDir.trim() !== '',
      sharedExists: existsSync(join(target, 'sessions')),
      sharedSessionDirs: shared,
      localWorkspaces: listWorkspaceDirs().map((w) => ({
        path: w.absPath, sessions: countSessions(w.absPath), mapped: mapped.has(w.absPath),
      })),
      configuredWorkspaces: this.readConfig().workspaces.map((ws) => ({
        name: ws.name, path: ws.path, exists: existsSync(expand(ws.path)), repo: !!ws.repo,
      })),
    };
  }

  /**
   * Session inventory with per-session relay state: the union of the local
   * sessions root and the relay folder's sessions root, titled from the
   * projection cache and ordered by last activity. Cached for a few seconds so
   * opening the panel is cheap; push/pull drop the cache.
   */
  sessions() {
    const now = Date.now();
    if (this.sessionsCache.value !== null && now - this.sessionsCache.at < 15000) {
      return this.sessionsCache.value;
    }
    const target = this.targetDir();
    const local = indexSessionDirs(join(dshHome(), 'sessions'));
    const shared = indexSessionDirs(join(target, 'sessions'));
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
      rows.push({
        id,
        ...(titles.get(id) ?? extra?.title) !== undefined ? { title: titles.get(id) ?? extra.title } : {},
        ...extra?.createdAt !== undefined ? { createdAt: extra.createdAt } : {},
        lastActivityAt: feedItem?.updatedAt ?? (mtime > 0 ? Math.round(mtime) : undefined),
        workspacePath: localEntry ? localEntry.workspacePath : (sharedEntry ? sharedEntry.workspacePath : undefined),
        sizeBytes: localEntry ? localEntry.size : (sharedEntry ? sharedEntry.size : undefined),
        running: feedItem?.running === true,
        archived: archived.has(id),
        sync: compareSync(localEntry, sharedEntry),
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
