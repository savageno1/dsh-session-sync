// Settings page panel for @local/dsh-session-relay.
//
// Hand-written client bundle: DSH loads it through window.__ModuleLoader__ and
// calls the exported apply(ctx) with a client context carrying `slots` and
// `locale`. The panel talks to the host plugin over loopback-only routes under
// /api/session-relay/.
//
// The panel is gated on the relay folder: nothing that needs the shared folder
// (push, pull, the session list) is offered until a targetDir has been saved.

window.__ModuleLoader__.load({
  id: '@local/dsh-session-relay',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useMemo, useState } = React

    const NS = '@local/dsh-session-relay'

    const zh = {
      'section.title': '会话接力',
      'section.description': '通过共享文件夹（iCloud Drive / 坚果云 / OneDrive / NAS）在多台机器之间接力会话历史与附件，并在首次拉取时自动创建缺失的工作区。',
      'gate.title': '请先设置接力文件夹目录',
      'gate.body': '接力文件夹是会话历史与附件在多台机器之间流转的中转站。填写并保存下方路径后，同步操作与会话同步状态才会启用。',
      'status.title': '当前状态',
      'status.target': '接力文件夹',
      'status.notSet': '未设置（保存后可用）',
      'status.defaultTarget': '（默认）',
      'status.shared': '共享会话目录',
      'status.sharedYes': '已存在',
      'status.sharedNo': '尚未创建',
      'status.sharedWorkspaces': '共享工作区',
      'status.localWorkspaces': '本机工作区',
      'status.configured': '已配置工作区',
      'status.mappingCounts': '本机 {local} 个会话 · 共享 {shared} 个',
      'status.localMissing': '本机目录缺失',
      'status.refresh': '刷新',
      'sync.title': '同步',
      'sync.push': '推送到共享文件夹',
      'sync.pushHint': '离开这台机器前执行：映射工作区的会话按接力路径写入共享目录（冲突时以本机为准）。',
      'sync.pull': '从共享文件夹拉取',
      'sync.pullHint': '到达一台机器后执行：共享目录的会话按映射写回本机并归入工作区（冲突时以共享为准）。',
      'sync.busy': '正在执行…',
      'sync.pushDone': '已推送',
      'sync.pullDone': '已拉取',
      'sync.pushedSessions': '{count} 个会话已写入共享目录',
      'sync.pulledSessions': '{count} 个会话已归入工作区',
      'sessions.title': '会话同步状态',
      'sessions.description': '列出本机与接力文件夹中的所有会话，并逐个比对同步状态。',
      'sessions.gated': '设置接力文件夹目录后显示会话列表。',
      'sessions.refresh': '刷新',
      'sessions.search': '搜索标题或会话 ID',
      'sessions.filter.all': '全部',
      'sessions.filter.synced': '已同步',
      'sessions.filter.behind': '待推送',
      'sessions.filter.missing': '未推送',
      'sessions.filter.remote': '仅共享',
      'sessions.count': '共 {n} 个会话 · 已同步 {synced} · 待推送 {behind} · 未推送 {missing} · 仅共享 {remote}',
      'sessions.empty': '没有符合条件的会话',
      'sessions.loading': '正在统计会话…',
      'sessions.col.session': '会话',
      'sessions.col.workspace': '工作区',
      'sessions.col.lastActivity': '最后活动',
      'sessions.col.size': '大小',
      'sessions.col.sync': '同步状态',
      'sessions.noTitle': '（无标题）',
      'sessions.time.unknown': '未知',
      'sessions.sync.synced': '已同步',
      'sessions.sync.behind': '待推送',
      'sessions.sync.missing': '未推送',
      'sessions.sync.remote-only': '仅共享',
      'sessions.badge.archived': '已归档',
      'sessions.badge.running': '运行中',
      'sessions.detail': '本机 {local} · 共享 {shared}',
      'sessions.detail.noLocal': '本机没有此会话，拉取后可用',
      'sessions.detail.noShared': '尚未推送到共享文件夹',
      'config.title': '功能设置',
      'config.targetLabel': '接力文件夹路径',
      'config.targetHint': '必填。iCloud Drive / 坚果云 / OneDrive / NAS 中用于接力的目录，需在本机已挂载。更改后会清空所有工作区对照，并重新加载文件夹列表。',
      'config.workspacesLabel': '接力工作区',
      'config.workspacesHint': '共享目录里每个工作区是一个文件夹（按工作区名称创建）。每行映射到本机的一个 DSH 工作区目录：推送时写入该文件夹，拉取时写回本机目录并归入工作区。',
      'config.relayFoldersLabel': '接力文件夹中的工作区',
      'config.relayFoldersHint': '接力文件夹里的工作区文件夹（切换接力文件夹后重新加载），点「映射」选择对应的本机工作区目录。',
      'config.relayFoldersEmpty': '接力文件夹里还没有工作区文件夹，推送时会按本地工作区名称创建。',
      'config.mapped': '已映射',
      'config.discoveredLabel': '本机工作区',
      'config.discoveredHint': '本机已有会话的工作区（按会话头里的真实路径识别），点「映射」即可加入上方列表；已映射的不再显示。',
      'config.discoveredEmpty': '本机还没有检测到可映射的工作区。',
      'config.discoveredAllMapped': '本机工作区均已映射（{count} 个）。',
      'config.map': '映射',
      'config.sessionsCount': '{count} 个会话',
      'config.name': '工作区名称（文件夹名）',
      'config.path': '本机工作区目录',
      'config.repo': '仓库地址（可选）',
      'config.branch': '分支',
      'config.remove': '删除',
      'config.save': '保存设置',
      'config.saving': '保存中…',
      'config.saved': '设置已保存',
      'config.pathRequired': '名称和路径不能为空',
      'config.dialog.title': '映射工作区',
      'config.dialog.hint': '名称就是接力文件夹里的文件夹名；选择本机目录后会自动填入目录名，也可以手动修改。',
      'config.dialog.pathHint': '必填。点「浏览…」选择本机目录，也可以直接输入绝对路径。',
      'config.dialog.pathPlaceholder': '选择或输入本机目录',
      'config.dialog.browse': '浏览…',
      'config.dialog.picking': '正在打开目录选择器…',
      'config.dialog.pickerFailed': '无法打开目录选择器：{message}',
      'config.dialog.cancel': '取消',
      'config.dialog.confirm': '添加映射',
      'config.issue.name': '请填写工作区名称',
      'config.issue.path': '请选择本机目录',
      'config.issue.pathAbsolute': '本机目录必须是绝对路径',
      'config.issue.duplicateName': '该接力工作区已映射',
      'config.issue.duplicateLocal': '该本机工作区已映射',
      'config.issue.general': '请修正标红的字段后再保存',
      'config.cleanup': '清理共享目录',
      'config.cleanupHint': '把本机已删除、共享目录里仍保留的会话移到 .relay-trash（可恢复）。',
      'config.cleanupConfirm': '确认清理 {count} 个会话？',
      'config.cleanupDone': '已清理 {count} 个会话',
      'config.cleanupNone': '没有可清理的会话',
      'error.prefix': '出错：',
      'empty.workspaces': '尚未配置工作区。',
      'loading': '加载中…',
    }

    const en = {
      'section.title': 'Session Relay',
      'section.description': 'Relay session history and attachments between machines through a shared folder (iCloud Drive / Nutstore / OneDrive / NAS), and create missing workspaces on first pull.',
      'gate.title': 'Set the relay folder first',
      'gate.body': 'The relay folder is where session history and attachments move between machines. Save a path below and the sync actions and the session list become available.',
      'status.title': 'Status',
      'status.target': 'Relay folder',
      'status.notSet': 'Not set (save to enable)',
      'status.defaultTarget': '(default)',
      'status.shared': 'Shared sessions',
      'status.sharedYes': 'present',
      'status.sharedNo': 'not created yet',
      'status.sharedWorkspaces': 'Shared workspaces',
      'status.localWorkspaces': 'Local workspaces',
      'status.configured': 'Configured workspaces',
      'status.mappingCounts': '{local} local · {shared} shared',
      'status.localMissing': 'local directory missing',
      'status.refresh': 'Refresh',
      'sync.title': 'Sync',
      'sync.push': 'Push to relay folder',
      'sync.pushHint': 'Run before leaving this machine: sessions of the mapped workspaces are written under their relay paths (push wins a conflict).',
      'sync.pull': 'Pull from relay folder',
      'sync.pullHint': 'Run after arriving on a machine: shared sessions are written back under the mapped local paths and attributed to their workspaces (pull wins a conflict).',
      'sync.busy': 'Working…',
      'sync.pushDone': 'Pushed',
      'sync.pullDone': 'Pulled',
      'sync.pushedSessions': '{count} session(s) written to the shared folder',
      'sync.pulledSessions': '{count} session(s) filed into workspaces',
      'sessions.title': 'Session sync status',
      'sessions.description': 'Every session on this machine and in the relay folder, compared one by one.',
      'sessions.gated': 'Set the relay folder to see the session list.',
      'sessions.refresh': 'Refresh',
      'sessions.search': 'Search title or session ID',
      'sessions.filter.all': 'All',
      'sessions.filter.synced': 'Synced',
      'sessions.filter.behind': 'To push',
      'sessions.filter.missing': 'Never pushed',
      'sessions.filter.remote': 'Shared only',
      'sessions.count': '{n} sessions · {synced} synced · {behind} to push · {missing} never pushed · {remote} shared only',
      'sessions.empty': 'No session matches the current filter',
      'sessions.loading': 'Counting sessions…',
      'sessions.col.session': 'Session',
      'sessions.col.workspace': 'Workspace',
      'sessions.col.lastActivity': 'Last activity',
      'sessions.col.size': 'Size',
      'sessions.col.sync': 'Sync',
      'sessions.noTitle': '(untitled)',
      'sessions.time.unknown': 'unknown',
      'sessions.sync.synced': 'Synced',
      'sessions.sync.behind': 'To push',
      'sessions.sync.missing': 'Never pushed',
      'sessions.sync.remote-only': 'Shared only',
      'sessions.badge.archived': 'Archived',
      'sessions.badge.running': 'Running',
      'sessions.detail': 'Local {local} · Shared {shared}',
      'sessions.detail.noLocal': 'Not on this machine yet; available after a pull',
      'sessions.detail.noShared': 'Not pushed to the relay folder yet',
      'config.title': 'Settings',
      'config.targetLabel': 'Relay folder path',
      'config.targetHint': 'Required. A folder in iCloud Drive / Nutstore / OneDrive / NAS used as the relay; it must be mounted on this machine. Changing it clears every workspace mapping and reloads the folder list.',
      'config.workspacesLabel': 'Relay workspaces',
      'config.workspacesHint': 'Each workspace is a folder in the shared folder, created from the workspace name. Every row maps one to a local DSH workspace directory: push writes into that folder, pull writes back locally and attributes the sessions to the workspace.',
      'config.relayFoldersLabel': 'Workspaces in the relay folder',
      'config.relayFoldersHint': 'Workspace folders found in the relay folder (reloaded when the relay folder changes). Use "Map" to pick the matching local workspace directory.',
      'config.relayFoldersEmpty': 'The relay folder has no workspace folder yet; push creates one from each local workspace name.',
      'config.mapped': 'Mapped',
      'config.discoveredLabel': 'Local workspaces',
      'config.discoveredHint': 'Workspaces with sessions on this machine, identified by the real path in each session header. Use "Map" to add one to the list above; mapped ones are hidden.',
      'config.discoveredEmpty': 'No mappable workspace detected on this machine yet.',
      'config.discoveredAllMapped': 'All local workspaces are mapped ({count}).',
      'config.map': 'Map',
      'config.sessionsCount': '{count} sessions',
      'config.name': 'Workspace name (folder name)',
      'config.path': 'Local workspace directory',
      'config.repo': 'Repository (optional)',
      'config.branch': 'Branch',
      'config.remove': 'Remove',
      'config.save': 'Save settings',
      'config.saving': 'Saving…',
      'config.saved': 'Settings saved',
      'config.pathRequired': 'Name and path are required',
      'config.dialog.title': 'Map workspace',
      'config.dialog.hint': 'The name is the folder inside the relay folder; picking a local directory fills in its name, and you can edit it.',
      'config.dialog.pathHint': 'Required. Use "Browse…" to pick a local folder, or type an absolute path.',
      'config.dialog.pathPlaceholder': 'Choose or type a local directory',
      'config.dialog.browse': 'Browse…',
      'config.dialog.picking': 'Opening the directory picker…',
      'config.dialog.pickerFailed': 'Cannot open the directory picker: {message}',
      'config.dialog.cancel': 'Cancel',
      'config.dialog.confirm': 'Add mapping',
      'config.issue.name': 'Workspace name is required',
      'config.issue.path': 'A local directory is required',
      'config.issue.pathAbsolute': 'The local directory must be an absolute path',
      'config.issue.duplicateName': 'That relay workspace is already mapped',
      'config.issue.duplicateLocal': 'That local workspace is already mapped',
      'config.issue.general': 'Fix the highlighted fields before saving',
      'config.cleanup': 'Clean shared folder',
      'config.cleanupHint': 'Move sessions this machine no longer has, but the shared folder still keeps, into .relay-trash (recoverable).',
      'config.cleanupConfirm': 'Clean {count} session(s)?',
      'config.cleanupDone': 'Cleaned {count} session(s)',
      'config.cleanupNone': 'Nothing to clean',
      'error.prefix': 'Error: ',
      'empty.workspaces': 'No workspace configured yet.',
      'loading': 'Loading…',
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

    function formatBytes(bytes) {
      if (bytes === undefined || bytes === null || !Number.isFinite(bytes) || bytes <= 0) return '0 B'
      const units = ['B', 'KB', 'MB', 'GB', 'TB']
      let value = bytes
      let unit = 0
      while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1 }
      return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
    }

    function formatTime(ms) {
      if (ms === undefined || ms === null || !Number.isFinite(ms) || ms <= 0) return null
      try { return new Date(ms).toLocaleString() } catch { return String(ms) }
    }

    function shortId(id) {
      const raw = id.startsWith('session-') ? id.slice(8) : id
      return raw.length > 12 ? `${raw.slice(0, 8)}…` : raw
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

    /**
     * Comparison spelling for a workspace path: separators normalized,
     * trailing separators dropped, Windows drive paths case-insensitive.
     */
    function normalizePathForComparison(value) {
      let path = String(value || '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
      if (/^[A-Za-z]:\//.test(path) || path.startsWith('//')) path = path.toLowerCase()
      return path
    }

    /** Field-level problems for one workspace mapping; keys are locale keys. */
    function workspaceIssues(ws) {
      const issues = {}
      if (String(ws.name || '').trim() === '') issues.name = 'config.issue.name'
      const localPath = String(ws.localPath || '').trim()
      if (localPath === '') issues.localPath = 'config.issue.path'
      else if (!isAbsoluteDirectoryPath(localPath)) issues.localPath = 'config.issue.pathAbsolute'
      return issues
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
      borderRadius: 12, padding: 18, display: 'grid', gap: 12,
      boxShadow: '0 12px 40px rgba(0, 0, 0, 0.22)',
    }

    function invalidInputStyle(bad) {
      return {
        ...inputStyle,
        borderColor: bad ? palette.danger : palette.border,
        background: bad ? 'rgba(220, 38, 38, 0.05)' : palette.surface,
      }
    }

    /**
     * Maintenance box for one mapping. The name is the relay folder (editable),
     * the directory comes from the host's cross-platform directory picker,
     * with manual typing as a fallback.
     */
    function WorkspaceDialog({ t, initial, pickDirectory, onCancel, onConfirm }) {
      const [localPath, setLocalPath] = useState(initial.localPath || '')
      const [name, setName] = useState(initial.name || '')
      const [repo, setRepo] = useState(initial.repo)
      const [branch, setBranch] = useState(initial.branch || 'main')
      const [picking, setPicking] = useState(false)
      const [error, setError] = useState(null)

      const choosePath = (value) => {
        setLocalPath(value)
        // Only fill the name while it is still empty: a manual name wins.
        setName((current) => (current.trim() === '' ? directoryName(value) : current))
        setError(null)
      }

      const browse = async () => {
        setPicking(true)
        setError(null)
        try {
          const picked = await pickDirectory()
          if (typeof picked === 'string' && picked.trim() !== '') choosePath(picked.trim())
        } catch (e) {
          setError(t('config.dialog.pickerFailed', { message: e && e.message ? e.message : String(e) }))
        } finally {
          setPicking(false)
        }
      }

      const issues = workspaceIssues({ name, localPath })
      const invalid = Object.keys(issues).length > 0

      const confirm = () => {
        if (invalid) { setError(t('config.issue.general')); return }
        onConfirm({ name: name.trim(), localPath: localPath.trim(), repo: repo.trim(), branch: branch.trim() || 'main' })
      }

      return h('div', { style: overlayStyle, onClick: onCancel },
        h('div', { style: dialogStyle, onClick: (event) => event.stopPropagation() },
          h('h3', { style: { margin: 0, fontSize: 15 } }, t('config.dialog.title')),
          h('p', { style: { margin: 0, color: palette.secondary, fontSize: 12, lineHeight: 1.6 } }, t('config.dialog.hint')),

          h(Field, { label: t('config.name'), hint: issues.name ? t(issues.name) : undefined },
            h('input', {
              type: 'text', value: name, placeholder: directoryName(localPath) || 'casz',
              onChange: (event) => setName(event.target.value),
              style: invalidInputStyle(!!issues.name),
            })),

          h(Field, { label: t('config.path'), hint: issues.localPath ? t(issues.localPath) : t('config.dialog.pathHint') },
            h('div', { style: { display: 'flex', gap: 8 } },
              h('input', {
                type: 'text', value: localPath, placeholder: t('config.dialog.pathPlaceholder'),
                onChange: (event) => choosePath(event.target.value),
                style: { ...invalidInputStyle(!!issues.localPath), flex: 1 },
              }),
              h('button', {
                type: 'button', onClick: () => { void browse() }, disabled: picking,
                style: { ...buttonStyle(false), opacity: picking ? 0.6 : 1 },
              }, picking ? t('config.dialog.picking') : t('config.dialog.browse')))),

          h(Field, { label: t('config.repo') },
            h('input', {
              type: 'text', value: repo, placeholder: 'https://github.com/…',
              onChange: (event) => setRepo(event.target.value), style: inputStyle,
            })),

          h(Field, { label: t('config.branch') },
            h('input', {
              type: 'text', value: branch, onChange: (event) => setBranch(event.target.value), style: inputStyle,
            })),

          error ? h('div', { role: 'alert', style: { color: palette.danger, fontSize: 12 } }, `${t('error.prefix')}${error}`) : null,

          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 } },
            h('button', { type: 'button', onClick: onCancel, style: buttonStyle(false) }, t('config.dialog.cancel')),
            h('button', {
              type: 'button', onClick: confirm, disabled: picking,
              style: { ...buttonStyle(true), opacity: picking ? 0.6 : 1 },
            }, t('config.dialog.confirm')))))
    }

    function Metric({ label, value }) {
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 120 } },
        h('span', { style: { color: palette.secondary, fontSize: 11 } }, label),
        h('span', { style: { color: palette.text, fontSize: 13, wordBreak: 'break-all' } }, value))
    }

    const SYNC_TONE = {
      synced: palette.success,
      behind: palette.warning,
      missing: palette.tertiary,
      'remote-only': palette.accent,
    }

    const FILTERS = [
      ['all', 'sessions.filter.all'],
      ['synced', 'sessions.filter.synced'],
      ['behind', 'sessions.filter.behind'],
      ['missing', 'sessions.filter.missing'],
      ['remote-only', 'sessions.filter.remote'],
    ]

    function SessionList({ t, configured }) {
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [filter, setFilter] = useState('all')
      const [query, setQuery] = useState('')

      const load = async () => {
        try {
          setData(await api('sessions'))
          setError(null)
        } catch (e) {
          setError(e.message)
        }
      }

      useEffect(() => { if (configured) void load() }, [configured])

      const rows = useMemo(() => {
        if (data === null || !Array.isArray(data.rows)) return []
        const needle = query.trim().toLowerCase()
        return data.rows.filter((row) => {
          if (filter === 'remote-only' && row.sync !== 'remote-only') return false
          if (filter === 'synced' && row.sync !== 'synced') return false
          if (filter === 'behind' && row.sync !== 'behind') return false
          if (filter === 'missing' && row.sync !== 'missing') return false
          if (needle === '') return true
          return row.id.toLowerCase().includes(needle)
            || (row.title !== undefined && row.title.toLowerCase().includes(needle))
        })
      }, [data, filter, query])

      if (!configured) {
        return h('div', { style: card },
          h('h3', { style: { margin: '0 0 10px', fontSize: 14 } }, t('sessions.title')),
          h('p', { style: { margin: 0, color: palette.secondary, fontSize: 12 } }, t('sessions.gated')))
      }

      const counts = data && data.counts ? data.counts : null

      return h('div', { style: card },
        h('div', { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, marginBottom: 10 } },
          h('div', null,
            h('h3', { style: { margin: 0, fontSize: 14 } }, t('sessions.title')),
            h('p', { style: { margin: '4px 0 0', color: palette.secondary, fontSize: 12 } }, t('sessions.description'))),
          h('button', { type: 'button', onClick: () => { void load() }, style: { ...buttonStyle(false), minHeight: 32 } }, t('sessions.refresh'))),

        error ? h('div', { role: 'alert', style: { color: palette.danger, fontSize: 12, marginBottom: 10 } }, `${t('error.prefix')}${error}`) : null,

        counts === null
          ? h('p', { style: { margin: 0, color: palette.secondary, fontSize: 12 } }, t('sessions.loading'))
          : h('div', null,
              h('p', { style: { margin: '0 0 10px', color: palette.secondary, fontSize: 12 } },
                t('sessions.count', {
                  n: counts.total, synced: counts.synced,
                  behind: counts.behind, missing: counts.missing, remote: counts['remote-only'],
                })),

              h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 } },
                FILTERS.map(([key, labelKey]) => h('button', {
                  key,
                  type: 'button',
                  onClick: () => setFilter(key),
                  style: {
                    ...buttonStyle(filter === key),
                    padding: '4px 10px',
                    minHeight: 28,
                    fontSize: 12,
                    opacity: filter === key ? 1 : 0.75,
                  },
                }, t(labelKey))),
                h('input', {
                  type: 'text',
                  value: query,
                  placeholder: t('sessions.search'),
                  onChange: (event) => setQuery(event.target.value),
                  style: { ...inputStyle, minHeight: 30, marginLeft: 'auto', maxWidth: 220, fontSize: 12 },
                })),

              rows.length === 0
                ? h('p', { style: { margin: 0, color: palette.secondary, fontSize: 12 } }, t('sessions.empty'))
                : h('div', { style: { display: 'grid' } },
                    h('div', {
                      key: 'head',
                      style: { display: 'grid', gridTemplateColumns: 'minmax(0,2.2fr) minmax(0,1.1fr) minmax(0,1.1fr) minmax(0,0.6fr) minmax(0,0.9fr)', gap: 10, padding: '6px 0', borderBottom: `1px solid ${palette.border}`, color: palette.secondary, fontSize: 11 },
                    },
                      h('span', null, t('sessions.col.session')),
                      h('span', null, t('sessions.col.workspace')),
                      h('span', null, t('sessions.col.lastActivity')),
                      h('span', null, t('sessions.col.size')),
                      h('span', null, t('sessions.col.sync'))),
                    rows.map((row) => {
                      const time = formatTime(row.lastActivityAt)
                      const tone = SYNC_TONE[row.sync] ?? palette.tertiary
                      return h('div', {
                        key: row.id,
                        style: { display: 'grid', gridTemplateColumns: 'minmax(0,2.2fr) minmax(0,1.1fr) minmax(0,1.1fr) minmax(0,0.6fr) minmax(0,0.9fr)', gap: 10, padding: '9px 0', borderBottom: `1px solid ${palette.border}`, alignItems: 'center', fontSize: 12 },
                      },
                        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 } },
                          h('span', { style: { color: palette.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                            row.title !== undefined && row.title !== '' ? row.title : t('sessions.noTitle')),
                          h('span', { style: { color: palette.tertiary, fontSize: 11 } }, shortId(row.id)),
                          (row.archived || row.running) ? h('span', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                            row.running ? h('span', { style: chipStyle(palette.accent) }, t('sessions.badge.running')) : null,
                            row.archived ? h('span', { style: chipStyle(palette.tertiary) }, t('sessions.badge.archived')) : null) : null),

                        h('span', { style: { color: palette.secondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                          row.workspacePath ? row.workspacePath.split('/').filter(Boolean).pop() : '—'),

                        h('span', { style: { color: palette.secondary } }, time ?? t('sessions.time.unknown')),

                        h('span', { style: { color: palette.secondary } },
                          row.sizeBytes !== undefined ? formatBytes(row.sizeBytes) : '—'),

                        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
                          h('span', { style: chipStyle(tone) }, t(`sessions.sync.${row.sync}`)),
                          h('span', { style: { color: palette.tertiary, fontSize: 10, lineHeight: 1.4 } },
                            row.local && row.shared
                              ? t('sessions.detail', { local: formatBytes(row.local.size), shared: formatBytes(row.shared.size) })
                              : row.local ? t('sessions.detail.noShared') : t('sessions.detail.noLocal'))))
                    }))))
    }

    function Section({ t, pickDirectory }) {
      const [config, setConfig] = useState({ targetDir: '', workspaces: [] })
      const [revision, setRevision] = useState(0)
      const [status, setStatus] = useState(null)
      const [draft, setDraft] = useState(null)
      const [dialog, setDialog] = useState(null)
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(null)
      const [error, setError] = useState(null)
      const [pickingTarget, setPickingTarget] = useState(false)
      const [cleanupCount, setCleanupCount] = useState(null)

      const configured = config.targetDir.trim() !== ''
      const discovered = status === null ? [] : status.localWorkspaces
      const unmapped = discovered.filter((ws) => !ws.mapped)
      const mappedCount = discovered.length - unmapped.length

      const load = async () => {
        try {
          const [configValue, statusValue] = await Promise.all([api('config'), api('status')])
          setConfig(configValue.config)
          setRevision(configValue.revision)
          setStatus(statusValue)
          setDraft({ targetDir: configValue.config.targetDir, workspaces: configValue.config.workspaces.map((w) => ({ ...w })) })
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
          setNotice({ kind: 'ok', text: value })
          await load()
        } catch (e) {
          setError(e.message)
        } finally {
          setBusy('')
        }
      }

      const save = () => {
        if (draft.workspaces.some((w) => !w.name.trim() || !w.localPath.trim())) {
          setError(t('config.pathRequired'))
          return
        }
        const names = new Set()
        const locals = new Set()
        for (const ws of draft.workspaces) {
          const name = ws.name.trim().toLowerCase()
          const local = normalizePathForComparison(ws.localPath)
          if (names.has(name)) { setError(t('config.issue.duplicateName')); return }
          if (locals.has(local)) { setError(t('config.issue.duplicateLocal')); return }
          names.add(name)
          locals.add(local)
        }
        void run('save', async () => {
          const value = await api('config/update', {
            patch: {
              targetDir: draft.targetDir.trim(),
              workspaces: draft.workspaces.map((w) => ({
                name: w.name.trim(), localPath: w.localPath.trim(),
                repo: w.repo.trim(), branch: w.branch.trim() || 'main',
              })),
            },
            expectedRevision: revision,
          })
          setRevision(value.revision)
          return t('config.saved')
        })
      }

      const updateWorkspace = (index, patch) => {
        setDraft((current) => ({
          ...current,
          workspaces: current.workspaces.map((w, i) => i === index ? { ...w, ...patch } : w),
        }))
      }

      const removeWorkspace = (index) => {
        setDraft((current) => ({ ...current, workspaces: current.workspaces.filter((_, i) => i !== index) }))
      }

      // The relay folder is chosen with the same system directory picker as a
      // workspace path, so the value is always a real, browsable location.
      const browseTarget = async () => {
        if (draft === null) return
        setPickingTarget(true)
        setError(null)
        try {
          const picked = await pickDirectory()
          if (typeof picked === 'string' && picked.trim() !== '') {
            setDraft({ ...draft, targetDir: picked.trim() })
          }
        } catch (e) {
          setError(t('config.dialog.pickerFailed', { message: e && e.message ? e.message : String(e) }))
        } finally {
          setPickingTarget(false)
        }
      }

      // Two-step cleanup: the first click only counts the candidates, the
      // second moves them to .relay-trash.
      const runCleanup = async () => {
        setError(null)
        setNotice(null)
        try {
          if (cleanupCount === null) {
            const value = await api('cleanup', { dryRun: true })
            const count = Array.isArray(value.candidates) ? value.candidates.length : 0
            if (count === 0) { setNotice({ kind: 'ok', text: t('config.cleanupNone') }); return }
            setCleanupCount(count)
            return
          }
          const value = await api('cleanup', { dryRun: false })
          setCleanupCount(null)
          setNotice({ kind: 'ok', text: t('config.cleanupDone', { count: value.removed.length }) })
          await load()
        } catch (e) {
          setCleanupCount(null)
          setError(e.message)
        }
      }

      const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify({ targetDir: config.targetDir, workspaces: config.workspaces })

      const statusCard = h('div', { style: card },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 12 } },
          h('h3', { style: { margin: 0, fontSize: 14 } }, t('status.title')),
          h('button', {
            type: 'button', disabled: busy !== '', onClick: () => { void load() },
            style: buttonStyle(false),
          }, t('status.refresh'))),
        status === null
          ? h('p', { style: { margin: 0, color: palette.secondary, fontSize: 12 } }, t('loading'))
          : h('div', null,
            h('div', { style: { display: 'flex', gap: 20, flexWrap: 'wrap' } },
              h(Metric, { label: t('status.target'), value: status.configured === false ? t('status.notSet') : status.targetDir }),
              h(Metric, { label: t('status.shared'), value: status.sharedExists ? t('status.sharedYes') : t('status.sharedNo') }),
              h(Metric, { label: t('status.sharedWorkspaces'), value: String(status.sharedSessionDirs.length) }),
              h(Metric, { label: t('status.localWorkspaces'), value: String(status.localWorkspaces.length) }),
              h(Metric, { label: t('status.configured'), value: String(status.configuredWorkspaces.length) })),
            Array.isArray(status.mappings) && status.mappings.length > 0
              ? h('div', { style: { display: 'grid', gap: 6, marginTop: 12 } },
                status.mappings.map((mapping) => h('div', {
                  key: `${mapping.name}|${mapping.localPath}`,
                  style: { display: 'grid', gap: 2, padding: '6px 8px', border: `1px solid ${palette.border}`, borderRadius: 6, background: palette.surface },
                },
                  h('span', { style: { fontSize: 12, color: palette.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                    `${mapping.name} → ${mapping.localPath}`),
                  h('span', { style: { fontSize: 11, color: mapping.localExists ? palette.secondary : palette.danger } },
                    t('status.mappingCounts', { local: mapping.localSessions, shared: mapping.sharedSessions })
                      + (mapping.localExists ? '' : ` · ${t('status.localMissing')}`)))))
              : null))

      const syncCard = h('div', { style: card },
        h('h3', { style: { margin: '0 0 10px', fontSize: 14 } }, t('sync.title')),
        h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10 } },
          h('button', {
            type: 'button', disabled: busy !== '' || !configured, className: 'primary',
            onClick: () => run('push', async () => {
              const value = await api('push')
              return `${t('sync.pushDone')} · ${t('sync.pushedSessions', { count: value.sessions.length })}`
            }),
            style: { ...buttonStyle(true), opacity: configured ? 1 : 0.5 },
          }, busy === 'push' ? t('sync.busy') : t('sync.push')),
          h('button', {
            type: 'button', disabled: busy !== '' || !configured,
            onClick: () => run('pull', async () => {
              const value = await api('pull')
              const attached = Array.isArray(value.sessionsAttached) ? value.sessionsAttached.length : 0
              return `${t('sync.pullDone')} · ${t('sync.pulledSessions', { count: attached })}`
            }),
            style: { ...buttonStyle(false), opacity: configured ? 1 : 0.5 },
          }, busy === 'pull' ? t('sync.busy') : t('sync.pull')),
          h('button', {
            type: 'button', disabled: busy !== '' || !configured,
            onClick: () => { void runCleanup() },
            style: { ...buttonStyle(false, cleanupCount !== null), opacity: configured ? 1 : 0.5 },
          }, cleanupCount === null ? t('config.cleanup') : t('config.cleanupConfirm', { count: cleanupCount }))),
        h('p', { style: { margin: 0, color: palette.secondary, fontSize: 12, lineHeight: 1.6 } },
          configured
            ? `${t('sync.pushHint')}\n${t('sync.pullHint')}\n${t('config.cleanupHint')}`
            : t('gate.body')))

      const settingsCard = draft === null ? null : h('div', { style: card },
        h('h3', { style: { margin: '0 0 12px', fontSize: 14 } }, t('config.title')),
        h('div', { style: { display: 'grid', gap: 14 } },
          h(Field, { label: t('config.targetLabel'), hint: t('config.targetHint') },
            h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
              h('input', {
                type: 'text', value: draft.targetDir,
                placeholder: '~/DSH-Sync',
                onChange: (event) => setDraft({ ...draft, targetDir: event.target.value }),
                style: { ...inputStyle, flex: 1, minWidth: 0 },
              }),
              h('button', {
                type: 'button',
                onClick: () => { void browseTarget() },
                disabled: pickingTarget,
                style: { ...buttonStyle(false), opacity: pickingTarget ? 0.6 : 1 },
              }, pickingTarget ? t('config.dialog.picking') : t('config.dialog.browse')))),
          h('div', { style: { display: 'grid', gap: 8 } },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 } },
              h('div', null,
                h('div', { style: { color: palette.text, fontSize: 13 } }, t('config.workspacesLabel')),
                h('div', { style: { color: palette.secondary, fontSize: 11, marginTop: 3 } }, t('config.workspacesHint')))),
            draft.workspaces.length === 0
              ? h('p', { style: { margin: 0, color: palette.secondary, fontSize: 12 } }, t('empty.workspaces'))
              : draft.workspaces.map((ws, index) => {
                const issues = workspaceIssues(ws)
                const invalid = Object.keys(issues).length > 0
                return h('div', {
                  key: index,
                  style: {
                    padding: '0 8px 10px',
                    marginBottom: 2,
                    borderBottom: `1px solid ${invalid ? palette.danger : palette.border}`,
                    background: invalid ? 'rgba(220, 38, 38, 0.05)' : 'transparent',
                    borderRadius: 6,
                  },
                },
                  h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,0.9fr) minmax(0,1.2fr) minmax(0,1.2fr) minmax(0,0.7fr) auto', gap: 8, alignItems: 'end' } },
                    h(Field, { label: t('config.name'), hint: issues.name ? t(issues.name) : undefined },
                      h('input', { type: 'text', value: ws.name, onChange: (e) => updateWorkspace(index, { name: e.target.value }), style: invalidInputStyle(!!issues.name) })),
                    h(Field, { label: t('config.path'), hint: issues.localPath ? t(issues.localPath) : undefined },
                      h('input', { type: 'text', value: ws.localPath, placeholder: '~/Documents/proj', onChange: (e) => updateWorkspace(index, { localPath: e.target.value }), style: invalidInputStyle(!!issues.localPath) })),
                    h(Field, { label: t('config.repo') },
                      h('input', { type: 'text', value: ws.repo, placeholder: 'https://github.com/…', onChange: (e) => updateWorkspace(index, { repo: e.target.value }), style: inputStyle })),
                    h(Field, { label: t('config.branch') },
                      h('input', { type: 'text', value: ws.branch, onChange: (e) => updateWorkspace(index, { branch: e.target.value }), style: inputStyle })),
                    h('button', { type: 'button', onClick: () => removeWorkspace(index), style: buttonStyle(false, true) }, t('config.remove'))))
              })),
          h('div', { style: { display: 'grid', gap: 8 } },
            h('div', null,
              h('div', { style: { color: palette.text, fontSize: 13 } }, t('config.relayFoldersLabel')),
              h('div', { style: { color: palette.secondary, fontSize: 11, marginTop: 3 } }, t('config.relayFoldersHint'))),
            status === null
              ? h('p', { style: { margin: 0, color: palette.tertiary, fontSize: 12 } }, t('loading'))
              : (status.relayFolders || []).length === 0
              ? h('p', { style: { margin: 0, color: palette.tertiary, fontSize: 12 } }, t('config.relayFoldersEmpty'))
              : h('div', { style: { display: 'grid', gap: 6 } },
                (status.relayFolders || []).map((folder) => {
                  const mapped = draft.workspaces.some((ws) => ws.name.trim().toLowerCase() === folder.name.toLowerCase())
                  return h('div', {
                    key: folder.name,
                    style: { display: 'flex', alignItems: 'center', gap: 10, padding: '6px 8px', border: `1px solid ${palette.border}`, borderRadius: 6, background: palette.surface },
                  },
                    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 } },
                      h('span', { style: { color: palette.text, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, folder.name),
                      h('span', { style: { color: palette.tertiary, fontSize: 11 } },
                        `${t('config.sessionsCount', { count: folder.sessions })}${mapped ? ` · ${t('config.mapped')}` : ''}`)),
                    mapped
                      ? null
                      : h('button', {
                        type: 'button',
                        onClick: () => setDialog({ initial: { name: folder.name, localPath: '', repo: '', branch: 'main' } }),
                        style: buttonStyle(false),
                      }, t('config.map')))
                }))),
          h('div', { style: { display: 'grid', gap: 8 } },
            h('div', { style: { color: palette.text, fontSize: 13 } }, t('config.discoveredLabel')),
            h('div', { style: { color: palette.secondary, fontSize: 11 } }, t('config.discoveredHint')),
            status === null
              ? h('p', { style: { margin: 0, color: palette.tertiary, fontSize: 12 } }, t('loading'))
              : unmapped.length === 0
              ? h('p', { style: { margin: 0, color: palette.tertiary, fontSize: 12 } },
                  mappedCount > 0 ? t('config.discoveredAllMapped', { count: mappedCount }) : t('config.discoveredEmpty'))
              : h('div', { style: { display: 'grid', gap: 6 } },
                unmapped.map((ws) => h('div', {
                  key: ws.path,
                  style: { display: 'flex', alignItems: 'center', gap: 10, padding: '6px 8px', border: `1px solid ${palette.border}`, borderRadius: 6, background: palette.surface },
                },
                  h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 } },
                    h('span', { style: { color: palette.text, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                      directoryName(ws.path) || ws.path),
                    h('span', { style: { color: palette.tertiary, fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                      `${ws.path} · ${t('config.sessionsCount', { count: ws.sessions })}`)),
                  h('button', {
                    type: 'button',
                    onClick: () => setDialog({ initial: { name: directoryName(ws.path), localPath: ws.path, repo: '', branch: 'main' } }),
                    style: buttonStyle(false),
                  }, t('config.map')))))),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 4 } },
            h('button', {
              type: 'button', disabled: busy === 'save' || !dirty, onClick: save,
              style: { ...buttonStyle(true), opacity: dirty ? 1 : 0.5 },
            }, busy === 'save' ? t('config.saving') : t('config.save')),
            dirty ? null : h('span', { style: { color: palette.tertiary, fontSize: 11 } }, t('config.saved')))))

      return h('section', { style: { color: palette.text, maxWidth: 860, paddingBottom: 24 } },
        h('header', { style: { marginBottom: 16 } },
          h('h2', { style: { margin: 0, fontSize: 20, fontWeight: 650 } }, t('section.title')),
          h('p', { style: { margin: '6px 0 0', color: palette.secondary, fontSize: 12, lineHeight: 1.6 } }, t('section.description'))),
        error ? h('div', { role: 'alert', style: { ...card, borderColor: palette.danger, color: palette.danger, fontSize: 13 } },
          `${t('error.prefix')}${error}`) : null,
        notice ? h('div', { role: 'status', style: { ...card, borderColor: palette.accent, color: palette.text, fontSize: 13 } }, notice.text) : null,
        configured ? null : h('div', { role: 'alert', style: { ...card, borderColor: palette.warning, borderLeftWidth: 4 } },
          h('h3', { style: { margin: '0 0 6px', fontSize: 14, color: palette.warning } }, t('gate.title')),
          h('p', { style: { margin: 0, color: palette.secondary, fontSize: 12, lineHeight: 1.6 } }, t('gate.body'))),
        statusCard,
        syncCard,
        h(SessionList, { t, configured }),
        settingsCard,
        dialog === null ? null : h(WorkspaceDialog, {
          t,
          initial: dialog.initial,
          pickDirectory,
          onCancel: () => setDialog(null),
          onConfirm: (ws) => {
            setDraft((current) => ({ ...current, workspaces: [...current.workspaces, ws] }))
            setDialog(null)
          },
        }))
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
