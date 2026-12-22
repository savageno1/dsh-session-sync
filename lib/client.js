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
      'tab.settings': '设定',
      'tab.sync': '同步',
      'tab.backups': '备份',
      'tab.guide': '说明',
      'tab.locked': '先设定接力文件夹',
      'guide.title': '完整流程',
      'guide.hint': '第一次使用按顺序走一遍；之后日常只有「推送」和「拉取」两步。',
      'guide.step1': '设定接力文件夹',
      'guide.step1Body': '设置 → 会话接力 → 设定：选一个多台机器都能访问的共享目录（iCloud Drive / 坚果云 / OneDrive / NAS），填好本机名称与唯一识别码，点保存。',
      'guide.step2': '初始化目录索引',
      'guide.step2Body': '同一页点「初始化」：建好 sessions/ 与 .backup/，生成 relay-index.json，并把 sessions/ 下已有的目录补进索引。可以反复点，已建好的部分会跳过。',
      'guide.step3': '添加映射',
      'guide.step3Body': '切到「同步」→「添加映射」：左边选或填接力目录名，右边从本机工作区下拉选会话目录（也能浏览或手输），需要的话顺手写一句目录说明。',
      'guide.step4': '推送（下班前）',
      'guide.step4Body': '点映射上的「推送」：本机会话目录整体覆盖接力目录，覆盖前把接力侧备份到 .backup/<目录>/<机器码>_PUSH_<时间>/。列表里勾多个可以批量推送。',
      'guide.step5': '换机器拉取（到家后）',
      'guide.step5Body': '另一台机器重复第 1–3 步（同一个共享目录、同一个接力目录名），点「拉取」：接力目录覆盖本机，覆盖前备份本机侧，并把每个会话头 cwd 改写成这台机器的项目路径。',
      'guide.step6': '收尾',
      'guide.step6Body': '要改名字用「重命名」（sessions/ 与 .backup/ 一起改名，索引里的名称同步更新）；卡片上的「编辑」可以改本地会话目录与本地工作目录（各自带目录选择框）；想记住这个目录是做什么的，用「添加说明」。',
      'guide.layout': '接力文件夹里的结构',
      'guide.constraints': '约束',
      'guide.c1': '同步前请完全退出 DSH，避免复制到写一半的文件。',
      'guide.c2': '有正在运行的会话时，该工作区的拉取会被拒绝（推送仍可读取快照）。',
      'guide.c3': '每个工作区保留最近 10 份备份，更早的自动清理。',
      'guide.c4': '两台机器的路径可以不同：索引里各自记录本机路径，拉取时按映射的本地工作目录改写会话头 cwd。',
      'guide.c5': '工作区按接力目录名区分，两台机器对同一个项目要用相同的名字。',
      'guide.repo': '项目地址：https://github.com/savageno1/dsh-session-sync',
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
      'index.status': '状态',
      'index.ready': '已初始化 · {rows} 个工作区',
      'index.notReady': '未初始化',
      'index.missing': '目录不存在',
      'index.readonly': '目录不可写',
      'index.initialize': '初始化',
      'index.initializing': '正在初始化…',
      'index.done': '已初始化：新建 {created} 项，纳入 {added} 个工作区',
      'index.noop': '已是初始化状态：{rows} 个工作区',
      'index.issue': '初始化失败：{message}',
      'index.needTarget': '先设定接力文件夹，再初始化。',
      'workspaces.rename': '重命名',
      'rename.title': '重命名接力目录',
      'rename.hint': '只改接力文件夹里的目录名（sessions/ 和 .backup/ 一起改名），索引文件里的名称同步更新；本机会话目录不受影响。其他机器下次同步时会读到新名称。',
      'rename.current': '当前名称',
      'rename.next': '新名称',
      'rename.placeholder': 'my-project',
      'rename.confirm': '改名',
      'rename.cancel': '取消',
      'rename.issue.empty': '请填写新的接力目录名称',
      'rename.issue.same': '新名称与当前名称相同',
      'rename.issue.duplicate': '已经有同名工作区了',
      'rename.done': '已重命名为「{next}」',
      'rename.issue.failed': '改名失败：{message}',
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
      'workspaces.repairTitles': '刷新会话标题',
      'titles.done': '已重建 {count} 个会话的标题缓存',
      'titles.empty': '标题缓存已是最新。',
      'workspaces.col.folder': '工作区文件夹',
      'workspaces.col.local': '本机工作区',
      'workspaces.col.relay': '接力目录',
      'workspaces.col.sessions': '会话',
      'workspaces.col.updated': '最近更新',
      'workspaces.col.actions': '操作',
      'card.relayName': '接力目录名称',
      'card.note': '目录说明',
      'card.noteAdd': '添加说明',
      'card.noteEdit': '编辑',
      'note.title': '目录说明',
      'note.hint': '写一句这个接力目录是做什么的，同步页和另一台机器上都能看到。留空表示清除说明。',
      'note.placeholder': '例如：主项目 · 前端',
      'note.save': '保存',
      'note.clear': '清除',
      'note.cancel': '取消',
      'note.done': '已保存「{folder}」的目录说明',
      'note.cleared': '已清除「{folder}」的目录说明',
      'note.issue.empty': '说明为空，点「清除」来删除已有说明',
      'card.localSession': '本地会话目录',
      'card.localProject': '本地工作目录',
      'card.pushed': '推送时间',
      'card.pulled': '拉取时间',
      'card.never': '—',
      'card.localOnly': '未映射的本地会话目录',
      'card.localOnlyHint': '这些会话目录还没有映射，推送它们会直接建立映射并上传。',
      'card.relayOnly': '接力目录里未映射的目录',
      'card.relayOnlyHint': '这些接力目录在索引里还没有映射，拉取它们会建立映射并下载到本机会话目录。',
      'card.pushAndMap': '推送并建立映射',
      'card.pullAndMap': '拉取并建立映射',
      'card.noLocalOnly': '没有未映射的本地会话目录。',
      'card.noRelayOnly': '接力目录里没有未映射的目录。',
      'card.sessions': '{count} 个会话 · {size}',
      'card.relayMissing': '接力目录尚未创建',
      'card.localMissing': '本地目录不存在',
      'card.bulkHint': '勾选多个映射后，可以批量推送或拉取。',
      'card.edit': '编辑',
      'card.save': '保存',
      'card.editHint': '本地会话目录必须是 $DSH_HOME/sessions 下的目录；本地工作目录是拉取时改写会话头 cwd 的项目目录。',
      'mapping.saved': '已更新「{folder}」的映射',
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
      'dialog.note': '目录说明',
      'dialog.noteHint': '可选，一句说明；之后也能在卡片上修改。',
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
      'result.primed': '已刷新 {count} 个会话的标题',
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
      'tab.settings': 'Settings',
      'tab.sync': 'Sync',
      'tab.backups': 'Backups',
      'tab.guide': 'Guide',
      'tab.locked': 'Set the relay folder first',
      'guide.title': 'Full walkthrough',
      'guide.hint': 'Run through these steps once. After that you only need Push and Pull.',
      'guide.step1': 'Set the relay folder',
      'guide.step1Body': 'Settings → 会话接力 → 设定: pick a shared directory every machine can reach (iCloud Drive, Sync.com, OneDrive, a NAS mount), fill in this machine\'s name and ID, then save.',
      'guide.step2': 'Initialize the index',
      'guide.step2Body': 'On the same page press 初始化: it creates sessions/ and .backup/, writes relay-index.json, and adds every existing directory under sessions/ to the index. Safe to repeat — anything already in place is skipped.',
      'guide.step3': 'Add a mapping',
      'guide.step3Body': 'Go to 同步 → 添加映射: pick or type the relay directory name on the left, choose the local session directory from the dropdown (or browse, or type it), and optionally add a short 目录说明.',
      'guide.step4': 'Push (before leaving)',
      'guide.step4Body': 'Press 推送 on the mapping: this machine\'s session directory replaces the relay one, and the relay side is first backed up to .backup/<目录>/<machineId>_PUSH_<time>/. Tick several rows to push them all.',
      'guide.step5': 'Pull (when you get home)',
      'guide.step5Body': 'On the other machine repeat steps 1–3 (same shared directory, same relay directory name), then press 拉取: the relay directory replaces the local one, the local side is backed up first, and every session header\'s cwd is rewritten to this machine\'s project path.',
      'guide.step6': 'Finishing touches',
      'guide.step6Body': 'Rename with 重命名 (both sessions/ and .backup/ move, the index name follows). The card 编辑 button re-points the local session directory and local project directory, each with its own directory picker. To remember what a directory is for, use 添加说明.',
      'guide.layout': 'Inside the relay folder',
      'guide.constraints': 'Constraints',
      'guide.c1': 'Quit DSH completely before syncing, so you never copy half-written files.',
      'guide.c2': 'A workspace with a live session refuses Pull (Push still reads a snapshot).',
      'guide.c3': 'The newest 10 backups per workspace are kept; older ones are pruned.',
      'guide.c4': 'The two machines may use different paths: each records its own local path and Pull rewrites the session header cwd from the mapped local working directory.',
      'guide.c5': 'Workspaces are told apart by relay directory name — use the same name for the same project on both machines.',
      'guide.repo': 'Project: https://github.com/savageno1/dsh-session-sync',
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
      'index.status': 'Status',
      'index.ready': 'Initialized · {rows} workspaces',
      'index.notReady': 'Not initialized',
      'index.missing': 'folder missing',
      'index.readonly': 'folder is not writable',
      'index.initialize': 'Initialize',
      'index.initializing': 'Initializing…',
      'index.done': 'Initialized: {created} new item(s), {added} workspace(s) folded in',
      'index.noop': 'Already initialized · {rows} workspaces',
      'index.issue': 'Initialize failed: {message}',
      'index.needTarget': 'Set the relay folder first, then initialize.',
      'workspaces.rename': 'Rename',
      'rename.title': 'Rename relay folder',
      'rename.hint': 'Renames only the directory inside the relay folder (sessions/ and .backup/ together) and updates the name in the index file. The local session directory is untouched. Other machines pick up the new name on their next sync.',
      'rename.current': 'Current name',
      'rename.next': 'New name',
      'rename.placeholder': 'my-project',
      'rename.confirm': 'Rename',
      'rename.cancel': 'Cancel',
      'rename.issue.empty': 'Enter a new relay folder name',
      'rename.issue.same': 'The new name is the same as the current one',
      'rename.issue.duplicate': 'A workspace with that name already exists',
      'rename.done': 'Renamed to "{next}"',
      'rename.issue.failed': 'Rename failed: {message}',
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
      'workspaces.repairTitles': 'Refresh session titles',
      'titles.done': 'Rebuilt the title cache for {count} session(s)',
      'titles.empty': 'The title cache is already up to date.',
      'workspaces.col.folder': 'Workspace folder',
      'workspaces.col.local': 'Local workspace',
      'workspaces.col.relay': 'Relay directory',
      'workspaces.col.sessions': 'Sessions',
      'workspaces.col.updated': 'Last update',
      'workspaces.col.actions': 'Actions',
      'card.relayName': 'Relay folder name',
      'card.note': 'Folder note',
      'card.noteAdd': 'Add note',
      'card.noteEdit': 'Edit',
      'note.title': 'Folder note',
      'note.hint': 'Describe what this relay folder is for. It shows here and on the other machine. Leave it empty to clear the note.',
      'note.placeholder': 'e.g. main project · frontend',
      'note.save': 'Save',
      'note.clear': 'Clear',
      'note.cancel': 'Cancel',
      'note.done': 'Saved the note for "{folder}"',
      'note.cleared': 'Cleared the note for "{folder}"',
      'note.issue.empty': 'The note is empty; use Clear to remove it',
      'card.localSession': 'Local session directory',
      'card.localProject': 'Local project directory',
      'card.pushed': 'Pushed at',
      'card.pulled': 'Pulled at',
      'card.never': '—',
      'card.localOnly': 'Local session directories without a mapping',
      'card.localOnlyHint': 'These session directories are not mapped yet. Pushing one creates its mapping and uploads it.',
      'card.relayOnly': 'Relay directories without a mapping',
      'card.relayOnlyHint': 'These relay directories are unknown to the index. Pulling one creates its mapping and downloads it into a local session directory.',
      'card.pushAndMap': 'Push & map',
      'card.pullAndMap': 'Pull & map',
      'card.noLocalOnly': 'No unmapped local session directories.',
      'card.noRelayOnly': 'No unmapped directories in the relay folder.',
      'card.sessions': '{count} sessions · {size}',
      'card.relayMissing': 'relay directory not created yet',
      'card.localMissing': 'local directory missing',
      'card.bulkHint': 'Tick several mappings to push or pull them together.',
      'card.edit': 'Edit',
      'card.save': 'Save',
      'card.editHint': 'The local session directory must sit under $DSH_HOME/sessions; the local project directory is what pull rewrites the session header cwd to.',
      'mapping.saved': 'Updated the mapping for "{folder}"',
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
      'dialog.note': 'Folder note',
      'dialog.noteHint': 'Optional; you can change it on the card later.',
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
      'result.primed': 'Refreshed {count} session title(s)',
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

    function MappingDialog({ t, initial, folders, localWorkspaces, pickDirectory, onCancel, onConfirm }) {
      const [folder, setFolder] = useState(initial?.folder ?? '')
      const [localPath, setLocalPath] = useState(initial?.localPath ?? '')
      const [projectPath, setProjectPath] = useState(initial?.projectPath ?? '')
      const [note, setNote] = useState(initial?.note ?? '')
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
        onConfirm({
          folder: folder.trim(),
          localPath: localPath.trim(),
          projectPath: projectPath.trim(),
          note: note.trim(),
        })
      }

      return h('div', { style: overlayStyle, onClick: (event) => { if (event.target === event.currentTarget) onCancel() } },
        h('div', { role: 'dialog', 'aria-modal': 'true', style: dialogStyle },
          h('h3', { style: { margin: '0 0 12px', fontSize: 15, fontWeight: 650 } }, t('dialog.title')),
          h('div', { style: { display: 'grid', gap: 12 } },
            h(Field, { label: t('dialog.folder'), hint: t('dialog.folderHint') },
              folders.length > 0
                ? h('select', {
                  // The control mirrors `folder` itself, not a fixed placeholder:
                  // otherwise a picked name is wiped from view on the next render.
                  value: folder,
                  onChange: (event) => setFolder(event.target.value),
                  style: inputStyle,
                }, h('option', { value: '' }, '—'),
                  folders.includes(folder) || folder === ''
                    ? null
                    : h('option', { key: `__typed__${folder}`, value: folder }, folder),
                  ...folders.map((name) => h('option', { key: name, value: name }, name)))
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
                  // Controlled by `localPath`: the chosen workspace must stay
                  // visible after the next render instead of snapping back to
                  // the placeholder.
                  value: localPath,
                  onChange: chooseWorkspace,
                  style: inputStyle,
                }, h('option', { value: '' }, t('dialog.localPick')),
                  localWorkspaces.some((item) => item.path === localPath) || localPath === ''
                    ? null
                    : h('option', { key: `__typed__${localPath}`, value: localPath }, localPath),
                  ...localWorkspaces.map((item) => h('option', {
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
            h(Field, { label: t('dialog.note'), hint: t('dialog.noteHint') },
              h('input', {
                value: note,
                onChange: (event) => setNote(event.target.value),
                placeholder: t('note.placeholder'),
                maxLength: 200,
                style: inputStyle,
              })),
          issue === '' ? null : h('p', { role: 'alert', style: { margin: '10px 0 0', color: palette.danger, fontSize: 12 } }, issue),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 } },
            h('button', { type: 'button', onClick: onCancel, style: buttonStyle(false) }, t('dialog.cancel')),
            h('button', { type: 'button', onClick: confirm, style: buttonStyle(true) }, t('dialog.confirm')))))
    }

    /**
     * Rename one relay-side workspace folder. Only the name inside the relay
     * folder changes (sessions/ and .backup/ together) and the index follows,
     * so the mapping itself — the local session directory it points at — is
     * untouched.
     */
    function RenameDialog({ t, current, onCancel, onConfirm }) {
      const [next, setNext] = useState(current)
      const [issue, setIssue] = useState('')

      const confirm = () => {
        const value = next.trim()
        if (value === '') { setIssue(t('rename.issue.empty')); return }
        if (value === current) { setIssue(t('rename.issue.same')); return }
        onConfirm(value)
      }

      return h('div', { style: overlayStyle, onClick: (event) => { if (event.target === event.currentTarget) onCancel() } },
        h('div', { role: 'dialog', 'aria-modal': 'true', style: dialogStyle },
          h('h3', { style: { margin: '0 0 6px', fontSize: 15, fontWeight: 650 } }, t('rename.title')),
          h('p', { style: { margin: '0 0 12px', color: palette.secondary, fontSize: 12, lineHeight: 1.6 } }, t('rename.hint')),
          h('div', { style: { display: 'grid', gap: 12 } },
            h(Field, { label: t('rename.current') },
              h('code', { style: { ...mono, fontSize: 12, color: palette.secondary, overflowWrap: 'anywhere' } }, current)),
            h(Field, { label: t('rename.next') },
              h('input', {
                value: next,
                autoFocus: true,
                onChange: (event) => setNext(event.target.value),
                onKeyDown: (event) => { if (event.key === 'Enter') confirm() },
                placeholder: t('rename.placeholder'),
                style: inputStyle,
              }))),
          issue === '' ? null : h('p', { role: 'alert', style: { margin: '10px 0 0', color: palette.danger, fontSize: 12 } }, issue),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 } },
            h('button', { type: 'button', onClick: onCancel, style: buttonStyle(false) }, t('rename.cancel')),
            h('button', { type: 'button', onClick: confirm, style: buttonStyle(true) }, t('rename.confirm')))))
    }

    /**
     * Edit the description of a relay folder. The note is stored on the folder
     * in the index, so it is shared by every machine that maps the folder.
     */
    function NoteDialog({ t, folder, current, onCancel, onConfirm }) {
      const [note, setNote] = useState(current)
      const value = note.trim()

      return h('div', { style: overlayStyle, onClick: (event) => { if (event.target === event.currentTarget) onCancel() } },
        h('div', { role: 'dialog', 'aria-modal': 'true', style: dialogStyle },
          h('h3', { style: { margin: '0 0 6px', fontSize: 15, fontWeight: 650 } }, `${t('note.title')} · ${folder}`),
          h('p', { style: { margin: '0 0 12px', color: palette.secondary, fontSize: 12, lineHeight: 1.6 } }, t('note.hint')),
          h(Field, { label: t('note.title') },
            h('input', {
              value: note,
              autoFocus: true,
              maxLength: 200,
              onChange: (event) => setNote(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter' && value !== '') onConfirm(value)
              },
              placeholder: t('note.placeholder'),
              style: inputStyle,
            })),
          h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 16 } },
            h('div', null,
              current === '' ? null : h('button', {
                type: 'button',
                onClick: () => onConfirm(''),
                style: buttonStyle(false, true),
              }, t('note.clear'))),
            h('div', { style: { display: 'flex', gap: 8 } },
              h('button', { type: 'button', onClick: onCancel, style: buttonStyle(false) }, t('note.cancel')),
              h('button', {
                type: 'button',
                onClick: () => onConfirm(value),
                disabled: value === '',
                style: { ...buttonStyle(true), opacity: value === '' ? 0.5 : 1 },
              }, t('note.save'))))))
    }

    function Section({ t, pickDirectory }) {
      const [config, setConfig] = useState({ targetDir: '', machineName: '', machineId: '' })
      const [revision, setRevision] = useState(0)
      const [draft, setDraft] = useState({ targetDir: '', machineName: '', machineId: '' })
      const [data, setData] = useState(null)
      const [backups, setBackups] = useState(null)
      const [localWorkspaces, setLocalWorkspaces] = useState([])
      // `null` means "everything is ticked". Pushing or pulling the whole list
      // is the common case, so the list opens fully selected and a manual
      // toggle is what narrows it; an explicit map is only built then.
      const [selected, setSelected] = useState(null)
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(null)
      const [error, setError] = useState(null)
      const [result, setResult] = useState(null)
      // `{ initial, direction }` — the dialog, and what to do once it is
      // confirmed: add the mapping, then optionally sync it.
      const [dialog, setDialog] = useState(null)
      // `{ folder }` — the mapping whose relay-side name is being changed.
      const [renaming, setRenaming] = useState(null)
      const [noteTarget, setNoteTarget] = useState(null)
      const [pickingTarget, setPickingTarget] = useState(false)
      // Which tab of the fixed-height shell is showing. The shell keeps the tab
      // bar in place and lets only the active panel scroll. `null` means "no
      // choice yet": opening the panel lands on 同步 when the relay folder is
      // already set, and on 设定 when it is not.
      const [tab, setTab] = useState(null)

      const rows = data === null ? [] : data.rows
      const configured = config.targetDir.trim() !== ''
      const dirty = draft.targetDir !== config.targetDir
        || draft.machineName !== config.machineName
        || draft.machineId !== config.machineId

      // Everything but 设定 needs the relay folder: the workspace list, the
      // backups and even the guide's concrete names are all read from it. A
      // tab that cannot show anything is not offered at all, and a tab left
      // open by a folder that was just cleared falls back to 设定.
      //
      // This is derived, not an effect: saving the folder switches to 同步 in
      // the same tick the config refresh is still in flight, and an effect
      // keyed on `configured` would see the stale empty folder and push the
      // user straight back to 设定. The same derivation decides where opening
      // the panel lands, so a configured folder opens straight on 同步
      // instead of making the user click through 设定 every time.
      const shownTab = configured ? (tab ?? 'sync') : 'settings'

      const selectedFolders = useMemo(
        () => (selected === null
          ? rows.map((row) => row.folder)
          : rows.filter((row) => selected[row.folder] === true).map((row) => row.folder)),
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
        // Setting the folder is the last step of 设定: the work left is mapping
        // and syncing, so land the user on 同步 instead of making them find it.
        if (patch.targetDir !== '' && patch.targetDir !== config.targetDir) setTab('sync')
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
            // Still in "everything ticked" mode: dropping a row needs no map.
            if (current === null) return current
            const next = { ...current }
            delete next[folder]
            return next
          })
          return t('identity.saved')
        })
      }

      // The card editor saves through the same endpoint that adds a mapping:
      // `workspaces/add` updates the machine's slot when the folder already
      // exists, so re-pointing a workspace needs no separate route.
      const editSave = (mapping) => {
        void run(`edit:${mapping.folder}`, async () => {
          await api('workspaces/add', mapping)
          return t('mapping.saved', { folder: mapping.folder })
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

      const openMapping = (initial, direction) => setDialog({ initial: initial || {}, direction: direction || '' })
      const toggle = (folder) => setSelected((current) => {
        const base = current === null ? Object.fromEntries(rows.map((row) => [row.folder, true])) : current
        return { ...base, [folder]: !(base[folder] === true) }
      })
      const allSelected = rows.length > 0 && selectedFolders.length === rows.length

      const initializeRelay = () => run('initialize', async () => {
        const value = await api('initialize')
        const created = Array.isArray(value.created) ? value.created : []
        const added = Array.isArray(value.added) ? value.added : []
        if (created.length === 0 && added.length === 0) return t('index.noop', { rows: value.folders ?? 0 })
        return t('index.done', { created: created.length, added: added.length })
      })

      // Sessions pulled by an older build keep a cache record bound to the
      // other machine's path, so their rows read 未命名. This re-checkpoints
      // them in place instead of asking for another pull.
      const repairTitles = () => run('titles', async () => {
        const value = await api('titles/repair')
        const rows = Array.isArray(value.results) ? value.results : []
        const primed = rows.reduce((sum, row) => sum + (typeof row.primed === 'number' ? row.primed : 0), 0)
        if (primed === 0) return t('titles.empty')
        return t('titles.done', { count: primed })
      })

      const rename = (folder, next) => {
        setRenaming(null)
        void run(`rename:${folder}`, async () => {
          await api('workspaces/rename', { folder, next })
          setSelected((current) => {
            if (current === null) return current
            const updated = { ...current }
            if (updated[folder] !== undefined) {
              updated[next] = updated[folder]
              delete updated[folder]
            }
            return updated
          })
          return t('rename.done', { next })
        })
      }

      const saveNote = (folder, note) => {
        setNoteTarget(null)
        void run(`note:${folder}`, async () => {
          await api('workspaces/note', { folder, note })
          return note === '' ? t('note.cleared', { folder }) : t('note.done', { folder })
        })
      }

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

      // The relay folder is created on demand, so the index card carries the
      // one button that turns a chosen path into a working relay folder:
      // folder + sessions/ + .backup/ + relay-index.json.
      const indexState = data === null
        ? null
        : (!configured ? 'missing'
          : (!data.exists ? 'missing'
            : (!data.writable ? 'readonly' : 'ready')))
      const indexTone = indexState === 'ready' ? palette.success
        : (indexState === 'readonly' ? palette.warning : palette.danger)
      const indexLabel = indexState === 'ready' ? t('index.ready', { rows: data.rows.length })
        : (indexState === 'readonly' ? `${t('index.notReady')} · ${t('index.readonly')}`
          : (configured ? `${t('index.notReady')} · ${t('index.missing')}` : t('index.needTarget')))
      const indexCard = data === null ? null : h(Card, {
        title: t('index.title'),
        actions: h('button', {
          type: 'button',
          disabled: busy === 'initialize' || !configured,
          onClick: initializeRelay,
          style: { ...buttonStyle(true), opacity: configured ? 1 : 0.5 },
        }, busy === 'initialize' ? t('index.initializing') : t('index.initialize')),
      },
        h('div', { style: { display: 'grid', gap: 6, fontSize: 12, color: palette.secondary } },
          h('div', null, `${t('index.path')}：`, h('code', { style: mono }, data.indexPath || '—')),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            h('span', null, `${t('index.status')}：`),
            h('span', { style: chipStyle(indexTone) }, indexLabel)),
          data.error !== '' ? h('div', { style: { color: palette.danger } }, t('index.error', { message: data.error })) : null,
          data.created ? h('div', { style: { color: palette.success } }, t('index.created')) : null))

      // One card per mapping, stacked vertically, with the two "nothing maps
      // this yet" pools underneath: a local session directory can be pushed to
      // create its mapping, and a relay directory pulled to create one.
      const mappingCards = h('div', { style: { display: 'grid', gap: 8 } },
        rows.length === 0
          ? h('p', { style: { margin: 0, color: palette.tertiary, fontSize: 12 } }, t('workspaces.empty'))
          : h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 } },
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
            }, busy === 'pull' ? t('busy.pull') : t('workspaces.pullSelected')),
            h('span', { style: { fontSize: 11, color: palette.tertiary } }, t('card.bulkHint'))),
        ...rows.map((row) => h(WorkspaceCard, {
          key: row.folder,
          t,
          row,
          checked: selected === null || selected[row.folder] === true,
          busy: busy !== '' && busy !== 'refresh',
          onToggle: () => toggle(row.folder),
          onPush: () => sync('PUSH', [row.folder]),
          onPull: () => sync('PULL', [row.folder]),
          onNote: () => setNoteTarget({ folder: row.folder, note: row.note ?? '' }),
          onRename: () => setRenaming({ folder: row.folder }),
          onRemove: () => remove(row.folder),
          pickDirectory,
          onEditSave: (mapping) => editSave(mapping),
        })))

      const poolCard = (key, title, hint, entries, emptyText, render) => h(Card, { key, title, hint },
        entries.length === 0
          ? h('p', { style: { margin: 0, color: palette.tertiary, fontSize: 12 } }, emptyText)
          : h('div', { style: { display: 'grid', gap: 8 } }, ...entries.map(render)))

      const localOnly = Array.isArray(data?.localOnly) ? data.localOnly : []
      const relayOnly = Array.isArray(data?.relayOnly) ? data.relayOnly : []
      const localOnlyCard = data === null ? null : poolCard('localOnly', t('card.localOnly'), t('card.localOnlyHint'), localOnly,
        t('card.noLocalOnly'),
        (entry) => h('div', { key: entry.path, style: { display: 'grid', gap: 5, padding: '10px 12px', border: `1px solid ${palette.border}`, borderRadius: 8 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
            h(CardLine, { t, label: t('card.localSession'), value: entry.path, mono: true, tone: palette.secondary })),
          h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0, paddingLeft: 22 } },
            h('span', { style: { color: palette.secondary, fontSize: 12, whiteSpace: 'nowrap' } }, `${t('card.localProject')}：`),
            h('code', { title: entry.projectPath, style: { ...mono, color: palette.tertiary, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, entry.projectPath || t('card.never')),
            h('span', { style: { fontSize: 11, color: palette.tertiary, whiteSpace: 'nowrap' } }, t('card.sessions', { count: entry.files, size: formatBytes(entry.size) }))),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', paddingLeft: 22 } },
            h('button', {
              type: 'button',
              disabled: busy !== '' && busy !== 'refresh',
              onClick: () => openMapping({ localPath: entry.path, projectPath: entry.projectPath, folder: entry.folder }, 'PUSH'),
              style: buttonStyle(true),
            }, t('card.pushAndMap')))))

      const relayOnlyCard = data === null ? null : poolCard('relayOnly', t('card.relayOnly'), t('card.relayOnlyHint'), relayOnly,
        t('card.noRelayOnly'),
        (entry) => h('div', { key: entry.folder, style: { display: 'grid', gap: 5, padding: '10px 12px', border: `1px solid ${palette.border}`, borderRadius: 8 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
            h(CardLine, { t, label: t('card.relayName'), value: entry.folder, mono: true, tone: palette.text })),
          h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0, paddingLeft: 22 } },
            h('span', { style: { color: palette.secondary, fontSize: 12, whiteSpace: 'nowrap' } }, `${t('card.localSession')}：`),
            h('code', { style: { ...mono, color: palette.tertiary, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, entry.path)),
          h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0, paddingLeft: 22 } },
            h('span', { style: { color: palette.secondary, fontSize: 12, whiteSpace: 'nowrap' } }, `${t('card.localProject')}：`),
            h('span', { style: { fontSize: 12, color: palette.tertiary } }, t('card.never')),
            h('span', { style: { fontSize: 11, color: palette.tertiary, whiteSpace: 'nowrap' } }, t('card.sessions', { count: entry.files, size: formatBytes(entry.size) }))),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', paddingLeft: 22 } },
            h('button', {
              type: 'button',
              disabled: busy !== '' && busy !== 'refresh',
              onClick: () => openMapping({ folder: entry.folder, note: entry.note ?? '' }, 'PULL'),
              style: buttonStyle(true),
            }, t('card.pullAndMap')))))

      const workspacesCard = h(Card, {
        title: t('workspaces.title'),
        hint: t('workspaces.hint'),
        actions: [
          h('button', { key: 'add', type: 'button', onClick: () => openMapping({}), style: buttonStyle(false) }, t('workspaces.add')),
          h('button', {
            key: 'titles', type: 'button', onClick: repairTitles,
            disabled: busy !== '', style: { ...buttonStyle(false), opacity: busy !== '' ? 0.5 : 1 },
          }, t('workspaces.repairTitles')),
          h('button', { key: 'refresh', type: 'button', onClick: () => run('refresh', load), style: buttonStyle(false) }, t('workspaces.refresh')),
        ],
      }, h('div', { style: { display: 'grid', gap: 16 } }, mappingCards, localOnlyCard, relayOnlyCard))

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
              row.ok ? h('span', { style: { color: palette.tertiary } }, t('result.bytes', { size: formatBytes(row.bytes) })) : null,
              row.ok && row.primed > 0
                ? h('span', { style: { color: palette.tertiary } }, t('result.primed', { count: row.primed })) : null),
            row.ok && row.backup !== '' ? h('code', { style: { ...mono, color: palette.tertiary, overflowWrap: 'anywhere' } }, t('result.backup', { path: row.backup })) : null,
            row.error !== '' ? h('span', { style: { color: palette.danger } }, t('result.error', { message: row.error })) : null))))

      // The backup tab is its own browse surface: it always renders, so an empty
      // relay folder still shows the hint instead of a blank tab.
      const backupGroups = backups === null ? [] : backups.groups.filter((group) => group.backups.length > 0)
      const backupCard = h(Card, {
        title: t('backups.title'),
        hint: t('backups.hint'),
        actions: h('button', { type: 'button', onClick: () => run('refresh', load), style: buttonStyle(false) }, t('workspaces.refresh')),
      },
        backupGroups.length === 0
          ? h('p', { style: { margin: 0, color: palette.tertiary, fontSize: 12 } }, t('backups.empty'))
          : h('div', { style: { display: 'grid', gap: 10 } },
            ...backupGroups.map((group) => h('div', { key: group.folder, style: { display: 'grid', gap: 4 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                h('strong', { style: { fontSize: 12 } }, group.folder),
                h('span', { style: { fontSize: 11, color: palette.tertiary } }, t('backups.count', { count: group.backups.length }))),
              ...group.backups.map((backup) => h('div', { key: backup.name, style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                h('span', { style: chipStyle(backup.direction === 'PUSH' ? palette.accent : palette.success) },
                  backup.direction === 'PUSH' ? t('backups.push') : t('backups.pull')),
                h('code', { style: { ...mono, color: palette.secondary, overflowWrap: 'anywhere' } }, backup.name),
                h('span', { style: { fontSize: 11, color: palette.tertiary } }, formatTime(backup.at) || '')))))))

      // The guide tab carries the whole walkthrough inside the product, so a
      // first-time user never has to go read the README.
      const guideSteps = [1, 2, 3, 4, 5, 6].map((n) => h('div', {
        key: `step-${n}`,
        style: { display: 'grid', gridTemplateColumns: '20px 1fr', gap: 10, alignItems: 'start' },
      },
        h('span', {
          style: {
            width: 20, height: 20, borderRadius: 10, display: 'grid', placeItems: 'center',
            fontSize: 11, fontWeight: 650, color: palette.text, background: palette.elevated,
          },
        }, String(n)),
        h('div', { style: { display: 'grid', gap: 2 } },
          h('div', { style: { fontSize: 13, fontWeight: 600 } }, t(`guide.step${n}`)),
          h('div', { style: { fontSize: 12, color: palette.secondary, lineHeight: 1.65 } }, t(`guide.step${n}Body`)))))

      const guideTree = [
        '接力文件夹/',
        '├── relay-index.json          # 目录索引：目录 ↔ 各机器的本机路径',
        '├── sessions/',
        '│   └── <接力目录>/           # 该工作区的会话目录（整目录）',
        '│       └── <会话 id>/',
        '└── .backup/',
        '    └── <接力目录>/',
        '        └── <机器码>_PUSH_20261221-193000/   # 被覆盖的那一侧',
      ].join('\n')

      const guideCard = h(Card, { title: t('guide.title'), hint: t('guide.hint') },
        h('div', { style: { display: 'grid', gap: 12 } }, ...guideSteps),
        h('div', { style: { marginTop: 16, display: 'grid', gap: 6 } },
          h('div', { style: { fontSize: 13, fontWeight: 600 } }, t('guide.layout')),
          h('pre', { style: { ...mono, margin: 0, fontSize: 11, lineHeight: 1.6, color: palette.secondary, overflowX: 'auto', padding: 10, borderRadius: 6, background: palette.elevated } }, guideTree)),
        h('div', { style: { marginTop: 16, display: 'grid', gap: 4 } },
          h('div', { style: { fontSize: 13, fontWeight: 600, marginBottom: 2 } }, t('guide.constraints')),
          ...[1, 2, 3, 4, 5].map((n) => h('div', { key: `c-${n}`, style: { display: 'grid', gridTemplateColumns: '10px 1fr', gap: 8, fontSize: 12, color: palette.secondary, lineHeight: 1.65 } },
            h('span', { style: { color: palette.tertiary } }, '•'),
            h('span', null, t(`guide.c${n}`)))),
          h('div', { style: { marginTop: 14, fontSize: 12, color: palette.secondary } },
            h('a', { href: 'https://github.com/savageno1/dsh-session-sync', target: '_blank', rel: 'noopener noreferrer', style: { color: palette.accent, textDecoration: 'none' } }, t('guide.repo')))))

      // Four tabs share one fixed-height shell: the header and the tab bar stay
      // put, and only the active panel scrolls, so the settings page itself never
      // grows past the viewport.
      const tabItems = [
        { id: 'settings', label: t('tab.settings'), locked: false },
        { id: 'sync', label: t('tab.sync'), locked: !configured },
        { id: 'backups', label: t('tab.backups'), locked: !configured },
        { id: 'guide', label: t('tab.guide'), locked: !configured },
      ]
      const gateAlert = configured ? null : h('div', { role: 'alert', style: { ...card, borderColor: palette.warning, borderLeftWidth: 4 } },
        h('h3', { style: { margin: '0 0 6px', fontSize: 14, color: palette.warning } }, t('gate.title')),
        h('p', { style: { margin: 0, color: palette.secondary, fontSize: 12, lineHeight: 1.6 } }, t('gate.body')))
      const panel = shownTab === 'sync'
        ? h(React.Fragment, { key: 'sync' }, workspacesCard, resultCard)
        : shownTab === 'backups'
          ? h(React.Fragment, { key: 'backups' }, backupCard)
          : shownTab === 'guide'
            ? h(React.Fragment, { key: 'guide' }, guideCard)
            : h(React.Fragment, { key: 'settings' }, gateAlert, identityCard, indexCard)

      return h('section', { style: { color: palette.text, maxWidth: 900, display: 'flex', flexDirection: 'column', height: '100%', maxHeight: '100%', minHeight: 0 } },
        h('header', { style: { flex: '0 0 auto', marginBottom: 12 } },
          h('h2', { style: { margin: 0, fontSize: 20, fontWeight: 650 } }, t('section.title')),
          h('p', { style: { margin: '6px 0 0', color: palette.secondary, fontSize: 12, lineHeight: 1.6 } }, t('section.description'))),
        error ? h('div', { role: 'alert', style: { ...card, flex: '0 0 auto', borderColor: palette.danger, color: palette.danger, fontSize: 13 } },
          `${t('error.prefix')}${error}`) : null,
        notice ? h('div', { role: 'status', style: { ...card, flex: '0 0 auto', borderColor: palette.accent, color: palette.text, fontSize: 13 } }, notice) : null,
        h('div', { role: 'tablist', style: { flex: '0 0 auto', display: 'flex', gap: 2, borderBottom: `1px solid ${palette.border}`, marginBottom: 12 } },
          ...tabItems.map((item) => h('button', {
            key: item.id,
            type: 'button',
            role: 'tab',
            'aria-selected': shownTab === item.id,
            disabled: item.locked,
            title: item.locked ? t('tab.locked') : undefined,
            onClick: () => {
              if (!item.locked) setTab(item.id)
            },
            style: {
              padding: '6px 12px',
              fontSize: 13,
              font: 'inherit',
              cursor: item.locked ? 'not-allowed' : 'pointer',
              color: shownTab === item.id ? palette.text : item.locked ? palette.tertiary : palette.secondary,
              opacity: item.locked ? 0.55 : 1,
              background: 'transparent',
              border: 'none',
              borderBottom: `2px solid ${shownTab === item.id ? palette.accent : 'transparent'}`,
              marginBottom: -1,
              fontWeight: shownTab === item.id ? 600 : 400,
            },
          }, item.label))),
        h('div', { style: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', paddingRight: 4, paddingBottom: 8 } },
          panel),
        dialog ? h(MappingDialog, {
          t,
          initial: dialog.initial,
          folders: dialog.initial.folder !== undefined && dialog.initial.folder !== ''
            ? [dialog.initial.folder]
            : unmappedFolders,
          localWorkspaces,
          pickDirectory,
          onCancel: () => setDialog(null),
          onConfirm: (mapping) => {
            const direction = dialog.direction
            setDialog(null)
            void run('add', async () => {
              await api('workspaces/add', mapping)
              if (direction === 'PUSH' || direction === 'PULL') {
                const value = await api(direction === 'PUSH' ? 'push' : 'pull', { folders: [mapping.folder] })
                setResult(value)
              }
              return t('identity.saved')
            })
          },
        }) : null,
        renaming ? h(RenameDialog, {
          t,
          current: renaming.folder,
          onCancel: () => setRenaming(null),
          onConfirm: (next) => rename(renaming.folder, next),
        }) : null,
        noteTarget ? h(NoteDialog, {
          t,
          folder: noteTarget.folder,
          current: noteTarget.note,
          onCancel: () => setNoteTarget(null),
          onConfirm: (note) => saveNote(noteTarget.folder, note),
        }) : null)
    }

    // One line of a mapping card: a label, a value that may be a long path, and
    // an optional muted suffix on the right.
    function CardLine({ t, label, value, mono, tone, suffix }) {
      return h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 } },
        h('span', { style: { color: palette.secondary, fontSize: 12, whiteSpace: 'nowrap' } }, `${label}：`),
        h(mono ? 'code' : 'span', {
          title: value,
          style: {
            ...(mono ? mono : null),
            color: tone || palette.text,
            fontSize: 12,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            minWidth: 0,
            flex: '1 1 auto',
          },
        }, value || t('card.never')),
        suffix === undefined || suffix === '' ? null : h('span', { style: { fontSize: 11, color: palette.tertiary, whiteSpace: 'nowrap' } }, suffix))
    }

    function WorkspaceCard({ t, row, checked, busy, onToggle, onPush, onPull, onNote, onRename, onRemove, pickDirectory, onEditSave }) {
      const local = row.local || { exists: false, files: 0 }
      const relay = row.relay || { exists: false, files: 0 }
      const pushed = formatTime(row.lastPush)
      const note = typeof row.note === 'string' ? row.note : ''
      const suffix = local.exists
        ? t('card.sessions', { count: local.files, size: formatBytes(relay.size) })
        : ''
      // Editing puts the two mapped directories into inputs, each with its own
      // directory picker: the local session directory is where push reads and
      // pull writes, the local project directory is what pull rewrites the
      // session header cwd to.
      const [editing, setEditing] = useState(false)
      const [draftLocal, setDraftLocal] = useState('')
      const [draftProject, setDraftProject] = useState('')
      const [picking, setPicking] = useState('')
      const [issue, setIssue] = useState('')

      const startEdit = () => {
        setDraftLocal(row.localPath ?? '')
        setDraftProject(row.projectPath ?? '')
        setIssue('')
        setEditing(true)
      }
      const stopEdit = () => { setEditing(false); setIssue('') }

      const browse = async (field) => {
        setPicking(field)
        try {
          const picked = await pickDirectory()
          if (typeof picked === 'string' && picked !== '') {
            if (field === 'local') setDraftLocal(picked)
            else setDraftProject(picked)
          }
        } catch (error) {
          setIssue(t('identity.pickerFailed', { message: error.message }))
        } finally {
          setPicking('')
        }
      }

      const saveEdit = () => {
        if (draftLocal.trim() === '') { setIssue(t('dialog.issue.local')); return }
        if (!isAbsoluteDirectoryPath(draftLocal)) { setIssue(t('dialog.issue.absolute')); return }
        onEditSave({ folder: row.folder, localPath: draftLocal.trim(), projectPath: draftProject.trim() })
      }
      return h('div', {
        style: {
          display: 'grid',
          gap: 5,
          padding: '10px 12px',
          border: `1px solid ${checked ? palette.accent : palette.border}`,
          borderRadius: 8,
          background: checked ? 'rgba(0,0,0,0.02)' : 'transparent',
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
          h('input', { type: 'checkbox', checked, onChange: onToggle }),
          h(CardLine, { t, label: t('card.relayName'), value: row.folder, mono: true, tone: palette.text })),
        // The description sits right under the folder name: it says what the
        // folder is for, which a bucket name rarely does.
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0, paddingLeft: 22 } },
          h('span', { style: { color: palette.secondary, fontSize: 12, whiteSpace: 'nowrap' } }, `${t('card.note')}：`),
          note === ''
            ? h('span', { style: { color: palette.tertiary, fontSize: 12 } }, t('card.never'))
            : h('span', {
              title: note,
              style: { color: palette.text, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flex: '1 1 auto' },
            }, note),
          h('button', {
            type: 'button',
            onClick: onNote,
            disabled: busy,
            style: { ...buttonStyle(false), fontSize: 11, padding: '1px 8px', flex: '0 0 auto' },
          }, note === '' ? t('card.noteAdd') : t('card.noteEdit'))),
        h('div', { style: { paddingLeft: 22, display: 'grid', gap: 5 } },
          editing ? h('div', { style: { display: 'grid', gap: 6 } },
            h('p', { style: { margin: 0, color: palette.tertiary, fontSize: 11, lineHeight: 1.6 } }, t('card.editHint')),
            h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 } },
              h('span', { style: { color: palette.secondary, fontSize: 12, whiteSpace: 'nowrap' } }, `${t('card.localSession')}：`),
              h('input', {
                value: draftLocal,
                onChange: (event) => setDraftLocal(event.target.value),
                placeholder: t('dialog.pathPlaceholder'),
                style: { ...inputStyle, flex: '1 1 auto', minWidth: 0, fontSize: 12 },
              }),
              h('button', {
                type: 'button',
                onClick: () => browse('local'),
                disabled: busy,
                style: { ...buttonStyle(false), fontSize: 11, padding: '1px 8px', flex: '0 0 auto' },
              }, picking === 'local' ? t('identity.picking') : t('dialog.browse'))),
            h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 } },
              h('span', { style: { color: palette.secondary, fontSize: 12, whiteSpace: 'nowrap' } }, `${t('card.localProject')}：`),
              h('input', {
                value: draftProject,
                onChange: (event) => setDraftProject(event.target.value),
                placeholder: t('dialog.pathPlaceholder'),
                style: { ...inputStyle, flex: '1 1 auto', minWidth: 0, fontSize: 12 },
              }),
              h('button', {
                type: 'button',
                onClick: () => browse('project'),
                disabled: busy,
                style: { ...buttonStyle(false), fontSize: 11, padding: '1px 8px', flex: '0 0 auto' },
              }, picking === 'project' ? t('identity.picking') : t('dialog.browse'))),
            issue === '' ? null : h('p', { role: 'alert', style: { margin: 0, color: palette.danger, fontSize: 11 } }, issue),
          ) : h('div', null,
            h(CardLine, { t, label: t('card.localSession'), value: row.localPath, mono: true, tone: palette.secondary }),
            h(CardLine, { t, label: t('card.localProject'), value: row.projectPath, mono: true, tone: palette.tertiary }),
            h(CardLine, {
              t,
              label: t('card.pushed'),
              value: pushed || '',
              tone: palette.secondary,
              suffix: pushed === null ? t('card.never') : suffix,
            }))),
        h('div', { style: { display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap', paddingLeft: 22 } },
          ...(editing
            ? [
                h('button', { type: 'button', onClick: stopEdit, disabled: busy, style: buttonStyle(false) }, t('dialog.cancel')),
                h('button', { type: 'button', onClick: saveEdit, disabled: busy, style: buttonStyle(true) }, t('card.save')),
              ]
            : [
                h('button', { type: 'button', onClick: onPush, disabled: busy || !row.mapped, style: { ...buttonStyle(true), opacity: row.mapped ? 1 : 0.5 } }, t('workspaces.push')),
                h('button', { type: 'button', onClick: onPull, disabled: busy || !row.mapped, style: { ...buttonStyle(false), opacity: row.mapped ? 1 : 0.5 } }, t('workspaces.pull')),
                h('button', { type: 'button', onClick: onRename, disabled: busy, style: buttonStyle(false) }, t('workspaces.rename')),
                h('button', { type: 'button', onClick: onRemove, disabled: busy, style: buttonStyle(false, true) }, t('workspaces.remove')),
                h('button', { type: 'button', onClick: startEdit, disabled: busy, style: buttonStyle(false) }, t('card.edit')),
              ])))
    }

    function randomMachineId() {
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
      let out = ''
      for (let index = 0; index < 8; index += 1) out += alphabet[Math.floor(Math.random() * alphabet.length)]
      return out
    }

    // Sidebar glyph: the same two-way arrows as icon.svg, drawn in
    // `currentColor` so the theme decides the tint.
    function PanelIcon({ size } = {}) {
      const pixels = typeof size === 'number' ? size : 18
      return h('svg', {
        viewBox: '0 0 64 64',
        width: pixels,
        height: pixels,
        fill: 'none',
        'aria-hidden': 'true',
        style: { display: 'block' },
      },
      h('path', { d: 'M18 26h22l-6-6 3-3 9 9-9 9-3-3 6-6H18z', fill: 'currentColor' }),
      h('path', { d: 'M46 38H24l6 6-3 3-9-9 9-9 3 3-6 6h22z', fill: 'currentColor', opacity: 0.85 }))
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
        // The sidebar entry is two registrations that share one id: a row in
        // `sidebar.panellist` (the sidebar owns the button and its label) and a
        // keyed cell in `main` (the page itself).
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'session-relay',
          order: 40,
          label: () => t('section.title'),
          locale: NS,
        }, ({ size } = {}) => h(PanelIcon, { size })))

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'session-relay',
          locale: NS,
        }, () => h('div', {
          style: { height: '100%', padding: '20px 24px', boxSizing: 'border-box', overflow: 'auto' },
        }, h(Section, { t, pickDirectory }))))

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
