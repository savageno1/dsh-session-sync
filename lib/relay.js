// Workspace-path and session-log helpers for the relay.
//
// DSH archives a session under `$DSH_HOME/sessions/<projectKey(cwd)>/<id>/`.
// `projectKey` is intentionally lossy (separators collapse to one `-`), so a
// directory name can never be decoded back into the workspace path: the only
// authoritative source is the `cwd` field of the session header line. These
// helpers read that header without loading the whole log and rewrite it while
// keeping the first Zstandard frame header-only (DSH asserts that invariant).

import {
  chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, posix, resolve, win32 } from 'node:path';
import zlib from 'node:zlib';

const ZSTD_MAGIC = 0xfd2fb528;
const GENERATION_FILE = /^session\.v(\d+)\.jsonl(\.zstd)?$/;
const HEADER_CACHE_LIMIT = 2000;
const headerCache = new Map();

// Windows antivirus, the search indexer and a just-closed writer can hold a
// fresh file for a moment, so rename/remove commits retry those codes.
const TRANSIENT_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY', 'EEXIST']);

/**
 * Run a filesystem operation, retrying transient Windows lock failures.
 * @param operation - synchronous filesystem call.
 * @param attempts - total tries (default 5).
 * @returns the operation's value.
 */
async function retrying(operation, attempts = 5) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return operation();
    } catch (error) {
      last = error;
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      if (typeof code !== 'string' || !TRANSIENT_FS_CODES.has(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
  throw last;
}

/**
 * The project directory DSH archives one session cwd under.
 * This mirrors `projectKey()` from dsh-session-persistence-jsonl exactly:
 * `/`, `\` and `:` become one `-`, runs collapse, unsafe units are `~XXXX`,
 * the result is trimmed of leading dashes and bounded to 251 characters.
 * @param {string} cwd - absolute workspace path.
 * @returns {string} the `--…--` directory name.
 */
export function projectKey(cwd) {
  if (typeof cwd !== 'string' || cwd.length === 0) throw new Error('cannot encode an empty project path');
  let readable = '';
  let separatorRun = false;
  for (let i = 0; i < cwd.length; i += 1) {
    const code = cwd.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-';
      separatorRun = true;
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += `~${code.toString(16).toUpperCase().padStart(4, '0')}`;
      separatorRun = false;
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`;
}

/**
 * Whether a path names one fixed location on the given platform.
 * On Windows a bare `\foo` or `/foo` is rooted but not fully qualified.
 * @param {string} path - candidate path.
 * @param {string} [platform] - host platform, injectable for tests.
 * @returns {boolean}
 */
export function fullyQualifiedWorkspacePath(path, platform = process.platform) {
  if (typeof path !== 'string' || path === '') return false;
  if (platform !== 'win32') return posix.isAbsolute(path);
  const root = win32.parse(path).root;
  return win32.isAbsolute(path) && root !== '\\' && root !== '/';
}

/**
 * Comparison spelling for workspace paths: separators normalized, trailing
 * separators dropped, and Windows drive/UNC paths compared case-insensitively.
 * @param {string} value - path to normalize.
 * @returns {string} the comparison key ('' for a non-string).
 */
export function normalizeWorkspacePath(value) {
  if (typeof value !== 'string') return '';
  let path = value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^[A-Za-z]:\//.test(path) || path.startsWith('//')) path = path.toLowerCase();
  return path;
}

/**
 * Whether two spellings name the same workspace path.
 * @param {string} left - first path.
 * @param {string} right - second path.
 * @returns {boolean}
 */
export function sameWorkspacePath(left, right) {
  const a = normalizeWorkspacePath(left);
  return a !== '' && a === normalizeWorkspacePath(right);
}

/**
 * Absolute spelling on any platform: the relay side of a mapping may name a
 * directory of another machine (a POSIX path on Windows, or the reverse), so
 * only "is this path rooted with an explicit root" is checkable here.
 * @param value - candidate path.
 * @returns whether the path is absolute on at least one platform.
 */
export function isAbsoluteAnyPlatform(value) {
  if (typeof value !== 'string' || value.trim() === '') return false;
  return fullyQualifiedWorkspacePath(value, 'darwin') || fullyQualifiedWorkspacePath(value, 'win32');
}

/**
 * Deterministic JSON for comparing header fields: object keys are sorted, so a
 * header that was parsed and re-serialized compares equal regardless of the
 * property order the writer used.
 * @param value - JSON value.
 * @returns canonical JSON text.
 */
export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Latest session generation file in one session directory, or undefined. */
function generationEntry(sessionDir) {
  let best;
  for (const entry of readdirSync(sessionDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const match = GENERATION_FILE.exec(entry.name);
    if (!match) continue;
    const version = Number(match[1]);
    if (best === undefined || version > best.version) {
      best = { name: entry.name, version, zstd: match[2] === '.zstd' };
    }
  }
  return best;
}

function requireZstd() {
  if (typeof zlib.zstdDecompressSync !== 'function' || typeof zlib.zstdCompressSync !== 'function') {
    throw new Error('this runtime has no Zstandard support in node:zlib');
  }
  return zlib;
}

/** Read the first newline-terminated line of a plain log without loading it. */
async function readFirstPlainLine(file) {
  const handle = await open(file, 'r');
  try {
    const chunks = [];
    const buffer = Buffer.alloc(8192);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) return undefined;
      const slice = buffer.subarray(0, bytesRead);
      const newline = slice.indexOf(10);
      if (newline !== -1) {
        chunks.push(slice.subarray(0, newline));
        return Buffer.concat(chunks).toString('utf8');
      }
      chunks.push(Buffer.from(slice));
    }
  } finally {
    await handle.close();
  }
}

/** Read the first line of a Zstandard log, stopping after the header frame. */
async function readFirstZstdLine(file) {
  const source = createReadStream(file, { highWaterMark: 64 * 1024 });
  source.on('error', () => {});
  const inflate = requireZstd().createZstdDecompress();
  let pending = '';
  try {
    for await (const chunk of source.pipe(inflate)) {
      pending += chunk.toString('utf8');
      const newline = pending.indexOf('\n');
      if (newline !== -1) return pending.slice(0, newline);
      if (pending.length > 1024 * 1024) throw new Error('session header line is unreasonably long');
    }
    return pending === '' ? undefined : pending;
  } finally {
    source.destroy();
    inflate.destroy();
  }
}

/**
 * Header of one stored session, read from its latest generation file.
 * Results are memoized by file identity, so repeatedly listing workspaces
 * does not decompress the same header again.
 * @param {string} sessionDir - `…/sessions/<project>/<id>` directory.
 * @returns {Promise<({ id: string, cwd?: string, file: string } & Record<string, unknown>) | null>}
 */
export async function readSessionHeader(sessionDir) {
  let entry;
  try {
    entry = generationEntry(sessionDir);
  } catch {
    return null;
  }
  if (entry === undefined) return null;
  const file = join(sessionDir, entry.name);
  let info;
  try {
    info = await stat(file);
  } catch {
    return null;
  }
  const key = `${file}\u0000${info.size}\u0000${info.mtimeMs}`;
  if (headerCache.has(key)) return headerCache.get(key);
  let line;
  try {
    line = entry.zstd ? await readFirstZstdLine(file) : await readFirstPlainLine(file);
  } catch {
    line = undefined;
  }
  let header = null;
  if (typeof line === 'string' && line !== '') {
    let value = null;
    try { value = JSON.parse(line); } catch { value = null; }
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && value.type === 'session') {
      const { cwd, ...rest } = value;
      // The whole header, not just its identity: the projection cache binds a
      // record to the lifecycle (`version`, `createdAt`, `cwd`, `isSeeded`), so
      // a caller that wants to know whether a stored record still matches needs
      // those fields. `id` is normalized to a string and an empty `cwd` is
      // dropped, which keeps the object in the shape the Host writes.
      header = {
        ...rest,
        id: typeof value.id === 'string' ? value.id : String(value.id),
        ...(typeof cwd === 'string' && cwd !== '' ? { cwd } : {}),
        file,
      };
    }
  }
  headerCache.set(key, header);
  if (headerCache.size > HEADER_CACHE_LIMIT) headerCache.clear();
  return header;
}

/**
 * End offset of the first complete Zstandard frame in `buffer`, or null when
 * the frame is not complete yet. Mirrors the frame walk DSH uses to read a
 * header frame without touching the body.
 * @param {Buffer} buffer - bytes of the log file.
 * @returns {number|null}
 */
export function firstZstdFrameEnd(buffer) {
  let offset = 0;
  if (buffer.length < 4) return null;
  if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) throw new Error('invalid Zstandard frame magic');
  offset += 4;
  if (offset >= buffer.length) return null;
  const descriptor = buffer.readUInt8(offset);
  offset += 1;
  if ((descriptor & 24) !== 0) throw new Error('reserved Zstandard frame-header bit');
  const contentSizeFlag = descriptor >>> 6;
  const singleSegment = (descriptor & 32) !== 0;
  const checksum = (descriptor & 4) !== 0;
  const dictionaryFlag = descriptor & 3;
  const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
  const contentSizeBytes = contentSizeFlag === 0 ? singleSegment ? 1 : 0 : 1 << contentSizeFlag;
  const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
  if (buffer.length - offset < remainingHeaderBytes) return null;
  offset += remainingHeaderBytes;
  for (;;) {
    if (buffer.length - offset < 3) return null;
    const blockHeader = buffer.readUIntLE(offset, 3);
    offset += 3;
    const lastBlock = (blockHeader & 1) !== 0;
    const blockType = blockHeader >>> 1 & 3;
    const blockSize = blockHeader >>> 3;
    if (blockType === 3) throw new Error('reserved Zstandard block type');
    const payloadBytes = blockType === 1 ? 1 : blockSize;
    if (buffer.length - offset < payloadBytes) return null;
    offset += payloadBytes;
    if (lastBlock) break;
  }
  if (checksum) {
    if (buffer.length - offset < 4) return null;
    offset += 4;
  }
  return offset;
}

/** Replace a file through a same-directory temporary, preserving the original on failure. */
function atomicWrite(file, bytes) {
  const temp = `${file}.relay-${process.pid}-${Date.now()}.tmp`;
  writeFileSync(temp, bytes);
  try {
    renameSync(temp, file);
  } catch (error) {
    if (error && (error.code === 'EEXIST' || error.code === 'EPERM')) {
      rmSync(file, { force: true });
      renameSync(temp, file);
      return;
    }
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * Rewrite the `cwd` of one session's header to `cwd`, in place.
 * For Zstandard logs only the first (header) frame is recompressed; every
 * following frame is copied byte for byte, so the body is never touched and
 * the header frame still holds exactly one line.
 * @param {string} sessionDir - session directory to rewrite.
 * @param {string} cwd - new workspace path.
 * @returns {Promise<{ changed: boolean, file?: string }>}
 */
export async function rewriteSessionCwd(sessionDir, cwd) {
  const entry = generationEntry(sessionDir);
  if (entry === undefined) return { changed: false };
  const file = join(sessionDir, entry.name);
  const raw = readFileSync(file);
  if (entry.zstd) {
    const end = firstZstdFrameEnd(raw);
    if (end === null) throw new Error(`cannot read the Zstandard header frame of '${file}'`);
    const plain = requireZstd().zstdDecompressSync(raw.subarray(0, end)).toString('utf8');
    if (plain.length === 0 || plain.indexOf('\n') !== plain.length - 1) {
      throw new Error(`corrupt session log '${file}': first frame is not exactly one header line`);
    }
    const header = JSON.parse(plain.slice(0, -1));
    if (header.cwd === cwd) return { changed: false, file };
    header.cwd = cwd;
    const frame = requireZstd().zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n`));
    atomicWrite(file, Buffer.concat([frame, raw.subarray(end)]));
  } else {
    const newline = raw.indexOf(10);
    if (newline === -1) throw new Error(`corrupt session log '${file}': header line is not terminated`);
    const header = JSON.parse(raw.subarray(0, newline).toString('utf8'));
    if (header.cwd === cwd) return { changed: false, file };
    header.cwd = cwd;
    atomicWrite(file, Buffer.concat([Buffer.from(JSON.stringify(header)), raw.subarray(newline)]));
  }
  headerCache.clear();
  return { changed: true, file };
}

/**
 * Content identity of one stored session, independent of the workspace path in
 * its header: the header without `cwd` plus a hash of the body frames. Two
 * copies that differ only in `cwd` compare equal, which is what makes a push
 * or pull idempotent even though every copy is rewritten for its own side.
 * @param sessionDir - session directory.
 * @returns the fingerprint, or null when the directory holds no readable log.
 */
export async function sessionFingerprint(sessionDir) {
  let entry;
  try { entry = generationEntry(sessionDir); } catch { return null; }
  if (entry === undefined) return null;
  const file = join(sessionDir, entry.name);
  let raw;
  try { raw = readFileSync(file); } catch { return null; }
  let headerLine;
  let body;
  if (entry.zstd) {
    const end = firstZstdFrameEnd(raw);
    if (end === null) return null;
    headerLine = requireZstd().zstdDecompressSync(raw.subarray(0, end)).toString('utf8');
    body = raw.subarray(end);
  } else {
    const newline = raw.indexOf(10);
    if (newline === -1) return null;
    headerLine = raw.subarray(0, newline + 1).toString('utf8');
    body = raw.subarray(newline + 1);
  }
  let header;
  try { header = JSON.parse(headerLine); } catch { return null; }
  const cwd = typeof header.cwd === 'string' ? header.cwd : undefined;
  const rest = { ...header };
  delete rest.cwd;
  return {
    id: typeof header.id === 'string' ? header.id : String(header.id),
    cwd,
    headerKey: stableJson(rest),
    bodyHash: createHash('sha256').update(body).digest('hex'),
    bodyBytes: body.length,
    file,
  };
}

/** Recursively copy a directory tree (files and subdirectories). */
function copyTree(source, dest) {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(dest, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else copyFileSync(from, to);
  }
}

/** Merge `source` into `dest`, keeping the newer copy of each file. */
function mergeTree(source, dest) {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(dest, entry.name);
    if (entry.isDirectory()) {
      mergeTree(from, to);
      continue;
    }
    let newer = true;
    try {
      newer = statSync(from).mtimeMs >= statSync(to).mtimeMs;
    } catch {
      newer = true;
    }
    if (newer) {
      // Attachments are stored read-only; a Windows copy over an existing
      // read-only file fails with EPERM, so make the destination writable.
      if (existsSync(to)) { try { chmodSync(to, 0o666); } catch { /* best effort */ } }
      copyFileSync(from, to);
    }
  }
}

/**
 * Copy `source` over `dest` without deleting anything (attachments are
 * content-addressed, so an extra local object is still referenced by some
 * session and must survive a pull).
 * @param source - directory to copy from.
 * @param dest - directory to merge into.
 * @returns whether the source existed.
 */
export function mergeDirectory(source, dest) {
  if (!existsSync(source)) return false;
  mergeTree(source, dest);
  return true;
}

/**
 * Copy one session into `destDir` with its header `cwd` rewritten to `cwd`.
 * A destination that already holds the same content (header without cwd plus
 * body) is left alone except for the stored cwd; a differing destination is
 * replaced only when `overwrite` allows it.
 * @param sourceDir - session directory to copy from.
 * @param destDir - session directory to create or replace.
 * @param cwd - workspace path to record in the destination header; omit to
 *   keep the source's own spelling (pushing into the relay).
 * @param options - `overwrite` decides a differing destination (default true).
 * @returns `'copied'`, `'overwritten'`, `'unchanged'` or `'skipped'`.
 */
export async function syncSessionCopy(sourceDir, destDir, cwd, { overwrite = true } = {}) {
  const source = await sessionFingerprint(sourceDir);
  if (source === null) throw new Error(`cannot read the session log in '${sourceDir}'`);
  const destExists = existsSync(destDir);
  const dest = destExists ? await sessionFingerprint(destDir) : null;
  if (dest !== null && dest.headerKey === source.headerKey && dest.bodyHash === source.bodyHash) {
    const stored = await readSessionHeader(destDir);
    if (typeof cwd === 'string' && stored !== null && stored.cwd !== cwd) await rewriteSessionCwd(destDir, cwd);
    return 'unchanged';
  }
  if (destExists && !overwrite) return 'skipped';
  const staging = `${destDir}.relay-staging-${process.pid}-${Date.now()}`;
  rmSync(staging, { recursive: true, force: true });
  try {
    copyTree(sourceDir, staging);
    if (typeof cwd === 'string') await rewriteSessionCwd(staging, cwd);
    mkdirSync(dirname(destDir), { recursive: true });
    if (!destExists) {
      await retrying(() => renameSync(staging, destDir));
      return 'copied';
    }
    const backup = `${destDir}.relay-old-${process.pid}-${Date.now()}`;
    await retrying(() => renameSync(destDir, backup));
    try {
      await retrying(() => renameSync(staging, destDir));
    } catch (error) {
      await retrying(() => renameSync(backup, destDir));
      throw error;
    }
    await retrying(() => rmSync(backup, { recursive: true, force: true }));
    return 'overwritten';
  } finally {
    // The staging tree is gone after a successful rename; a failure at any
    // step (copy, rewrite, rename) leaves it behind, so always sweep it.
    await retrying(() => rmSync(staging, { recursive: true, force: true }));
  }
}

/**
 * Filesystem-safe folder name for one workspace inside the relay folder.
 * Separators and the characters Windows rejects become `-`, leading dots and
 * trailing dots/spaces are dropped, and an unusable name rejects.
 * @param name - workspace display name.
 * @returns the folder name.
 */
export function safeFolderName(name) {
  const cleaned = String(name ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (cleaned === '') throw new Error('cannot derive a relay folder name from an empty workspace name');
  return cleaned;
}

/**
 * Move one session directory to its mapped workspace bucket and rewrite its
 * header cwd there. The rewritten copy is staged first, so a failure leaves
 * the original session untouched.
 * @param {string} sourceDir - current session directory.
 * @param {string} destDir - target session directory (same id, mapped project).
 * @param {string} [cwd] - mapped local workspace path; omit to keep the recorded one.
 * @returns {Promise<'moved'|'merged'>}
 */
export async function relocateSession(sourceDir, destDir, cwd) {
  const staging = `${destDir}.relay-staging-${process.pid}`;
  rmSync(staging, { recursive: true, force: true });
  copyTree(sourceDir, staging);
  try {
    if (typeof cwd === 'string') await rewriteSessionCwd(staging, cwd);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  mkdirSync(dirname(destDir), { recursive: true });
  let outcome = 'moved';
  if (existsSync(destDir)) {
    mergeTree(staging, destDir);
    await retrying(() => rmSync(staging, { recursive: true, force: true }));
    if (typeof cwd === 'string') await rewriteSessionCwd(destDir, cwd);
    outcome = 'merged';
  } else {
    await retrying(() => renameSync(staging, destDir));
  }
  await retrying(() => rmSync(sourceDir, { recursive: true, force: true }));
  return outcome;
}

// ---- whole-folder replacement --------------------------------------------
//
// The relay works on one workspace at a time: the local session directory of a
// workspace and its relay folder are swapped wholesale, with the replaced side
// kept in a backup folder first. These helpers are the primitives for that.

/**
 * Whether `child` is `parent` itself or sits inside it. Both sides are
 * resolved first, so a relative spelling cannot dodge the check.
 * @param {string} parent - directory that must contain the other.
 * @param {string} child - candidate path.
 * @returns {boolean}
 */
export function containsPath(parent, child) {
  const a = normalizeWorkspacePath(resolve(parent));
  const b = normalizeWorkspacePath(resolve(child));
  return a !== '' && (b === a || b.startsWith(`${a}/`));
}

/**
 * Recursive size and file count of a directory. A missing or unreadable
 * directory reports `exists: false` / zeros instead of throwing, because the
 * panel asks this question about directories that may not exist yet.
 * @param {string} dir - directory to measure.
 * @returns {{ exists: boolean, size: number, files: number, dirs: number }}
 */
export function directoryStats(dir) {
  const stats = { exists: false, size: 0, files: 0, dirs: 0 };
  if (typeof dir !== 'string' || dir === '' || !existsSync(dir)) return stats;
  stats.exists = true;
  const walk = (current) => {
    let entries;
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) { stats.dirs += 1; walk(full); continue; }
      stats.files += 1;
      try { stats.size += statSync(full).size; } catch { /* the file raced away */ }
    }
  };
  walk(dir);
  return stats;
}

/**
 * `YYYYMMDD-HHmmss` in local time: readable, sortable, and unambiguous once
 * the machine id prefixes it.
 * @param {Date} [date] - moment to format (default now).
 * @returns {string}
 */
export function backupStamp(date = new Date()) {
  const pad = (value, width = 2) => String(value).padStart(width, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

const BACKUP_NAME = /^(.+)_(PUSH|PULL)_(\d{8}-\d{6})(?:-(\d+))?$/;

function stampToTime(stamp) {
  const match = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(stamp);
  if (match === null) return 0;
  return new Date(
    Number(match[1]), Number(match[2]) - 1, Number(match[3]),
    Number(match[4]), Number(match[5]), Number(match[6]),
  ).getTime();
}

/**
 * Backups stored under one workspace's backup folder, newest first.
 * @param {string} root - `<target>/.backup/<folder>`.
 * @returns {Array<{ name: string, path: string, machineId: string, direction: string, stamp: string, at: number }>}
 */
export function listBackups(root) {
  const out = [];
  if (typeof root !== 'string' || root === '' || !existsSync(root)) return out;
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const match = BACKUP_NAME.exec(entry.name);
    if (match === null) continue;
    out.push({
      name: entry.name,
      path: join(root, entry.name),
      machineId: match[1],
      direction: match[2],
      stamp: match[3],
      at: stampToTime(match[3]),
    });
  }
  return out.sort((a, b) => b.stamp.localeCompare(a.stamp) || a.name.localeCompare(b.name));
}

/**
 * Drop the oldest backups beyond `keep`. Failures leave the rest in place:
 * pruning is housekeeping, never a reason to fail a sync.
 * @param {string} root - backup folder to prune.
 * @param {number} [keep] - how many to retain (default 10).
 * @returns {string[]} names that were removed.
 */
export function pruneBackups(root, keep = 10) {
  const removed = [];
  for (const backup of listBackups(root).slice(Math.max(0, keep))) {
    try {
      rmSync(backup.path, { recursive: true, force: true });
      removed.push(backup.name);
    } catch { /* keep the rest */ }
  }
  return removed;
}

/** Copy a directory tree; `dest` is created. */
export function copyDirectory(source, dest) {
  copyTree(source, dest);
}

/**
 * Move a directory tree to a new path, falling back to copy + delete when the
 * two paths sit on different volumes.
 * @param {string} from - current directory.
 * @param {string} to - destination path; its parent is created.
 * @returns {Promise<'moved'|'copied'>}
 */
export async function moveDirectory(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  try {
    await retrying(() => renameSync(from, to));
    return 'moved';
  } catch (error) {
    // A relay folder and a local session directory usually sit on different
    // volumes, so a plain rename is not always available.
    if (error === null || typeof error !== 'object' || error.code !== 'EXDEV') throw error;
    copyTree(from, to);
    await retrying(() => rmSync(from, { recursive: true, force: true }));
    return 'copied';
  }
}

/**
 * Replace `dest` with a copy of `source`, keeping the replaced side in
 * `backup` when one is given.
 *
 * The copy is built in a staging directory next to `dest` and swapped in with
 * a rename, so a failure halfway through leaves `dest` either untouched or
 * restored from the backup. `prepare` runs on the staged copy before the
 * swap, which is where a pull rewrites each session header's cwd.
 *
 * @param {string} source - directory to copy from.
 * @param {string} dest - directory to replace.
 * @param {{ backup?: string | null, prepare?: (staging: string) => Promise<void> | void }} [options]
 * @returns {Promise<string>} `dest`.
 */
export async function replaceDirectory(source, dest, { backup = null, prepare = null } = {}) {
  if (!existsSync(source)) throw new Error(`source directory does not exist: ${source}`);
  const staging = `${dest}.relay-staging-${process.pid}-${Date.now()}`;
  await retrying(() => rmSync(staging, { recursive: true, force: true }));
  let movedBackup = false;
  try {
    copyTree(source, staging);
    if (typeof prepare === 'function') await prepare(staging);
    if (backup !== null && backup !== undefined) {
      if (existsSync(dest)) {
        await moveDirectory(dest, backup);
        movedBackup = true;
      }
    } else if (existsSync(dest)) {
      await retrying(() => rmSync(dest, { recursive: true, force: true }));
    }
    mkdirSync(dirname(dest), { recursive: true });
    await retrying(() => renameSync(staging, dest));
  } catch (error) {
    // Put the replaced side back when the swap never landed, so a failed
    // replace never leaves the workspace with neither copy.
    if (movedBackup && !existsSync(dest)) {
      try { await moveDirectory(backup, dest); } catch { /* the original error is the one that matters */ }
    }
    throw error;
  } finally {
    await retrying(() => rmSync(staging, { recursive: true, force: true })).catch(() => {});
  }
  return dest;
}
