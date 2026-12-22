// Settings page panel for @local/dsh-session-relay.
//
// Hand-written client bundle: DSH loads it through window.__ModuleLoader__ and
// calls the exported apply(ctx) with a client context carrying `slots` and
// `locale`. The panel talks to the host plugin over loopback-only routes under
// /api/session-relay/.
//
// The panel is gated on the relay folder: nothing that needs the shared folder
// (push, pull, the workspace list) is offered until a targetDir has been saved.

window.__ModuleLoader__.load({
  id: '@local/dsh-session-relay',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useMemo, useState } = React

    const NS = '@local/dsh-session-relay'

    const zh = {
      'section.title': '会话接力',
      'section.description': '通过共享文件夹（iCloud Drive / 坚果云 / OneDrive / NAS）在多台机器之间接力会话历史。接力文件夹是唯一的目录来源：只有索引文件里映射过的工作区才会被读写。',
      'gate.title': '请先设定接力文件夹',
      'gate.body': '接力文件夹是会话历史在多台机器之间流转的中转站。保存路径后会自动生成目录索引文件 relay-index.json，并列出文件夹里已有的工作区。',
      'identity.title': '本机身份',
      'identity.target': '接力文件夹',
      'identity.targetHint': '必填。iCloud Drive / 坚果云 / OneDrive / NAS 中用于接力的目录，需在本机已挂载。',
      'identity.browse': '浏览…',
      'identity.picking': '正在打开目录选择器…',
      'identity.pickerFailed': '无法打开目录选择器：{message}',
      'identity.name': '本机名称',
      'identity.nameHint': '显示在索引里，方便分辨每台机器。留空自动用主机名。',
      'identity.id': '本机唯一识别码',
      'identity.idHint': '用于备份目录命名与索引槽位，例如 ABCDEFGH_PUSH_20261221-193000。留空自动生成，建议记下来。',
      'identity.regenerate': '重新生成',
      'identity.save': '保存',
      'identity.saving': '保存中…',
      'identity.saved': '已保存',
      'identity.dirty': '有未保存的修改',
      'index.title': '目录索引',
      'index.path': '索引文件',
      'index.created': '索引文件不存在，已按文件夹内容创建默认索引。',
      'index.error': '索引不可用：{message}',
      'index.exists': '接力文件夹不存在：{path}',
      'workspaces.title': '工作区',
      'workspaces.hint': '每行是一个工作区文件夹：左边是接力文件夹里的目录，右边是本机对应的会话目录。推送覆盖接力侧，拉取覆盖本机侧，两边都会先备份。',
      'workspaces.empty': '索引里还没有工作区。点「添加映射」把一个本机工作区接进来。',
      'workspaces.add': '添加映射',
      'workspaces.remove': '移除',
      'workspaces.removeConfirm': '从索引里移除工作区「{folder}」？接力文件夹里的数据不会被删除。',
      'workspaces.selectAll': '全选',
      'workspaces.selected': '已选 {count} 个',
      'workspaces.pushSelected': '推送所选',
      'workspaces.pullSelected': '拉取所选',
      'workspaces.pushAll': '推送全部',
      'workspaces.pullAll': '拉取全部',
      'workspaces.refresh': '刷新',
      'workspaces.col.folder': '工作区文件夹',
      'workspaces.col.local': '本机工作区',
      'workspaces.col.relay': '接力目录',
      'workspaces.col.sessions': '会话',
      'workspaces.col.updated': '最近更新',
      'workspaces.col.actions': '操作',
      'workspaces.push': '推送',
      'workspaces.pull': '拉取',
      'workspaces.unmapped': '未映射',
      'workspaces.mapped': '已映射',
      'workspaces.sessions': '本机 {local} · 接力 {relay}',
      'workspaces.localMissing': '本机目录不存在',
      'workspaces.relayMissing': '接力目录不存在',
      'workspaces.never': '—',
      'workspaces.hosts': '其他机器',
      'workspaces.hostRow': '{name}（{id}）· {path}',
      'workspaces.running': '有正在运行的会话，已跳过拉取',
      'dialog.title': '添加工作区映射',
      'dialog.folder': '工作区文件夹',
      'dialog.folderHint': '接力文件夹里 sessions/ 下的目录名。已有的文件夹可以直接选，也可以新建。',
      'dialog.local': '本机会话目录',
      'dialog.localHint': '这台机器上该工作区的会话目录，也就是 $DSH_HOME/sessions 下以路径编码命名的那个。推送拉取都按它来。',
      'dialog.localPick': '从本机工作区选择',
      'dialog.localPickHint': 'DSH 已注册的工作区，选中后自动填入下面的目录。',
      'dialog.localEmpty': '没有已注册的工作区，只能手动选择或输入。',
      'dialog.pathPlaceholder': '选择或输入本机目录',
      'dialog.browse': '浏览…',
      'dialog.cancel': '取消',
      'dialog.confirm': '添加',
      'dialog.issue.folder': '请填写工作区文件夹名称',
      'dialog.issue.local': '请选择本机目录',
      'dialog.issue.absolute': '本机目录必须是绝对路径',
      'dialog.issue.duplicate': '这个工作区已经映射到本机',
      'result.title': '同步结果',
      'result.summary': '{direction}：{ok}/{total} 个工作区成功',
      'result.ok': '成功',
      'result.failed': '失败',
      'result.sessions': '{count} 个会话',
      'result.bytes': '{size}',
      'result.backup': '备份：{path}',
      'result.error': '错误：{message}',
      'backups.title': '备份',
      'backups.hint': '每次推送或拉取都会把被覆盖的一侧备份到接力文件夹的 .backup 下，每个工作区保留最近 10 份。',
      'backups.empty': '还没有备份。',
      'backups.count': '{count} 份',
      'backups.push': '推送备份',
      'backups.pull': '拉取备份',
      'backups.open': '在访达中显示',
      'error.prefix': '出错：',
      'loading': '加载中…',
      'busy.push': '正在推送…',
      'busy.pull': '正在拉取…',
    }

    const en = {
      'section.title': 'Session Relay',
      'section.description': 'Relay session history between machines through a shared folder (iCloud Drive / Nutstore / OneDrive / NAS). The relay folder is the only source of truth: only workspaces mapped in its index are read or written.',
      'gate.title': 'Set the relay folder first',
      'gate.body': 'The relay folder is where session history moves between machines. Saving a path creates the relay-index.json index file and lists the workspaces already present in the folder.',
      'identity.title': 'This machine',
      'identity.target': 'Relay folder',
      'identity.targetHint': 'Required. A folder in iCloud Drive / Nutstore / OneDrive / NAS used as the relay; it must be mounted on this machine.',
      'identity.browse': 'Browse…',
      'identity.picking': 'Opening the directory picker…',
      'identity.pickerFailed': 'Cannot open the directory picker: {message}',
      'identity.name': 'Machine name',
      'identity.nameHint': 'Shown in the index so machines are easy to tell apart. Defaults to the host name.',
      'identity.id': 'Machine ID',
      'identity.idHint': 'Used for backup folder names and the index slot, e.g. ABCDEFGH_PUSH_20261221-193000. Generated when empty; worth writing down.',
      'identity.regenerate': 'Regenerate',
      'identity.save': 'Save',
      'identity.saving': 'Saving…',
      'identity.saved': 'Saved',
      'identity.dirty': 'Unsaved changes',
      'index.title': 'Relay index',
      'index.path': 'Index file',
      'index.created': 'The index file was missing, so a default one was created from the folder contents.',
      'index.error': 'Index unavailable: {message}',
      'index.exists': 'The relay folder does not exist: {path}',
      'workspaces.title': 'Workspaces',
      'workspaces.hint': 'Each row is one workspace folder: the directory under the relay folder on the left, the matching local session directory on the right. Push replaces the relay side, pull replaces the local side, and both back up first.',
      'workspaces.empty': 'The index has no workspace yet. Use "Add mapping" to bring a local workspace in.',
      'workspaces.add': 'Add mapping',
      'workspaces.remove': 'Remove',
      'workspaces.removeConfirm': 'Remove workspace "{folder}" from the index? The data in the relay folder is not deleted.',
      'workspaces.selectAll': 'Select all',
      'workspaces.selected': '{count} selected',
      'workspaces.pushSelected': 'Push selected',
      'workspaces.pullSelected': 'Pull selected',
      'workspaces.pushAll': 'Push all',
      'workspaces.pullAll': 'Pull all',
      'workspaces.refresh': 'Refresh',
      'workspaces.col.folder': 'Workspace folder',
      'workspaces.col.local': 'Local workspace',
      'workspaces.col.relay': 'Relay directory',
      'workspaces.col.sessions': 'Sessions',
      'workspaces.col.updated': 'Last update',
      'workspaces.col.actions': 'Actions',
      'workspaces.push': 'Push',
      'workspaces.pull': 'Pull',
      'workspaces.unmapped': 'Unmapped',
      'workspaces.mapped': 'Mapped',
      'workspaces.sessions': '{local} local · {relay} relay',
      'workspaces.localMissing': 'local directory missing',
      'workspaces.relayMissing': 'relay directory missing',
      'workspaces.never': '—',
      'workspaces.hosts': 'Other machines',
      'workspaces.hostRow': '{name} ({id}) · {path}',
      'workspaces.running': 'A session is running here; pull skipped',
      'dialog.title': 'Add workspace mapping',
      'dialog.folder': 'Workspace folder',
      'dialog.folderHint': 'The directory name under sessions/ in the relay folder. Pick an existing one or type a new name.',
      'dialog.local': 'Local session directory',
      'dialog.localHint': 'The session directory of this workspace on this machine — the path-encoded folder under $DSH_HOME/sessions. Push and pull both use it.',
      'dialog.localPick': 'Pick a local workspace',
      'dialog.localPickHint': 'Workspaces registered with DSH. Selecting one fills the directory below.',
      'dialog.localEmpty': 'No registered workspace; type or browse for a directory.',
      'dialog.pathPlaceholder': 'Choose or type a local directory',
      'dialog.browse': 'Browse…',
      'dialog.cancel': 'Cancel',
      'dialog.confirm': 'Add',
      'dialog.issue.folder': 'Workspace folder name is required',
      'dialog.issue.local': 'A local directory is required',
      'dialog.issue.absolute': 'The local directory must be an absolute path',
      'dialog.issue.duplicate': 'This workspace is already mapped on this machine',
      'result.title': 'Sync result',
      'result.summary': '{direction}: {ok}/{total} workspaces succeeded',
      'result.ok': 'ok',
      'result.failed': 'failed',
      'result.sessions': '{count} sessions',
      'result.bytes': '{size}',
      'result.backup': 'backup: {path}',
      'result.error': 'error: {message}',
      'backups.title': 'Backups',
      'backups.hint': 'Every push or pull backs up the side it replaces under .backup in the relay folder, keeping the last 10 per workspace.',
      'backups.empty': 'No backup yet.',
      'backups.count': '{count} backups',
      'backups.push': 'push backup',
      'backups.pull': 'pull backup',
      'backups.open': 'Show in Finder',
      'error.prefix': 'Error: ',
      'loading': 'Loading…',
      'busy.push': 'Pushing…',
      'busy.pull': 'Pulling…',
    }

    async function api(path, value) {
      const response = await fetch(`/api/session-relay/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(value === undefined ? {} : value),
      })
      let body = null
      try { body = await response.json() } catch { body = null }
      if (!response.ok || body === null || body.ok !== true) {
        const message = body && body.message ? body.message : `HTTP ${response.status}`
        throw new Error(message)
      }
      return body.value
    }

    const palette = {
      text: 'var(--dsw-alias-label-primary, #1f2328)',
      secondary: 'var(--dsw-alias-label-secondary, #6b7280)',
      tertiary: 'var(--dsw-alias-label-tertiary, #8b93a1)',
      border: 'var(--dsw-alias-border-l2, #e5e7eb)',
      surface: 'var(--dsw-alias-bg-layer-2, #f7f8fa)',
      elevated: 'var(--dsw-alias-bg-layer-3, #ffffff)',
      accent: 'var(--dsw-alias-brand-primary, #4f6ef7)',
      success: 'var(--dsw-alias-state-success-primary, #15803d)',
      warning: 'var(--dsw-alias-state-warn-primary, #b45309)',
      danger: 'var(--dsw-alias-state-error-primary, #dc2626)',
    }

    const card = {
      border: `1px solid ${palette.border}`,
      borderRadius: 10,
      background: palette.elevated,
      padding: 16,
      marginBottom: 14,
    }

    const inputStyle = {
      boxSizing: 'border-box',
      width: '100%',
      minHeight: 34,
      padding: '0 9px',
      color: palette.text,
      background: palette.surface,
      border: `1px solid ${palette.border}`,
      borderRadius: 6,
      font: 'inherit',
      colorScheme: 'light dark',
    }

    const buttonStyle = (primary, danger) => ({
      padding: '4px 10px',
      fontSize: 12,
      lineHeight: '18px',
      color: danger ? palette.danger : primary ? palette.elevated : palette.text,
      background: danger ? 'transparent' : primary ? palette.accent : palette.surface,
      border: `1px solid ${danger ? palette.danger : primary ? palette.accent : palette.border}`,
      borderRadius: 5,
      cursor: 'pointer',
      font: 'inherit',
      whiteSpace: 'nowrap',
    })

    const chipStyle = (tone) => ({
      display: 'inline-flex',
      alignItems: 'center',
      gap: 4,
      padding: '2px 8px',
      borderRadius: 999,
      fontSize: 11,
      whiteSpace: 'nowrap',
      color: tone,
      border: `1px solid ${tone}`,
      background: 'transparent',
    })

    const mono = {
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: 11,
    }

    function formatBytes(bytes) {
      if (bytes === undefined || bytes === null || !Number.isFinite(bytes) || bytes <= 0) return '0 B'
      const units = ['B', 'KB', 'MB', 'GB', 'TB']
      let value = bytes
      let unit = 0
      while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1 }
      return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
    }

    function formatTime(value) {
      if (value === undefined || value === null || value === '') return null
      const ms = typeof value === 'number' ? value : Date.parse(value)
      if (!Number.isFinite(ms) || ms <= 0) return null
      try { return new Date(ms).toLocaleString() } catch { return String(value) }
    }

    function directoryName(value) {
      const parts = String(value || '').split(/[\\/]/).filter(Boolean)
      return parts.length > 0 ? parts[parts.length - 1] : String(value || '').trim()
    }

    // A mapped path has to be usable by the host: absolute, or an explicit `~`
    // home reference. Anything else is rejected instead of silently resolving
    // against whatever the host's working directory happens to be.
    function isAbsoluteDirectoryPath(value) {
      const raw = String(value || '').trim()
      if (raw === '') return false
      if (raw.startsWith('/')) return true
      if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) return true
      if (/^[A-Za-z]:[\\/]/.test(raw)) return true
      if (raw.startsWith('\\\\')) return true
      return false
    }

    function Field({ label, hint, children }) {
      return h('label', { style: { display: 'grid', gap: 5, color: palette.secondary, fontSize: 12 } },
        h('span', { style: { color: palette.text, fontSize: 13 } }, label),
        children,
        hint ? h('span', null, hint) : null)
    }

    const overlayStyle = {
      position: 'fixed', inset: 0, zIndex: 1000,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'rgba(15, 18, 22, 0.42)', padding: 20,
    }

    const dialogStyle = {
      width: 'min(560px, 100%)', maxHeight: 'calc(100dvh - 40px)', overflow: 'auto',
      background: palette.elevated, border: `1px solid ${palette.border}`,
      borderRadius: 12, padding: 18, boxShadow: '0 18px 48px rgba(15, 18, 22, 0.24)',
    }

    function Card({ title, hint, actions, children }) {
      return h('div', { style: card },
        h('div', { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, marginBottom: hint ? 4 : 10 } },
          h('div', null,
            h('h3', { style: { margin: 0, fontSize: 14, fontWeight: 650 } }, title),
            hint ? h('p', { style: { margin: '4px 0 0', color: palette.secondary, fontSize: 12, lineHeight: 1.6 } }, hint) : null),
          actions ? h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' } }, actions) : null),
        h('div', { style: { marginTop: 10 } }, children))
    }

    function MappingDialog({ t, folders, localWorkspaces, pickDirectory, onCancel, onConfirm }) {
      const [folder, setFolder] = useState('')
      const [localPath, setLocalPath] = useState('')
      const [projectPath, setProjectPath] = useState('')
      const [picking, setPicking] = useState(false)
      const [issue, setIssue] = useState('')

      // Every candidate is a session directory the Host actually writes to, so
      // picking one is faster and safer than typing an absolute path by hand.
      const chooseWorkspace = (event) => {
        const picked = localWorkspaces.find((item) => item.path === event.target.value)
        if (picked === undefined) return
        setLocalPath(picked.path)
        // Carried into the index so pull reads it from the mapping instead of
        // asking the registry every time.
        setProjectPath(picked.projectPath ?? '')
      }

      const browse = async () => {
        setPicking(true)
        try {
          const picked = await pickDirectory()
          if (typeof picked === 'string' && picked !== '') {
            setLocalPath(picked)
            setProjectPath('')
            if (folder.trim() === '') setFolder(directoryName(picked))
          }
        } catch (error) {
          setIssue(t('identity.pickerFailed', { message: error.message }))
        } finally {
          setPicking(false)
        }
      }

      const confirm = () => {
        if (folder.trim() === '') { setIssue(t('dialog.issue.folder')); return }
        if (localPath.trim() === '') { setIssue(t('dialog.issue.local')); return }
        if (!isAbsoluteDirectoryPath(localPath)) { setIssue(t('dialog.issue.absolute')); return }
        onConfirm({ folder: folder.trim(), localPath: localPath.trim(), projectPath: projectPath.trim() })
      }

      return h('div', { style: overlayStyle, onClick: (event) => { if (event.target === event.currentTarget) onCancel() } },
        h('div', { role: 'dialog', 'aria-modal': 'true', style: dialogStyle },
          h('h3', { style: { margin: '0 0 12px', fontSize: 15, fontWeight: 650 } }, t('dialog.title')),
          h('div', { style: { display: 'grid', gap: 12 } },
            h(Field, { label: t('dialog.folder'), hint: t('dialog.folderHint') },
              folders.length > 0
                ? h('select', {
                  value: folder,
                  onChange: (event) => setFolder(event.target.value),
                  style: inputStyle,
                }, h('option', { value: '' }, '—'), ...folders.map((name) => h('option', { key: name, value: name }, name)))
                : null,
              h('input', {
                value: folder,
                onChange: (event) => setFolder(event.target.value),
                placeholder: 'my-project',
                style: inputStyle,
              })),
            h(Field, { label: t('dialog.local'), hint: t('dialog.localHint') },
              localWorkspaces.length > 0
                ? h('select', {
                  value: '',
                  onChange: chooseWorkspace,
                  style: inputStyle,
                }, h('option', { value: '' }, t('dialog.localPick')), ...localWorkspaces.map((item) => h('option', {
                  key: item.path,
                  value: item.path,
                }, `${item.title} — ${item.path}`)))
                : h('p', { style: { margin: '0 0 6px', color: palette.tertiary, fontSize: 11 } }, t('dialog.localEmpty')),
              h('div', { style: { display: 'flex', gap: 6 } },
                h('input', {
                  value: localPath,
                  onChange: (event) => setLocalPath(event.target.value),
                  placeholder: t('dialog.pathPlaceholder'),
                  style: inputStyle,
                }),
                h('button', { type: 'button', onClick: browse, disabled: picking, style: buttonStyle(false) },
                  picking ? t('identity.picking') : t('dialog.browse'))))),
          issue === '' ? null : h('p', { role: 'alert', style: { margin: '10px 0 0', color: palette.danger, fontSize: 12 } }, issue),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 } },
            h('button', { type: 'button', onClick: onCancel, style: buttonStyle(false) }, t('dialog.cancel')),
            h('button', { type: 'button', onClick: confirm, style: buttonStyle(true) }, t('dialog.confirm')))))
    }

    function Section({ t, pickDirectory }) {
      const [config, setConfig] = useState({ targetDir: '', machineName: '', machineId: '' })
      const [revision, setRevision] = useState(0)
      const [draft, setDraft] = useState({ targetDir: '', machineName: '', machineId: '' })
      const [data, setData] = useState(null)
      const [backups, setBackups] = useState(null)
      const [localWorkspaces, setLocalWorkspaces] = useState([])
      const [selected, setSelected] = useState({})
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(null)
      const [error, setError] = useState(null)
      const [result, setResult] = useState(null)
      const [dialog, setDialog] = useState(false)
      const [pickingTarget, setPickingTarget] = useState(false)

      const rows = data === null ? [] : data.rows
      const configured = config.targetDir.trim() !== ''
      const dirty = draft.targetDir !== config.targetDir
        || draft.machineName !== config.machineName
        || draft.machineId !== config.machineId
      const selectedFolders = useMemo(
        () => rows.filter((row) => selected[row.folder] === true).map((row) => row.folder),
        [rows, selected],
      )
      const unmappedFolders = useMemo(
        () => rows.filter((row) => !row.mapped).map((row) => row.folder),
        [rows],
      )

      const load = async () => {
        try {
          const [configValue, workspaceValue, backupValue, localValue] = await Promise.all([
            api('config'), api('workspaces'), api('backups'), api('workspaces/local'),
          ])
          // Reading the workspaces list can itself write (identity minting, the
          // legacy migration), which bumps the revision; the list endpoint
          // reports the revision after those writes, so use it.
          // The config read may predate the identity minting done by the
          // workspaces call; prefer the identity that call reports.
          const fresh = {
            ...configValue.config,
            machineId: workspaceValue.machineId || configValue.config.machineId,
            machineName: workspaceValue.machineName || configValue.config.machineName,
          }
          setConfig(fresh)
          setRevision(typeof workspaceValue.revision === 'number' ? workspaceValue.revision : configValue.revision)
          setDraft({
            targetDir: fresh.targetDir,
            machineName: fresh.machineName,
            machineId: fresh.machineId,
          })
          setData(workspaceValue)
          setBackups(backupValue)
          setLocalWorkspaces(Array.isArray(localValue.rows) ? localValue.rows : [])
          setError(null)
        } catch (e) {
          setError(e.message)
        }
      }

      useEffect(() => { void load() }, [])

      const run = async (key, operation) => {
        setBusy(key)
        setError(null)
        setNotice(null)
        try {
          const value = await operation()
          if (typeof value === 'string') setNotice(value)
          await load()
          return value
        } catch (e) {
          setError(e.message)
          return null
        } finally {
          setBusy('')
        }
      }

      const save = () => run('save', async () => {
        const patch = {
          targetDir: draft.targetDir.trim(),
          machineName: draft.machineName.trim(),
          machineId: draft.machineId.trim().toUpperCase(),
        }
        let value
        try {
          value = await api('config/update', { patch, expectedRevision: revision })
        } catch (e) {
          // The plugin writes the identity and the legacy migration itself, so
          // the revision can move between loading the panel and pressing save.
          // Re-read it and retry once; anything else is a real error.
          if (!/changed since it was read/i.test(e.message)) throw e
          const fresh = await api('config')
          setRevision(fresh.revision)
          value = await api('config/update', { patch, expectedRevision: fresh.revision })
        }
        setRevision(value.revision)
        return t('identity.saved')
      })

      const sync = (direction, folders) => run(direction === 'PUSH' ? 'push' : 'pull', async () => {
        const value = await api(direction === 'PUSH' ? 'push' : 'pull', { folders })
        setResult(value)
        return null
      })

      const remove = (folder) => {
        if (!window.confirm(t('workspaces.removeConfirm', { folder }))) return
        void run(`remove:${folder}`, async () => {
          await api('workspaces/remove', { folder })
          setSelected((current) => {
            const next = { ...current }
            delete next[folder]
            return next
          })
          return t('identity.saved')
        })
      }

      const browseTarget = async () => {
        setPickingTarget(true)
        try {
          const picked = await pickDirectory()
          if (typeof picked === 'string' && picked !== '') setDraft((current) => ({ ...current, targetDir: picked }))
        } catch (e) {
          setError(t('identity.pickerFailed', { message: e.message }))
        } finally {
          setPickingTarget(false)
        }
      }

      const toggle = (folder) => setSelected((current) => ({ ...current, [folder]: current[folder] !== true }))
      const allSelected = rows.length > 0 && selectedFolders.length === rows.length

      const identityCard = h(Card, {
        title: t('identity.title'),
        actions: h('button', {
          type: 'button', disabled: busy === 'save' || !dirty, onClick: save,
          style: { ...buttonStyle(true), opacity: dirty ? 1 : 0.5 },
        }, busy === 'save' ? t('identity.saving') : t('identity.save')),
      },
        h('div', { style: { display: 'grid', gap: 12 } },
          h(Field, { label: t('identity.target'), hint: t('identity.targetHint') },
            h('div', { style: { display: 'flex', gap: 6 } },
              h('input', {
                value: draft.targetDir,
                onChange: (event) => setDraft((current) => ({ ...current, targetDir: event.target.value })),
                placeholder: '~/DSH-Sync',
                style: inputStyle,
              }),
              h('button', { type: 'button', onClick: browseTarget, disabled: pickingTarget, style: buttonStyle(false) },
                pickingTarget ? t('identity.picking') : t('identity.browse')))),
          h('div', { style: { display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' } },
            h(Field, { label: t('identity.name'), hint: t('identity.nameHint') },
              h('input', {
                value: draft.machineName,
                onChange: (event) => setDraft((current) => ({ ...current, machineName: event.target.value })),
                style: inputStyle,
              })),
            h(Field, { label: t('identity.id'), hint: t('identity.idHint') },
              h('div', { style: { display: 'flex', gap: 6 } },
                h('input', {
                  value: draft.machineId,
                  onChange: (event) => setDraft((current) => ({ ...current, machineId: event.target.value.toUpperCase() })),
                  style: { ...inputStyle, ...mono, letterSpacing: '0.08em' },
                }),
                h('button', {
                  type: 'button', onClick: () => setDraft((current) => ({ ...current, machineId: randomMachineId() })),
                  style: buttonStyle(false),
                }, t('identity.regenerate'))))),
          dirty ? h('span', { style: { color: palette.warning, fontSize: 11 } }, t('identity.dirty')) : null))

      const indexCard = data === null ? null : h(Card, { title: t('index.title') },
        h('div', { style: { display: 'grid', gap: 6, fontSize: 12, color: palette.secondary } },
          h('div', null, `${t('index.path')}：`, h('code', { style: mono }, data.indexPath || '—')),
          data.error !== '' ? h('div', { style: { color: palette.danger } }, t('index.error', { message: data.error })) : null,
          data.created ? h('div', { style: { color: palette.success } }, t('index.created')) : null,
          data.exists === false ? h('div', { style: { color: palette.warning } }, t('index.exists', { path: data.targetDir })) : null))

      const workspacesCard = h(Card, {
        title: t('workspaces.title'),
        hint: t('workspaces.hint'),
        actions: [
          h('button', { key: 'add', type: 'button', onClick: () => setDialog(true), style: buttonStyle(false) }, t('workspaces.add')),
          h('button', { key: 'refresh', type: 'button', onClick: () => run('refresh', load), style: buttonStyle(false) }, t('workspaces.refresh')),
        ],
      },
        rows.length === 0
          ? h('p', { style: { margin: 0, color: palette.tertiary, fontSize: 12 } }, t('workspaces.empty'))
          : h('div', { style: { display: 'grid', gap: 8 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: palette.secondary } },
                h('input', {
                  type: 'checkbox',
                  checked: allSelected,
                  onChange: () => setSelected(allSelected ? {} : Object.fromEntries(rows.map((row) => [row.folder, true]))),
                }),
                t('workspaces.selectAll')),
              h('span', { style: { fontSize: 11, color: palette.tertiary } }, t('workspaces.selected', { count: selectedFolders.length })),
              h('button', {
                type: 'button', disabled: selectedFolders.length === 0 || busy !== '', onClick: () => sync('PUSH', selectedFolders),
                style: { ...buttonStyle(true), opacity: selectedFolders.length === 0 ? 0.5 : 1 },
              }, busy === 'push' ? t('busy.push') : t('workspaces.pushSelected')),
              h('button', {
                type: 'button', disabled: selectedFolders.length === 0 || busy !== '', onClick: () => sync('PULL', selectedFolders),
                style: { ...buttonStyle(false), opacity: selectedFolders.length === 0 ? 0.5 : 1 },
              }, busy === 'pull' ? t('busy.pull') : t('workspaces.pullSelected'))),
            ...rows.map((row) => h(WorkspaceRow, {
              key: row.folder,
              t,
              row,
              checked: selected[row.folder] === true,
              busy: busy !== '' && busy !== 'refresh',
              onToggle: () => toggle(row.folder),
              onPush: () => sync('PUSH', [row.folder]),
              onPull: () => sync('PULL', [row.folder]),
              onRemove: () => remove(row.folder),
            }))))

      const resultCard = result === null ? null : h(Card, {
        title: t('result.title'),
        actions: h('button', { type: 'button', onClick: () => setResult(null), style: buttonStyle(false) }, '×'),
      },
        h('p', { style: { margin: '0 0 8px', fontSize: 12, color: palette.secondary } },
          t('result.summary', { direction: result.direction, ok: result.ok, total: result.total })),
        h('div', { style: { display: 'grid', gap: 6 } },
          ...result.results.map((row) => h('div', { key: row.folder, style: { display: 'grid', gap: 2, fontSize: 12 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('strong', { style: { fontSize: 12 } }, row.folder),
              h('span', { style: chipStyle(row.ok ? palette.success : palette.danger) }, row.ok ? t('result.ok') : t('result.failed')),
              row.ok ? h('span', { style: { color: palette.secondary } }, t('result.sessions', { count: row.sessions })) : null,
              row.ok ? h('span', { style: { color: palette.tertiary } }, t('result.bytes', { size: formatBytes(row.bytes) })) : null),
            row.ok && row.backup !== '' ? h('code', { style: { ...mono, color: palette.tertiary, overflowWrap: 'anywhere' } }, t('result.backup', { path: row.backup })) : null,
            row.error !== '' ? h('span', { style: { color: palette.danger } }, t('result.error', { message: row.error })) : null))))

      const backupCard = backups === null || backups.groups.length === 0 ? null : h(Card, {
        title: t('backups.title'),
        hint: t('backups.hint'),
      },
        h('div', { style: { display: 'grid', gap: 10 } },
          ...backups.groups.filter((group) => group.backups.length > 0).map((group) => h('div', { key: group.folder, style: { display: 'grid', gap: 4 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h('strong', { style: { fontSize: 12 } }, group.folder),
              h('span', { style: { fontSize: 11, color: palette.tertiary } }, t('backups.count', { count: group.backups.length }))),
            ...group.backups.map((backup) => h('div', { key: backup.name, style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: chipStyle(backup.direction === 'PUSH' ? palette.accent : palette.success) },
                backup.direction === 'PUSH' ? t('backups.push') : t('backups.pull')),
              h('code', { style: { ...mono, color: palette.secondary, overflowWrap: 'anywhere' } }, backup.name),
              h('span', { style: { fontSize: 11, color: palette.tertiary } }, formatTime(backup.at) || '')))))))

      return h('section', { style: { color: palette.text, maxWidth: 900, paddingBottom: 24 } },
        h('header', { style: { marginBottom: 16 } },
          h('h2', { style: { margin: 0, fontSize: 20, fontWeight: 650 } }, t('section.title')),
          h('p', { style: { margin: '6px 0 0', color: palette.secondary, fontSize: 12, lineHeight: 1.6 } }, t('section.description'))),
        error ? h('div', { role: 'alert', style: { ...card, borderColor: palette.danger, color: palette.danger, fontSize: 13 } },
          `${t('error.prefix')}${error}`) : null,
        notice ? h('div', { role: 'status', style: { ...card, borderColor: palette.accent, color: palette.text, fontSize: 13 } }, notice) : null,
        configured ? null : h('div', { role: 'alert', style: { ...card, borderColor: palette.warning, borderLeftWidth: 4 } },
          h('h3', { style: { margin: '0 0 6px', fontSize: 14, color: palette.warning } }, t('gate.title')),
          h('p', { style: { margin: 0, color: palette.secondary, fontSize: 12, lineHeight: 1.6 } }, t('gate.body'))),
        identityCard,
        indexCard,
        workspacesCard,
        resultCard,
        backupCard,
        dialog ? h(MappingDialog, {
          t,
          folders: unmappedFolders,
          localWorkspaces,
          pickDirectory,
          onCancel: () => setDialog(false),
          onConfirm: (mapping) => {
            setDialog(false)
            void run('add', async () => {
              await api('workspaces/add', mapping)
              return t('identity.saved')
            })
          },
        }) : null)
    }

    function WorkspaceRow({ t, row, checked, busy, onToggle, onPush, onPull, onRemove }) {
      const local = row.local || { exists: false, files: 0 }
      const relay = row.relay || { exists: false, files: 0 }
      const updated = formatTime(row.lastPush) || formatTime(row.lastPull)
      return h('div', {
        style: {
          display: 'grid',
          gridTemplateColumns: '22px minmax(120px, 1.1fr) minmax(160px, 1.6fr) minmax(120px, 1fr) 150px',
          gap: 10,
          alignItems: 'center',
          padding: '8px 10px',
          border: `1px solid ${palette.border}`,
          borderRadius: 8,
          background: row.mapped ? 'transparent' : palette.surface,
        },
      },
        h('input', { type: 'checkbox', checked, onChange: onToggle, disabled: !row.mapped }),
        h('div', { style: { display: 'grid', gap: 3, minWidth: 0 } },
          h('strong', { style: { fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.folder),
          h('span', { style: chipStyle(row.mapped ? palette.success : palette.warning) }, row.mapped ? t('workspaces.mapped') : t('workspaces.unmapped'))),
        h('div', { style: { display: 'grid', gap: 3, minWidth: 0 } },
          h('code', { style: { ...mono, color: palette.secondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.localPath || t('workspaces.localMissing')),
          h('span', { style: { fontSize: 11, color: palette.tertiary } },
            local.exists ? t('workspaces.sessions', { local: local.files, relay: relay.files }) : t('workspaces.localMissing'))),
        h('div', { style: { display: 'grid', gap: 3, minWidth: 0 } },
          h('code', { style: { ...mono, color: palette.tertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.relayPath),
          h('span', { style: { fontSize: 11, color: palette.tertiary } },
            relay.exists ? `${relay.files} · ${formatBytes(relay.size)}` : t('workspaces.relayMissing'))),
        h('div', { style: { display: 'grid', gap: 3, minWidth: 0 } },
          h('span', { style: { fontSize: 11, color: palette.secondary } }, updated || t('workspaces.never')),
          row.hosts.length > 0
            ? h('span', { style: { fontSize: 11, color: palette.tertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
              `${t('workspaces.hosts')}：${row.hosts.map((host) => host.name || host.machineId).join('、')}`)
            : null),
        h('div', { style: { display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' } },
          h('button', { type: 'button', onClick: onPush, disabled: busy || !row.mapped, style: { ...buttonStyle(true), opacity: row.mapped ? 1 : 0.5 } }, t('workspaces.push')),
          h('button', { type: 'button', onClick: onPull, disabled: busy || !row.mapped, style: { ...buttonStyle(false), opacity: row.mapped ? 1 : 0.5 } }, t('workspaces.pull')),
          h('button', { type: 'button', onClick: onRemove, disabled: busy, style: buttonStyle(false, true) }, t('workspaces.remove'))))
    }

    function randomMachineId() {
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
      let out = ''
      for (let index = 0; index < 8; index += 1) out += alphabet[Math.floor(Math.random() * alphabet.length)]
      return out
    }

    return {
      inject: ['slots', 'locale', 'uiWorkspace'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'session-relay: dictionaries')
        const translate = ctx.locale.bind(NS)
        const t = (key, params) => {
          const value = translate(key, params)
          return value || zh[key] || key
        }
        // The host's directory picker is the only cross-platform way to choose a
        // folder: a native chooser on macOS/Windows/Linux, or the in-app browser
        // when no OS dialog can be reached. `uiWorkspace` is its client seat.
        const pickDirectory = async () => {
          const uiWorkspace = ctx.uiWorkspace
          if (uiWorkspace === undefined || typeof uiWorkspace.pickDirectory !== 'function') {
            throw new Error('directory picker unavailable')
          }
          return uiWorkspace.pickDirectory()
        }
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'session-relay',
          order: 60,
          label: () => t('section.title'),
          locale: NS,
        }, () => h(Section, { t, pickDirectory })))
      },
    }
  },
})
