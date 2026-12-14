# 会话接力

## 功能

- 在共享文件夹与本机之间镜像会话历史（`$DSH_HOME/sessions`）和附件（`$DSH_HOME/attachments`）。
- 拉取时自动补建本机缺失的工作区：配置了 `repo` 的执行 `git clone`，否则创建空目录。
- 提供 `session_relay_push`、`session_relay_pull`、`session_relay_status` 三个工具。
- 在 **设置** 界面提供「会话接力」分区：状态总览、推送/拉取按钮、会话同步状态列表、共享目录与工作区编辑。

## 设置界面

分区注册在 `settings.section` 插槽（`id: session-relay`，`order: 60`），由
`dsh-client-ui-settings-general` 渲染。面板通过 `POST /api/session-relay/{config,status,sessions,push,pull,config/update}`
与宿主插件通信：

- `config` / `status` / `sessions` 只读；`config/update` 带 `expectedRevision` 做乐观并发校验，
  冲突返回 `SETTINGS_CONFLICT` 并提示用户刷新。
- 配置写入走 `dsh-settings` 的 `update(ns, patch, expectedRevision)`，
  插件配置声明为 `volatile`，因此**改动即时生效**，无需重启 DSH。
- 路由仅监听 `127.0.0.1`，并用浏览器会话 Cookie 校验请求来源。
- 工作区编辑区下方列出 `status.localWorkspaces` 中**尚未映射**的本机工作区（含会话数，
  `mapped` 由宿主用 `expand()` 归一化后比对得出）；已映射的不再显示。点「映射」弹出维护框：
  工作区名称只读（由所选目录推导），本机路径通过 `uiWorkspace.pickDirectory()`
  调起系统目录选择器（跨平台，失败时回退应用内选择器）；名称/路径缺失或路径不是绝对路径时
  字段标红并提示，无法保存。

**接力文件夹是前置条件**：`targetDir` 未保存时，面板显示门禁提示并禁用推送/拉取，
会话列表也不展示；宿主侧 `push()` / `pull()` 同样抛错拒绝，避免会话被镜像到
用户从未指定的默认目录。`targetDir` 右侧的「浏览…」按钮同样通过
`uiWorkspace.pickDirectory()` 调起系统目录选择器，选中的绝对路径直接填入输入框。

## 会话同步状态

`sessions` 端点返回本机与共享目录的会话并集，每行带 `sync` 状态：
`synced`（一致）、`behind`（本机更新，待推送）、`missing`（共享目录从未出现）、
`remote-only`（仅共享目录有，拉取后可用）。标题取自投影缓存
（`~/.dsh/storages/session_projcache.json`），运行中 / 已归档标记来自宿主
`sessionController` 与 `workspaceRegistry`。结果缓存 15 秒，推送/拉取后失效。

客户端 bundle 是手写的 `lib/client.js`（无构建步骤），由 DSH 通过
`window.__ModuleLoader__.load({ id, factory })` 加载，`inject: ['slots', 'locale', 'uiWorkspace']`
（`uiWorkspace` 提供跨平台的目录选择器；`package.json` 的 `dsh.client.inject` 声明其来源
`@deepseek-ai/dsh-client-ui-workspace`）。

## 用法

1. 打开 **设置 → 会话接力**，先填写并保存共享目录 `targetDir`（iCloud Drive / 坚果云 / OneDrive / NAS 挂载均可），再配置工作区。
2. 完全退出 DSH。
3. 在工作机上点「推送到共享文件夹」。
4. 在家用机上点「从共享文件夹拉取」，缺失的工作区会被创建或克隆。
5. 重新打开 DSH，会话即可继续；「会话同步状态」会列出每个会话的同步情况。

## 限制

- 会话按**工作区绝对路径**归档（如 `/Users/ray/projects/casz`）。两台机器的工作区路径必须一致，否则会话不会显示。
- 同步前需退出 DSH，运行中同步可能复制到未写完的会话文件。
- 同一时刻只应在一台机器上同步，避免双向冲突。
- 不复制凭据、`node_modules`、日志与锁文件。
