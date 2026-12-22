// dsh-session-relay: relay a DSH workspace's session history between machines
// through a folder that is itself synced (iCloud Drive, 坚果云, OneDrive, NAS).
//
// The relay folder is the source of truth for what exists. `<targetDir>/sessions/<folder>`
// holds one workspace's session directory, and `<targetDir>/relay-index.json`
// records, per workspace folder, which local workspace directory each machine
// maps it to. Push replaces the relay folder with this machine's session
// directory after backing the relay side up; pull does the reverse and rewrites
// every session header's cwd to this machine's path.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { basename, isAbsolute, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectKey, readSessionHeader, rewriteSessionCwd } from './lib/relay.js';
import {
  copyDirectory, directoryStats, listBackups, pruneBackups, replaceDirectory,
  moveDirectory, safeFolderName,
} from './lib/relay.js';

// The packages DSH ships with (`@deepseek-ai/cordis`, `@deepseek-ai/schemastery`,
// `@deepseek-ai/dsh-tools`) belong to the running host. Importing them by bare
// name would resolve this repository's own copies first whenever the plugin is
// linked from a checkout, which leaves the plugin running on a second, older
// copy of Cordis and of the tool schema. So resolve them from the host install
// when it is known (`DSH_INSTALL_DIR` is exported by DSH), and fall back to the
// bare specifier for plain `node --test` runs outside the host.
const hostPackages = new Map([
  ['@deepseek-ai/cordis', 'lib/index.js'],
  ['@deepseek-ai/schemastery', 'lib/index.mjs'],
  ['@deepseek-ai/dsh-tools', 'lib/index.js'],
]);

async function importHostPackage(name) {
  const install = process.env.DSH_INSTALL_DIR;
  const entry = hostPackages.get(name);
  if (install && entry) {
    try {
      return await import(pathToFileURL(`${install}/node_modules/${name}/${entry}`).href);
    } catch {
      // The host layout changed, or the package is not shipped there: fall back.
    }
  }
  return import(name);
}

const { Service } = await importHostPackage('@deepseek-ai/cordis');
const { default: z } = await importHostPackage('@deepseek-ai/schemastery');
const { defineTool } = await importHostPackage('@deepseek-ai/dsh-tools');

const directoryName = (value) => {
  const parts = String(value || '').split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : String(value || '').trim();
};

const Config = z.object({
  // Folder (iCloud Drive, 坚果云, OneDrive, NAS mount...) that carries the relay
  // between machines. Empty until the user picks one.
  targetDir: z.string().default('').volatile(),
  // Identity shown next to this machine's slot in the relay index.
  machineName: z.string().default('').volatile(),
  machineId: z.string().default('').volatile(),
  // Legacy (pre-index) mapping list. Read once to seed the relay index, then
  // cleared; the panel never edits it.
  workspaces: z.array(z.object({
    name: z.string(),
    localPath: z.string().default(''),
    repo: z.string().default(''),
    branch: z.string().default('main'),
    relayPath: z.string().default(''),
    source: z.string().default(''),
    path: z.string().default(''),
  })).default([]).volatile(),
});

const API_ROOT = '/api/session-relay';
const SETTINGS_NS = 'session-relay';
const INDEX_FILE = 'relay-index.json';
const INDEX_VERSION = 1;
const SESSIONS_DIR = 'sessions';
const BACKUP_DIR = '.backup';
const BACKUP_KEEP = 10;
// Long enough for a sentence, short enough to stay on one line in a card.
const NOTE_LIMIT = 200;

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
 * Build a random machine id in the 32-character alphabet that has no look-alike
 * pairs (no I/L/0/O/1), so a code can be read out loud and typed on another machine.
 * @param {number} [length] - number of characters (default 8).
 * @returns {string}
 */
function generateMachineId(length = 8) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const out = [];
  for (let index = 0; index < length; index += 1) {
    out.push(alphabet[Math.floor(Math.random() * alphabet.length)]);
  }
  return out.join('');
}

function plain(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(plain);
  const out = {};
  for (const [key, item] of Object.entries(value)) out[key] = plain(item);
  return out;
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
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

function renderJson(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

class SessionRelayService extends Service {
  static Config = Config;

  constructor(ctx, config) {
    super(ctx, 'sessionRelay');
    this.config = config;
    // Per-workspace locks: a second push while a first is still copying would
    // otherwise interleave two folder swaps.
    this.jobs = new Map();
    // Set once the settings context arrives; identity minting writes through it.
    this.settingsCtx = undefined;
    this.installTools(ctx);
    this.installHttp(ctx);
  }

  // ---- config ------------------------------------------------------------

  /**
   * The settings service's descriptor for this plugin. Its `value` is the live
   * config: Cordis hands the plugin a snapshot at activation and a volatile
   * settings edit replaces the fiber's effective config rather than mutating
   * that snapshot, so the snapshot alone goes stale after a save.
   * @returns {object | null} the descriptor, or null before settings arrives.
   */
  descriptor() {
    try {
      return this.settingsCtx?.describe?.().find((row) => row.ns === SETTINGS_NS) ?? null;
    } catch { return null; }
  }

  readConfig() {
    const live = this.descriptor();
    const source = live && live.value !== undefined && live.value !== null ? live.value : this.config;
    const raw = plain(source) || {};
    // `~/…` is what the panel's placeholder shows and what a hand-written
    // config uses, but every caller below compares against real paths, so the
    // stored spelling is expanded once here.
    return {
      targetDir: typeof raw.targetDir === 'string' ? expand(raw.targetDir.trim()) : '',
      machineName: typeof raw.machineName === 'string' ? raw.machineName.trim() : '',
      machineId: typeof raw.machineId === 'string' ? raw.machineId.trim().toUpperCase() : '',
      workspaces: Array.isArray(raw.workspaces) ? plain(raw.workspaces) : [],
    };
  }

  /**
   * The config with a machine id and name filled in. Both are minted on first
   * use and persisted, so enabling the feature is one step, not three.
   * @returns {Promise<object>} config with identity.
   */
  async identity() {
    const config = this.readConfig();
    const patch = {};
    if (config.machineId === '') patch.machineId = generateMachineId();
    if (config.machineName === '') patch.machineName = hostname();
    if (Object.keys(patch).length === 0) return config;
    try {
      await this.settingsCtx?.update(SETTINGS_NS, patch);
    } catch { /* read-only fallback */ }
    return { ...config, ...patch };
  }

  async describeConfig() {
    const config = await this.identity();
    const descriptor = this.descriptor();
    return {
      config,
      revision: descriptor ? descriptor.revision : 0,
      schema: descriptor ? descriptor.schema : undefined,
    };
  }

  async writeConfig(input) {
    const patch = input && typeof input.patch === 'object' && input.patch !== null ? input.patch : {};
    const next = { ...patch };
    if (typeof next.machineId === 'string') next.machineId = next.machineId.trim().toUpperCase();
    if (typeof next.targetDir === 'string') next.targetDir = next.targetDir.trim();
    await this.settingsCtx?.update(SETTINGS_NS, next, input ? input.expectedRevision : undefined);
    const descriptor = this.descriptor();
    return { config: this.readConfig(), revision: descriptor ? descriptor.revision : 0 };
  }

  // ---- relay index -------------------------------------------------------

  sessionsRoot(target) {
    return join(target, SESSIONS_DIR);
  }

  backupRoot(target, folder) {
    return join(target, BACKUP_DIR, folder);
  }

  indexFile(target) {
    return join(target, INDEX_FILE);
  }

  /** Folder names present under `<target>/sessions`, sorted. */
  listFolders(target) {
    const root = this.sessionsRoot(target);
    if (!existsSync(root)) return [];
    try {
      return readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map((entry) => entry.name)
        .sort();
    } catch { return []; }
  }

  defaultIndex(target, now = new Date()) {
    const at = now.toISOString();
    return {
      version: INDEX_VERSION,
      createdAt: at,
      updatedAt: at,
      workspaces: this.listFolders(target).map((folder) => ({ folder, createdAt: at, hosts: {} })),
    };
  }

  /**
   * Read the relay index, creating a default one when it is missing. A corrupt
   * file is reported, never silently overwritten.
   * @returns {Promise<{ index: object | null, created: boolean, error: string }>}
   */
  async loadIndex(target) {
    if (typeof target !== 'string' || target === '') {
      return { index: null, created: false, error: '还没有设定接力文件夹。' };
    }
    if (!existsSync(target)) {
      return { index: null, created: false, error: `接力文件夹不存在：${target}` };
    }
    const path = this.indexFile(target);
    if (!existsSync(path)) {
      const index = this.defaultIndex(target);
      try {
        await this.writeIndex(target, index);
        return { index, created: true, error: '' };
      } catch (error) {
        return { index, created: false, error: `无法创建索引文件：${messageOf(error)}` };
      }
    }
    let raw;
    try { raw = JSON.parse(readFileSync(path, 'utf8')); }
    catch { return { index: null, created: false, error: `索引文件不是有效的 JSON：${path}` }; }
    if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.workspaces)) {
      return { index: null, created: false, error: `索引文件缺少 workspaces 列表：${path}` };
    }
    return { index: raw, created: false, error: '' };
  }

  /**
   * Write the relay index atomically: a temp file next to the target, then a
   * rename, so a copy interrupted mid-write cannot leave half a JSON file behind.
   */
  async writeIndex(target, index, now = new Date()) {
    const path = this.indexFile(target);
    mkdirSync(target, { recursive: true });
    const next = { ...index, updatedAt: now.toISOString() };
    const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    let last;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try { await rename(temp, path); return; }
      catch (error) {
        last = error;
        const code = error && typeof error === 'object' ? error.code : '';
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break;
        await new Promise((resolve) => setTimeout(resolve, 30 * (attempt + 1)));
      }
    }
    throw last;
  }

  /**
   * Fold the legacy `workspaces[]` config into an index: each old mapping
   * becomes a folder whose slot for the current machine points at its session
   * directory. The legacy list spelled the project directory, so it is encoded
   * into the session directory the Host actually stores sessions under.
   * @returns {{ added: number, mapped: number }}
   */
  seedFromLegacy(index, config, machineId) {
    const now = new Date().toISOString();
    const known = new Set(index.workspaces.map((row) => row.folder));
    let added = 0;
    let mapped = 0;
    for (const mapping of config.workspaces) {
      const folder = safeFolderName(mapping.name);
      if (folder === '') continue;
      if (!known.has(folder)) {
        index.workspaces.push({ folder, createdAt: now, hosts: {} });
        known.add(folder);
        added += 1;
      }
      const row = index.workspaces.find((item) => item.folder === folder);
      // A legacy `localPath` was already a session directory; `path` was the
      // project directory and has to be encoded into one.
      const legacySessionDir = typeof mapping.localPath === 'string' ? mapping.localPath.trim() : '';
      const legacyProjectPath = typeof mapping.path === 'string' ? mapping.path.trim() : '';
      const localPath = legacySessionDir !== ''
        ? legacySessionDir
        : (legacyProjectPath !== '' ? join(sessionsRoot(), projectKey(expand(legacyProjectPath))) : '');
      // The legacy `path` is the project directory; a session directory given
      // directly has to be resolved through the registry.
      if (localPath !== '' && row.hosts[machineId] === undefined) {
        const projectPath = legacyProjectPath !== ''
          ? expand(legacyProjectPath)
          : this.lookupProjectPath(localPath);
        row.hosts[machineId] = {
          name: config.machineName,
          localPath,
          ...(projectPath === '' ? {} : { projectPath }),
          updatedAt: now,
        };
        mapped += 1;
      }
    }
    return { added, mapped };
  }

  /**
   * The index with the current machine's slot materialised, and with the legacy
   * mapping list folded in once. Every read path goes through here, so the
   * panel never has to care where a workspace came from.
   * @returns {Promise<{ index: object | null, created: boolean, error: string, machineId: string }>}
   */
  async readWorkspaces() {
    const config = await this.identity();
    const { index, created, error } = await this.loadIndex(config.targetDir);
    if (index === null) return { index, created, error, machineId: config.machineId };
    if (config.machineId !== '' && config.workspaces.length > 0) {
      const { added, mapped } = this.seedFromLegacy(index, config, config.machineId);
      if (added > 0 || mapped > 0) {
        await this.writeIndex(config.targetDir, index).catch(() => {});
        // The legacy list has been folded in; drop it so the panel is the only
        // writer from here on.
        await this.settingsCtx?.update(SETTINGS_NS, { workspaces: [] }).catch((reason) => {
          this.ctx?.logger?.warn?.(`session-relay: legacy workspace list could not be cleared: ${messageOf(reason)}`);
        });
      }
    }
    // Index files written before `localPath` meant a session directory hold a
    // project directory, and before `projectPath` existed at all. Normalize and
    // backfill once; both checks are idempotent.
    let touched = false;
    if (config.machineId !== '' && this.normalizeLegacyLocalPaths(index, config.machineId)) touched = true;
    if (this.backfillProjectPaths(index)) touched = true;
    if (touched) await this.writeIndex(config.targetDir, index).catch(() => {});
    // Remember the live index so projectPathForSessionDir can answer from the
    // mapping without re-reading the file.
    this.index = index;
    return { index, created, error, machineId: config.machineId };
  }

  /**
   * Rewrite a host slot that holds a project directory into the session
   * directory the Host actually uses for it.
   * @returns {boolean} whether anything changed.
   */
  normalizeLegacyLocalPaths(index, machineId) {
    const root = `${sessionsRoot()}${sep}`;
    let changed = false;
    for (const row of index.workspaces) {
      const host = row.hosts[machineId];
      if (host === undefined || typeof host.localPath !== 'string') continue;
      const current = expand(host.localPath).trim();
      if (current === '' || current.startsWith(root)) continue;
      try {
        const projectPath = current;
        host.localPath = join(sessionsRoot(), projectKey(projectPath));
        if (typeof host.projectPath !== 'string' || host.projectPath === '') host.projectPath = projectPath;
        changed = true;
      } catch { /* not a project path; leave it as written */ }
    }
    return changed;
  }

  /**
   * Fill in `projectPath` on slots written before the field existed, using the
   * registry lookup that is still available today.
   * @returns {boolean} whether anything changed.
   */
  backfillProjectPaths(index) {
    let changed = false;
    for (const row of index.workspaces) {
      for (const host of Object.values(row.hosts ?? {})) {
        if (typeof host.projectPath === 'string' && host.projectPath !== '') continue;
        const found = this.lookupProjectPath(String(host.localPath ?? ''));
        if (found === '') continue;
        host.projectPath = found;
        changed = true;
      }
    }
    return changed;
  }

  /**
   * This machine's session directories, for the mapping dialog's picker. These
   * are the buckets push and pull read and write, so the panel must offer
   * exactly the directories the Host uses.
   * @returns {{ rows: { title: string, path: string }[] }}
   */
  localWorkspaces() {
    const root = sessionsRoot();
    let names;
    try {
      names = readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch { names = []; }
    let registry;
    try { registry = this.ctx.get('workspaceRegistry'); } catch { registry = undefined; }
    let workspaces = [];
    try {
      if (registry !== undefined && typeof registry.list === 'function') workspaces = registry.list();
    } catch { workspaces = []; }
    // Label each directory with the workspace it belongs to, so the list says
    // `casz` rather than an encoded name.
    const titles = new Map();
    for (const item of workspaces) {
      const path = String(item.path ?? '');
      if (path === '') continue;
      try { titles.set(projectKey(path), String(item.title ?? '')); } catch { /* unreachable */ }
    }
    return {
      rows: names
        .map((name) => ({
          title: titles.get(name) ?? name,
          path: join(root, name),
          // Straight from the registry: the picker is how a new mapping gets
          // its project path, so it must not depend on the index holding one.
          projectPath: this.lookupProjectPath(join(root, name)),
        }))
        .sort((a, b) => a.title.localeCompare(b.title)),
    };
  }

  /**
   * Every folder known to the index, plus the live size of its local and relay
   * sides for this machine.
   */
  async workspaces() {
    const config = await this.identity();
    const target = config.targetDir;
    const { index, created, error, machineId } = await this.readWorkspaces();
    // Read the revision after every write this call may have made (identity
    // minting, legacy migration), so a caller can save against a fresh one.
    const descriptor = this.descriptor();
    const revision = descriptor ? descriptor.revision : 0;
    if (index === null) {
      return {
        targetDir: target, machineId, machineName: config.machineName,
        exists: false, writable: false, created, error, indexPath: this.indexFile(target), revision, rows: [],
      };
    }
    const rows = index.workspaces.map((row) => {
      const host = machineId === '' ? undefined : row.hosts[machineId];
      const localPath = host ? host.localPath : '';
      const relayPath = join(target, SESSIONS_DIR, row.folder);
      return {
        folder: row.folder,
        // A free-text description of the relay folder, shared by every machine
        // that maps it: "主项目 · 前端" is easier to scan than a bucket name.
        note: typeof row.note === 'string' ? row.note : '',
        localPath,
        projectPath: host && typeof host.projectPath === 'string' ? host.projectPath : '',
        relayPath,
        mapped: host !== undefined && host.localPath !== '',
        local: directoryStats(localPath),
        relay: directoryStats(relayPath),
        updatedAt: host ? host.updatedAt : '',
        lastPush: host ? host.lastPush : '',
        lastPull: host ? host.lastPull : '',
        hosts: Object.entries(row.hosts).map(([id, value]) => ({
          machineId: id,
          name: value.name || '',
          localPath: value.localPath || '',
          lastPush: value.lastPush || '',
          lastPull: value.lastPull || '',
        })),
      };
    });
    // Two pools the cards can act on directly: local session directories that
    // nothing maps yet (push one to create its mapping) and relay folders the
    // index does not know (pull one to create its mapping).
    const mappedLocal = new Set(rows.filter((row) => row.mapped).map((row) => row.localPath));
    const mappedFolders = new Set(rows.map((row) => row.folder));
    const localOnly = this.localWorkspaces().rows
      .filter((entry) => !mappedLocal.has(entry.path))
      .map((entry) => ({
        folder: safeFolderName(entry.title || directoryName(entry.path)) || directoryName(entry.path),
        path: entry.path,
        title: entry.title,
        projectPath: entry.projectPath,
        ...directoryStats(entry.path),
      }));
    const relayRoot = join(target, SESSIONS_DIR);
    const relayOnly = this.listSessionDirs(relayRoot)
      .filter((name) => !mappedFolders.has(name))
      .map((name) => {
        const path = join(relayRoot, name);
        // Carry the folder note over so pull-and-map can keep it.
        return { folder: name, note: this.folderNote(index, name), path, ...directoryStats(path) };
      });
    return {
      targetDir: target, machineId, machineName: config.machineName,
      exists: true, writable: this.isWritable(target), created, error: '', indexPath: this.indexFile(target),
      revision, rows, localOnly, relayOnly,
    };
  }

  /** Whether a probe directory can be created in `dir` (a read-only sync client says no). */
  isWritable(dir) {
    if (typeof dir !== 'string' || dir === '' || !existsSync(dir)) return false;
    const probe = join(dir, `.relay-write-test-${process.pid}`);
    try {
      mkdirSync(probe, { recursive: true });
      rmSync(probe, { recursive: true, force: true });
      return true;
    } catch { return false; }
  }

  /**
   * Create the relay layout on demand: the folder itself, `sessions/`,
   * `.backup/`, and `relay-index.json`. Folders already sitting under
   * `sessions/` are folded into the index, so an index written by another
   * machine (or by hand) is completed rather than replaced.
   *
   * Idempotent: running it again only reports what was already in place, so the
   * panel can offer it as a plain "initialize" button without a confirm step.
   * @returns {Promise<object>}
   */
  async initialize() {
    const config = await this.identity();
    if (config.targetDir === '') throw new Error('还没有设定接力文件夹。');
    const target = expand(config.targetDir);
    const created = [];
    const ensure = (dir, label) => {
      if (existsSync(dir)) return;
      mkdirSync(dir, { recursive: true });
      created.push(label);
    };
    ensure(target, '.');
    ensure(this.sessionsRoot(target), SESSIONS_DIR);
    ensure(join(target, BACKUP_DIR), BACKUP_DIR);
    // `readWorkspaces` writes a default index built from the folders already on
    // disk and folds in the legacy mapping list; the reconciliation below only
    // adds folders it still never saw.
    const { index, created: indexCreated, error } = await this.readWorkspaces();
    if (index === null) throw new Error(error !== '' ? error : '接力索引不可用。');
    const known = new Set(index.workspaces.map((row) => row.folder));
    const added = [];
    for (const folder of this.listFolders(target)) {
      if (known.has(folder)) continue;
      index.workspaces.push({ folder, createdAt: new Date().toISOString(), hosts: {} });
      known.add(folder);
      added.push(folder);
    }
    if (indexCreated || added.length > 0) await this.writeIndex(target, index);
    const writable = this.isWritable(target);
    return {
      targetDir: target,
      indexPath: this.indexFile(target),
      created,
      added,
      folders: index.workspaces.length,
      writable,
      initialized: writable && existsSync(this.indexFile(target)),
    };
  }

  /**
   * Rename a workspace folder on the relay side: `sessions/<folder>` and
   * `.backup/<folder>` move to the new name and the index entry follows, so
   * every machine reads the new name after its next index pull. The local
   * session directory is untouched — only the relay-side name changes.
   */
  async renameWorkspace(input) {
    let folder = '';
    let next = '';
    try { folder = safeFolderName(String(input?.folder ?? '')); } catch { folder = ''; }
    try { next = safeFolderName(String(input?.next ?? '')); } catch { next = ''; }
    if (folder === '') throw new Error('工作区目录名称无效。');
    if (next === '') throw new Error('新的接力目录名称无效。');
    const config = await this.identity();
    if (config.targetDir === '') throw new Error('还没有设定接力文件夹。');
    if (folder === next) return { folder: next, from: folder, changed: false, moved: [], relayPath: this.relayBucket(config.targetDir, next) };
    const { index } = await this.readWorkspaces();
    if (index === null) throw new Error('接力索引不可用。');
    const row = index.workspaces.find((item) => item.folder === folder);
    if (row === undefined) throw new Error(`索引里没有这个工作区：${folder}`);
    if (index.workspaces.some((item) => item.folder === next)) {
      throw new Error(`索引里已经有这个名称：${next}`);
    }
    const from = this.relayBucket(config.targetDir, folder);
    const to = this.relayBucket(config.targetDir, next);
    if (existsSync(to)) throw new Error(`接力目录里已经有这个文件夹：${next}`);
    const backupFrom = this.backupRoot(config.targetDir, folder);
    const backupTo = this.backupRoot(config.targetDir, next);
    const moved = [];
    let sessionsMoved = false;
    try {
      if (existsSync(from)) {
        await moveDirectory(from, to);
        sessionsMoved = true;
        moved.push(SESSIONS_DIR);
      }
      if (existsSync(backupFrom)) {
        await moveDirectory(backupFrom, backupTo);
        moved.push(BACKUP_DIR);
      }
    } catch (error) {
      // Put the relay folder back when only part of the rename landed, so a
      // failure never leaves the index pointing at a directory that is gone.
      if (sessionsMoved && !existsSync(from)) {
        try { await moveDirectory(to, from); } catch { /* report the original error */ }
      }
      throw error;
    }
    row.folder = next;
    await this.writeIndex(config.targetDir, index);
    return { folder: next, from: folder, changed: true, moved, relayPath: to };
  }

  /**
   * Add a folder mapping for this machine: `<target>/sessions/<folder>` ↔ `localPath`.
   */
  async addWorkspace(input) {
    let folder = '';
    try { folder = safeFolderName(String(input?.folder ?? '')); } catch { folder = ''; }
    const localPath = expand(String(input?.localPath ?? '')).trim();
    const projectPath = expand(String(input?.projectPath ?? '')).trim();
    // Optional: a description typed while creating the mapping. An empty value
    // leaves an existing note alone so a re-map never wipes it; clearing is the
    // note endpoint's job.
    const note = typeof input?.note === 'string' ? input.note.trim().slice(0, NOTE_LIMIT) : '';
    if (folder === '') throw new Error('工作区目录名称无效。');
    if (localPath === '') throw new Error('本机工作区路径无效。');
    if (!isAbsolute(localPath)) throw new Error('本机工作区路径必须是绝对路径。');
    if (projectPath !== '' && !isAbsolute(projectPath)) throw new Error('项目路径必须是绝对路径。');
    // The index stores the Host's session directory for the workspace. A
    // project directory here would be encoded again by localBucket() and point
    // at a directory the Host never writes to.
    if (!localPath.startsWith(`${sessionsRoot()}${sep}`)) {
      throw new Error(`本机工作区路径要在会话目录下：${sessionsRoot()}`);
    }
    // A session directory is an opaque bucket; the project path it belongs to
    // is kept beside it so pull does not have to ask the registry every time.
    // The project path is whatever the mapping says it is: the registry is the
    // fallback when the mapping leaves it empty, never a veto over an explicit
    // choice — the card's editor lets a workspace be re-pointed at another
    // project directory on this machine.
    const config = await this.identity();
    if (config.targetDir === '') throw new Error('还没有设定接力文件夹。');
    const { index } = await this.readWorkspaces();
    if (index === null) throw new Error('接力索引不可用。');
    const now = new Date().toISOString();
    let row = index.workspaces.find((item) => item.folder === folder);
    if (row === undefined) {
      row = { folder, createdAt: now, hosts: {} };
      index.workspaces.push(row);
    }
    const previous = row.hosts[config.machineId];
    const resolvedProjectPath = projectPath !== ''
      ? projectPath
      : (previous?.projectPath ?? this.projectPathForSessionDir(localPath));
    row.hosts[config.machineId] = {
      name: config.machineName,
      localPath,
      ...(resolvedProjectPath === '' ? {} : { projectPath: resolvedProjectPath }),
      updatedAt: now,
    };
    if (note !== '') row.note = note;
    await this.writeIndex(config.targetDir, index);
    return { folder, localPath, projectPath: resolvedProjectPath, note: row.note ?? '', relayPath: join(config.targetDir, SESSIONS_DIR, folder) };
  }

  /**
   * Set or clear the description of a relay folder. The note lives on the
   * folder, not on a machine's slot, so it stays visible from every machine
   * that maps the same folder.
   * @param {{ folder: string, note: string }} input
   */
  async setWorkspaceNote(input) {
    let folder = '';
    try { folder = safeFolderName(String(input?.folder ?? '')); } catch { folder = ''; }
    const note = typeof input?.note === 'string' ? input.note.trim() : '';
    if (folder === '') throw new Error('工作区目录名称无效。');
    if (note.length > NOTE_LIMIT) throw new Error(`目录说明不能超过 ${NOTE_LIMIT} 个字符。`);
    const config = await this.identity();
    if (config.targetDir === '') throw new Error('还没有设定接力文件夹。');
    const { index } = await this.readWorkspaces();
    if (index === null) throw new Error('接力索引不可用。');
    const row = index.workspaces.find((item) => item.folder === folder);
    if (row === undefined) throw new Error('接力索引里没有这个目录。');
    if (note === '') delete row.note;
    else row.note = note;
    await this.writeIndex(config.targetDir, index);
    return { folder, note };
  }

  /**
   * Drop this machine's slot from a folder, and drop the folder from the index
   * when no machine maps it any more.
   */
  async removeWorkspace(input) {
    let folder = '';
    try { folder = safeFolderName(String(input?.folder ?? '')); } catch { folder = ''; }
    if (folder === '') throw new Error('工作区目录名称无效。');
    const config = await this.identity();
    if (config.targetDir === '') throw new Error('还没有设定接力文件夹。');
    const { index } = await this.readWorkspaces();
    if (index === null) throw new Error('接力索引不可用。');
    const position = index.workspaces.findIndex((item) => item.folder === folder);
    if (position < 0) throw new Error(`索引里没有这个工作区：${folder}`);
    delete index.workspaces[position].hosts[config.machineId];
    if (Object.keys(index.workspaces[position].hosts).length === 0) {
      index.workspaces.splice(position, 1);
    }
    await this.writeIndex(config.targetDir, index);
    return { folder, removed: true };
  }

  // ---- push / pull -------------------------------------------------------

  async requireTarget() {
    const config = await this.identity();
    if (config.targetDir === '') throw new Error('还没有设定接力文件夹。');
    const target = expand(config.targetDir);
    if (!existsSync(target)) throw new Error(`接力文件夹不存在：${target}`);
    return { ...config, targetDir: target };
  }

  /**
   * This machine's session directory for a workspace. The index stores the
   * directory itself, not the project directory it was encoded from, so the
   * bucket is the path as written — a project path would be encoded here and
   * land on a directory the Host does not use.
   * @param {{ localPath: string }} mapping
   * @returns {string}
   */
  localBucket(mapping) {
    return expand(mapping.localPath).trim();
  }

  /**
   * The project directory a session directory belongs to. The Host derives a
   * session directory from the project path, so the registry is the authority:
   * encode each workspace's path and match the directory name. A path is not
   * decodable from its name (separators and `-` are indistinguishable), so
   * this lookup is the only reliable way back.
   * @param {string} sessionDir
   * @returns {string} the project directory, or '' when the Host does not own it.
   */
  projectPathForSessionDir(sessionDir) {
    const fromRegistry = this.lookupProjectPath(sessionDir);
    if (fromRegistry !== '') return fromRegistry;
    // Older indexes carry no project path. Fall back to the mapping's own
    // record of it, which is what pull needs when the workspace is no longer
    // registered on this Host.
    for (const row of this.index?.workspaces ?? []) {
      for (const host of Object.values(row.hosts ?? {})) {
        if (String(host.localPath ?? '') === sessionDir && typeof host.projectPath === 'string') {
          return host.projectPath;
        }
      }
    }
    return '';
  }

  /** The project path the registry reports for a session directory, or ''. */
  lookupProjectPath(sessionDir) {
    let registry;
    try { registry = this.ctx.get('workspaceRegistry'); } catch { registry = undefined; }
    if (registry === undefined || typeof registry.list !== 'function') return '';
    let workspaces;
    try { workspaces = registry.list(); } catch { return ''; }
    const name = basename(sessionDir);
    for (const item of workspaces) {
      const path = String(item.path ?? '');
      if (path === '') continue;
      try { if (projectKey(path) === name) return path; } catch { /* unreachable */ }
    }
    return '';
  }

  /** The relay directory a folder owns. */
  relayBucket(target, folder) {
    return join(target, SESSIONS_DIR, folder);
  }

  listSessionDirs(dir) {
    if (!existsSync(dir)) return [];
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch { return []; }
  }

  /** The description stored on a folder, or an empty string. */
  folderNote(index, folder) {
    const row = index === null ? undefined : index.workspaces.find((item) => item.folder === folder);
    return row !== undefined && typeof row.note === 'string' ? row.note : '';
  }

  /** Whether the Host currently holds this Session live (open in a client, running, ...). */
  isLive(id) {
    const live = this.ctx.get('sessions');
    if (live === undefined || typeof live.get !== 'function') return false;
    for (const spelling of [id, id.startsWith('session-') ? id.slice(8) : `session-${id}`]) {
      try { if (live.get(spelling) !== undefined) return true; } catch { /* ignore */ }
    }
    return false;
  }

  /**
   * Whether any session directory under `dir` is live: a directory name, or
   * the id in its header, held by the Host.
   */
  async hasLiveSession(dir) {
    for (const name of this.listSessionDirs(dir)) {
      if (this.isLive(name)) return true;
      let header = null;
      try { header = await readSessionHeader(join(dir, name)); } catch { header = null; }
      // An unreadable header is not proof of being live.
      if (header !== null && this.isLive(header.id)) return true;
    }
    return false;
  }

  /** Run `work` under a per-workspace lock. */
  async withLock(folder, work) {
    while (this.jobs.has(folder)) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    let release = () => {};
    const gate = new Promise((resolve) => { release = resolve; });
    this.jobs.set(folder, gate);
    try {
      return await work();
    } finally {
      this.jobs.delete(folder);
      release();
    }
  }

  /**
   * Allocate a backup directory for one side of a swap:
   * `<target>/.backup/<folder>/<machineId>_<PUSH|PULL>_<YYYYMMDD-HHmmss>`.
   */
  allocateBackup(target, folder, direction, machineId) {
    const root = this.backupRoot(target, folder);
    mkdirSync(root, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    let name = `${machineId}_${direction}_${stamp}`;
    let suffix = 0;
    while (existsSync(join(root, name))) {
      suffix += 1;
      name = `${machineId}_${direction}_${stamp}-${suffix}`;
    }
    return join(root, name);
  }

  /**
   * Push one workspace: back up the relay side, then replace it with this
   * machine's session directory.
   */
  async pushOne(config, mapping) {
    const local = this.localBucket(mapping);
    const relay = this.relayBucket(config.targetDir, mapping.folder);
    const result = { folder: mapping.folder, ok: false, sessions: 0, bytes: 0, backup: '', error: '' };
    return this.withLock(mapping.folder, async () => {
      try {
        if (!existsSync(local)) {
          result.error = '本机还没有这个工作区的会话目录。';
          return result;
        }
        const backup = this.allocateBackup(config.targetDir, mapping.folder, 'PUSH', config.machineId);
        await replaceDirectory(local, relay, { backup: existsSync(relay) ? backup : null });
        result.ok = true;
        result.backup = backup;
        result.sessions = this.listSessionDirs(local).length;
        result.bytes = directoryStats(local).size;
        pruneBackups(this.backupRoot(config.targetDir, mapping.folder), BACKUP_KEEP);
        await this.touchHost(config, mapping.folder, { lastPush: new Date().toISOString() });
      } catch (error) {
        result.error = messageOf(error);
      }
      return result;
    });
  }

  /**
   * Pull one workspace: back up the local side, then replace it with the relay
   * directory, rewriting every session header's cwd to the project directory
   * this session directory belongs to.
   * A workspace with a live session is refused: replacing its directory would
   * tear the session out from under the Host.
   */
  async pullOne(config, mapping) {
    const local = this.localBucket(mapping);
    const relay = this.relayBucket(config.targetDir, mapping.folder);
    const result = {
      folder: mapping.folder, ok: false, sessions: 0, skipped: 0, bytes: 0, primed: 0, backup: '', error: '',
    };
    return this.withLock(mapping.folder, async () => {
      try {
        if (!existsSync(relay)) {
          result.error = '接力目录不存在，先推送一次。';
          return result;
        }
        if (await this.hasLiveSession(local)) {
          result.error = '这个工作区有正在运行的会话，稍后再拉取。';
          result.skipped = 1;
          return result;
        }
        const backup = this.allocateBackup(config.targetDir, mapping.folder, 'PULL', config.machineId);
        // Back the local side up before anything is touched, so a failed pull
        // still leaves the workspace with its old sessions.
        if (existsSync(local)) copyDirectory(local, backup);
        // The relay headers carry the pusher's project path. Rewriting is what
        // makes the pulled sessions land in this machine's workspace, so the
        // target has to be resolved exactly — decoding the directory name is
        // lossy and silently produces paths that do not exist.
        const cwd = this.projectPathForSessionDir(local);
        await replaceDirectory(relay, local, {
          prepare: async (staging) => {
            if (cwd === '') return;
            for (const name of this.listSessionDirs(staging)) {
              try { await rewriteSessionCwd(join(staging, name), cwd); }
              catch { /* a non-session folder is left alone */ }
            }
          },
        });
        result.ok = true;
        result.backup = backup;
        result.sessions = this.listSessionDirs(local).length;
        result.bytes = directoryStats(relay).size;
        // The pulled headers now carry this machine's project path, so the
        // projection records written on the other machine no longer match and
        // the cold session list would show every row as 未命名 until the
        // session is opened once. Repair the cache while the pull is here.
        // A display-cache repair must never fail the pull itself.
        result.primed = await this.primeProjectionCache(local).catch(() => 0);
        pruneBackups(this.backupRoot(config.targetDir, mapping.folder), BACKUP_KEEP);
        await this.touchHost(config, mapping.folder, { lastPull: new Date().toISOString() });
      } catch (error) {
        result.error = messageOf(error);
      }
      return result;
    });
  }

  /**
   * Re-checkpoint the projection cache for the sessions a pull just wrote.
   *
   * A cache record is bound to its session's lifecycle identity, and `cwd` is
   * part of that identity. A pull rewrites every header's `cwd` to this
   * machine's project path, so a record written on the other machine stops
   * matching: the cold session list reads the record by header alone, serves
   * nothing, and every row shows 未命名 until the session is opened once and
   * the cache is rewritten. Opening each pulled session through the store and
   * checkpointing it repairs the record against the new identity.
   *
   * A record that still matches is left alone. It needs no rewrite, and
   * preparing a session appends a resume marker, so skipping is also what
   * keeps a pull that did not change any path from touching the logs.
   *
   * Best effort throughout: the log is the source of truth, and a failed
   * checkpoint only costs the user one click per session.
   *
   * @param {string} dir - the local session directory a pull just replaced.
   * @returns {Promise<number>} how many sessions were re-checkpointed.
   */
  async primeProjectionCache(dir) {
    const data = this.ctx.get('sessionData');
    const cache = this.ctx.get('sessionProjectionCache');
    const sessions = this.ctx.get('sessions');
    if (data === undefined || cache === undefined || sessions === undefined) return 0;
    let primed = 0;
    for (const name of this.listSessionDirs(dir)) {
      let header = null;
      try { header = await readSessionHeader(join(dir, name)); } catch { header = null; }
      if (header === null || this.isLive(header.id)) continue;
      let current;
      try { current = cache.checkpointRowsForHeader(header); } catch { current = undefined; }
      if (current !== undefined) continue;
      let opened;
      try {
        opened = await data.open(header.id, { mode: 'write' });
        await cache.write(sessions.prepare(opened, { mode: 'restore' }));
        primed += 1;
      } catch { /* best effort: the row is a display cache, the log is the truth */ }
      finally { if (opened !== undefined) await opened.close().catch(() => {}) }
    }
    return primed;
  }

  /**
   * Re-checkpoint the projection cache for every mapped local session
   * directory, without touching the relay folder. A pull does this for the
   * sessions it writes; this is the repair path for sessions pulled by an
   * older build, or after the mapping's project path was edited.
   */
  async repairTitles(input = {}) {
    const config = await this.requireTarget();
    const { mappings, error } = await this.resolveMappings(config, input?.folders);
    if (error !== '') throw new Error(error);
    const results = [];
    for (const mapping of mappings) {
      const dir = this.localBucket(mapping);
      if (!existsSync(dir)) {
        results.push({ folder: mapping.folder, ok: false, primed: 0, error: '本机还没有这个工作区的会话目录。' });
        continue;
      }
      try {
        results.push({ folder: mapping.folder, ok: true, primed: await this.primeProjectionCache(dir), error: '' });
      } catch (reason) {
        results.push({ folder: mapping.folder, ok: false, primed: 0, error: messageOf(reason) });
      }
    }
    return this.summarize('TITLES', results);
  }

  /** Record when this machine last pushed or pulled a folder. */
  async touchHost(config, folder, fields) {
    const { index } = await this.readWorkspaces();
    if (index === null) return;
    const row = index.workspaces.find((item) => item.folder === folder);
    if (row === undefined) return;
    row.hosts[config.machineId] = {
      ...(row.hosts[config.machineId] || { name: config.machineName, localPath: '' }),
      ...fields,
      updatedAt: new Date().toISOString(),
    };
    await this.writeIndex(config.targetDir, index).catch(() => {});
  }

  /**
   * Resolve which folders a push/pull covers: the ones asked for, or every
   * folder the index maps for this machine.
   */
  async resolveMappings(config, folders) {
    const { index, error } = await this.readWorkspaces();
    if (index === null) return { mappings: [], error: error || '接力索引不可用。' };
    const wanted = Array.isArray(folders) && folders.length > 0 ? new Set(folders) : null;
    const mappings = [];
    for (const row of index.workspaces) {
      if (wanted !== null && !wanted.has(row.folder)) continue;
      const host = row.hosts[config.machineId];
      if (host === undefined || host.localPath === '') continue;
      mappings.push({ folder: row.folder, localPath: host.localPath });
    }
    if (mappings.length === 0) {
      return { mappings: [], error: '还没有为任何工作区设定本机路径。' };
    }
    return { mappings, error: '' };
  }

  /** Push every selected workspace, one after another. */
  async push(input = {}) {
    const config = await this.requireTarget();
    const { mappings, error } = await this.resolveMappings(config, input?.folders);
    if (error !== '') throw new Error(error);
    const results = [];
    for (const mapping of mappings) results.push(await this.pushOne(config, mapping));
    return this.summarize('PUSH', results);
  }

  /** Pull every selected workspace, one after another. */
  async pull(input = {}) {
    const config = await this.requireTarget();
    const { mappings, error } = await this.resolveMappings(config, input?.folders);
    if (error !== '') throw new Error(error);
    const results = [];
    for (const mapping of mappings) results.push(await this.pullOne(config, mapping));
    const pulled = mappings.filter((mapping) => results.some((row) => row.folder === mapping.folder && row.ok));
    if (pulled.length > 0) await this.attachSessions(pulled);
    return this.summarize('PULL', results);
  }

  summarize(direction, results) {
    return {
      direction,
      results,
      total: results.length,
      ok: results.filter((row) => row.ok).length,
      failed: results.filter((row) => !row.ok).length,
    };
  }

  /** Every backup folder of every workspace, newest first. */
  async backups() {
    const config = this.readConfig();
    const target = config.targetDir;
    if (target === '') return { targetDir: target, groups: [] };
    const { index } = await this.readWorkspaces();
    const folders = index === null ? this.listFolders(target) : index.workspaces.map((row) => row.folder);
    return {
      targetDir: target,
      groups: folders.map((folder) => ({ folder, backups: listBackups(this.backupRoot(target, folder)) })),
    };
  }

  /** Health of the relay folder and its index, for the panel's status line. */
  async status() {
    const config = await this.identity();
    const target = config.targetDir;
    const out = {
      targetDir: target,
      machineId: config.machineId,
      machineName: config.machineName,
      exists: false,
      writable: false,
      index: '',
      rows: 0,
    };
    if (target === '') return out;
    out.exists = existsSync(target);
    if (!out.exists) return out;
    out.writable = this.isWritable(target);
    const { index, error } = await this.loadIndex(target);
    out.index = error !== '' ? error : (index === null ? '' : `ok (${index.workspaces.length})`);
    out.rows = index === null ? 0 : index.workspaces.length;
    return out;
  }

  /**
   * Attach pulled sessions to their workspace, so they appear in the sidebar
   * without waiting for a one-time history bootstrap that already ran here.
   */
  async attachSessions(mappings) {
    const registry = this.ctx.get('workspaceRegistry');
    if (registry === undefined) return [];
    const results = [];
    for (const mapping of mappings) {
      const dir = this.localBucket(mapping);
      // Sessions belong to the project workspace, not to the session
      // directory they are stored in.
      const workspacePath = this.projectPathForSessionDir(dir);
      if (workspacePath === '') {
        results.push({ id: mapping.folder, workspace: dir, status: 'attach-failed', error: '这个会话目录不属于任何已注册工作区。' });
        continue;
      }
      const names = this.listSessionDirs(dir);
      const headers = [];
      for (const name of names) {
        try {
          const header = await readSessionHeader(join(dir, name));
          if (header !== null) headers.push(header);
        } catch { /* not a session */ }
      }
      if (headers.length > 0 && typeof registry.indexHeaders === 'function') {
        try { await registry.indexHeaders(headers); } catch { /* attach reports it */ }
      }
      for (const name of names) {
        try {
          let entity = await registry.resolveByPath(workspacePath);
          if (entity === undefined) entity = await registry.create(workspacePath);
          await entity.attachSession(name);
          results.push({ id: name, workspace: workspacePath, status: 'attached' });
        } catch (error) {
          results.push({ id: name, workspace: workspacePath, status: 'attach-failed', error: messageOf(error) });
        }
      }
    }
    return results;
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
        description: 'Push this machine\'s DSH session history for one or more workspaces into the relay folder, backing up the relay copy first. Requires a relay folder and workspace mappings saved in Settings → Session Relay.',
        parameters: {},
        output: { schema: { type: 'json' }, render: renderJson },
        execute: async () => this.push(),
      }));
      register(defineTool({
        name: 'session_relay_pull',
        description: 'Pull DSH session history for one or more workspaces from the relay folder into this machine, backing up the local copy first. Requires a relay folder and workspace mappings saved in Settings → Session Relay.',
        parameters: {},
        output: { schema: { type: 'json' }, render: renderJson },
        execute: async () => this.pull(),
      }));
      register(defineTool({
        name: 'session_relay_status',
        description: 'Show the relay folder, its index file, and every workspace mapping with local and relay session counts.',
        parameters: {},
        output: { schema: { type: 'json' }, render: renderJson },
        execute: async () => ({ status: await this.status(), workspaces: await this.workspaces() }),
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
      this.settingsCtx = sub.settings;
      // The panel owns this plugin's whole configuration surface, so the
      // schema-derived auto page would only duplicate it.
      try { sub.settings.configure({ auto: false }); } catch { /* already configured */ }
      const routes = [
        { path: `${API_ROOT}/config`, operation: async () => this.describeConfig() },
        { path: `${API_ROOT}/config/update`, operation: async (input) => this.writeConfig(input) },
        { path: `${API_ROOT}/initialize`, operation: async () => this.initialize() },
        { path: `${API_ROOT}/workspaces`, operation: async () => this.workspaces() },
        { path: `${API_ROOT}/workspaces/local`, operation: async () => this.localWorkspaces() },
        { path: `${API_ROOT}/workspaces/add`, operation: async (input) => this.addWorkspace(input) },
        { path: `${API_ROOT}/workspaces/rename`, operation: async (input) => this.renameWorkspace(input) },
        { path: `${API_ROOT}/workspaces/note`, operation: async (input) => this.setWorkspaceNote(input) },
        { path: `${API_ROOT}/titles/repair`, operation: async (input) => this.repairTitles(input) },
        { path: `${API_ROOT}/workspaces/remove`, operation: async (input) => this.removeWorkspace(input) },
        { path: `${API_ROOT}/push`, operation: async (input) => this.push(input) },
        { path: `${API_ROOT}/pull`, operation: async (input) => this.pull(input) },
        { path: `${API_ROOT}/backups`, operation: async () => this.backups() },
        { path: `${API_ROOT}/status`, operation: async () => this.status() },
      ].map((item) => ({
        kind: 'exact',
        path: item.path,
        handler: async (request, response) => {
          if (!isLoopback(request)) return send(response, 403, { ok: false, message: 'loopback-only endpoint' });
          if (request.method !== 'POST') return send(response, 405, { ok: false, message: 'POST required' });
          try {
            send(response, 200, { ok: true, value: await item.operation(await readBody(request)) });
          } catch (error) {
            send(response, 400, { ok: false, message: messageOf(error) });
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
}

export default SessionRelayService;
