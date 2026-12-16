# 会话接力

## 功能

- 在共享文件夹与本机之间接力会话历史（`$DSH_HOME/sessions`）和附件（`$DSH_HOME/attachments`）。
- 共享目录只存「接力工作区」：每个工作区是 `<targetDir>/sessions/<工作区名称>/` 文件夹。
- 推送时按本机工作区名称创建文件夹，把本机会话原样写入；拉取时把会话头 `cwd` 改写为本机路径并挂到本机工作区。
- 拉取时自动补建本机缺失的工作区：配置了 `repo` 的执行 `git clone`，否则创建空目录。
- 共享目录里的旧布局（按本机拼写分桶）按映射自动迁移；不再整体镜像，也不会删除对侧没有的会话。
- 提供 `session_relay_push`、`session_relay_pull`、`session_relay_status` 三个工具。
- 在 **设置** 界面提供「会话接力」分区：状态总览、推送/拉取/清理按钮、会话同步状态列表、接力文件夹与工作区映射编辑。

## 设置界面

分区注册在 `settings.section` 插槽（`id: session-relay`，`order: 60`），由
`dsh-client-ui-settings-general` 渲染。面板通过 `POST /api/session-relay/{config,status,sessions,push,pull,cleanup,config/update}`
与宿主插件通信：

- `config` / `status` / `sessions` 只读；`config/update` 带 `expectedRevision` 做乐观并发校验，
  冲突返回 `SETTINGS_CONFLICT` 并提示用户刷新。
- 配置写入走 `dsh-settings` 的 `update(ns, patch, expectedRevision)`，
  插件配置声明为 `volatile`，因此**改动即时生效**，无需重启 DSH。
- **保存了不同的接力文件夹路径时，宿主会清空所有工作区对照**（`workspaces: []`），
  面板随后重新加载 `status.relayFolders`（新文件夹里的工作区列表）。
- 路由仅监听 `127.0.0.1`，并用浏览器会话 Cookie 校验请求来源。
- 「接力文件夹中的工作区」列出 `status.relayFolders`：共享目录 `sessions/` 下的文件夹及会话数，
  点「映射」弹出维护框（文件夹名预填，选择本机工作区目录）。
- 「本机工作区」列出 `status.localWorkspaces` 中**尚未映射**的本机工作区（含会话数）。
  `localWorkspaces` 按会话头里的真实 `cwd` 分组（项目目录名是不可逆的有损编码，不能反解），
  `mapped` 由宿主把每条映射的 `localPath` 与本机路径归一化后比对得出；已映射的不再显示。
- 维护框里名称即接力文件夹名（可编辑），本机路径通过 `uiWorkspace.pickDirectory()`
  调起系统目录选择器（跨平台，失败时回退应用内选择器）；名称/路径缺失、路径不是绝对路径、
  名称或路径重复时字段标红并提示，无法保存。

### 推送 / 拉取时的会话归属

DSH 的工作区成员关系按会话头里的 `cwd` 计算，并要求该目录真实存在（`attachSession` 会用
`realpath` 比对工作区路径），因此只把文件同步过来、只建目录是不够的。

**推送（`push()`）**

1. 附件按内容寻址，只做合并复制（`mergeDirectory`），从不删除。
2. `migrateSharedWorkspaces()`：把共享目录里按本机拼写分桶的旧会话搬进映射对应的
   `<工作区名称>` 文件夹（幂等，不重写头行）。
3. 对每条映射：按本地工作区名称 `mkdir` 接力文件夹，扫描本机 `localPath` 下的会话，
   跳过运行中的会话，把每个会话原样复制到 `<targetDir>/sessions/<name>/<会话 id>/`。
4. 内容比较：头行（除 `cwd` 外）与正文哈希都相同则视为已同步，不重复复制；不同则覆盖共享副本（推送优先）。
5. 结果写入 `.relay-manifest.json`。

**拉取（`pull()`）**

1. 先 `bootstrapWorkspaces()`：确保每个 `localPath` 存在（必要时 `git clone`），拒绝在本平台非完全限定的路径。
2. 附件同样只做合并复制。
3. 共享目录旧布局迁移（同上）。
4. 对每条映射：读取 `<targetDir>/sessions/<name>/` 下的会话，跳过运行中的会话，复制到本机
   `projectKey(localPath)` 桶并把头行 `cwd` 改写为 `localPath`；内容相同则不重复复制，不同则覆盖本地副本（拉取优先）。
5. `attachSessions()`：刷新注册表的头索引后调用 `attachSession()`，让会话立即出现在对应工作区，
   而不是等待只在首次初始化时运行的历史归组。

**清理（`cleanup()`）**：只针对 manifest 里记录过、且本机已不存在的共享会话，把它们移到
`<targetDir>/.relay-trash/<时间>/<工作区>/`，可恢复；首次点击只统计数量，确认后才移动。

**接力文件夹是前置条件**：`targetDir` 未保存时，面板显示门禁提示并禁用推送/拉取；
宿主侧 `push()` / `pull()` 也要求它在本机是完全限定且存在的目录，
避免 `/Users/...` 这类路径在 Windows 上被解析到当前盘符根目录、在 C 盘乱建目录。

## 会话同步状态

`sessions` 端点返回本机与共享目录的会话并集，每行带 `sync` 状态：
`synced`（一致）、`behind`（本机更新，待推送）、`missing`（共享目录从未出现）、
`remote-only`（仅共享目录有，拉取后可用）。两侧都存在时用内容指纹（头行除 `cwd` 外 + 正文哈希）比较，
避免因头行改写而永远显示「待推送」。标题取自投影缓存
（`~/.dsh/storages/session_projcache.json`），运行中 / 已归档标记来自宿主
`sessionController` 与 `workspaceRegistry`。结果缓存 15 秒，推送/拉取后失效。

客户端 bundle 是手写的 `lib/client.js`（无构建步骤），由 DSH 通过
`window.__ModuleLoader__.load({ id, factory })` 加载，`inject: ['slots', 'locale', 'uiWorkspace']`
（`uiWorkspace` 提供跨平台的目录选择器；`package.json` 的 `dsh.client.inject` 声明其来源
`@deepseek-ai/dsh-client-ui-workspace`）。

## 用法

1. 打开 **设置 → 会话接力**，先填写并保存接力文件夹 `targetDir`（iCloud Drive / 坚果云 / OneDrive / NAS 挂载均可）。
2. 在「接力工作区」里把接力文件夹中的工作区文件夹映射到本机工作区目录（或从「本机工作区」点「映射」）。
3. 完全退出 DSH。
4. 在工作机上点「推送到共享文件夹」。
5. 在家用机上点「从共享文件夹拉取」，缺失的工作区会被创建或克隆。
6. 重新打开 DSH，会话即可继续；「会话同步状态」会列出每个会话的同步情况。

## 限制

- 接力文件夹里的工作区按**文件夹名**区分，本机路径通过映射关联；两台机器对同一项目应使用相同的文件夹名。
- 未映射的本机会话不会被推送，也不会出现在本机工作区里。
- `localPath` 必须是本平台完全限定的真实目录。
- 同步前建议退出 DSH，运行中同步可能复制到未写完的会话文件。
- 正在运行的会话不会被搬迁（`running-skipped`），请在退出 DSH 后重试。
- 同一时刻只应在一台机器上同步，避免双向冲突。
- 不复制凭据、`node_modules`、日志与锁文件。
