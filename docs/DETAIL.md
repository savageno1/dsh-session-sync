# 会话接力

## 功能

- 在接力文件夹与本机之间整目录接力会话历史（`$DSH_HOME/sessions/<projectKey>/`）。
- 接力文件夹是唯一的目录来源：`<targetDir>/sessions/<工作区文件夹>/` 存放每个工作区的会话目录，
  `<targetDir>/relay-index.json` 记录文件夹与各机器本机路径的对照关系。
- 索引文件不存在时，按 `sessions/` 下已有的文件夹生成默认索引（`hosts` 为空）；
  写入用临时文件 + rename，不会留下半个 JSON。
- 推送：把本机会话目录整目录覆盖到接力文件夹，覆盖前把接力侧备份成
  `<机器码>_PUSH_<YYYYMMDD-HHmmss>/`。
- 拉取：把接力文件夹整目录覆盖回本机，覆盖前把本机侧备份成
  `<机器码>_PULL_<YYYYMMDD-HHmmss>/`，并逐会话把会话头 `cwd` 改写为本机路径。
- 批量推送 / 批量拉取：勾选多个工作区一次执行，串行、逐个汇报结果。
- 每个工作区保留最近 10 份备份，更早的自动清理。
- 提供 `session_relay_push`、`session_relay_pull`、`session_relay_status` 三个工具。
- 在 **设置** 界面提供「会话接力」分区：本机身份、索引状态、工作区列表、批量与单个推送/拉取、备份列表。

## 目录结构

```
接力文件夹/
├── relay-index.json
├── sessions/<工作区文件夹>/<会话 id>/
└── .backup/<工作区文件夹>/<机器码>_<PUSH|PULL>_<时间戳>/
```

索引条目：

```json
{
  "version": 1,
  "createdAt": "2026-12-21T11:30:00.000Z",
  "updatedAt": "2026-12-21T11:30:00.000Z",
  "workspaces": [
    {
      "folder": "casz",
      "createdAt": "2026-12-21T11:30:00.000Z",
      "hosts": {
        "ABCDEFGH": {
          "name": "work-mac",
          "localPath": "/Users/ray/projects/casz",
          "lastPush": "2026-12-21T11:30:00.000Z",
          "updatedAt": "2026-12-21T11:30:00.000Z"
        }
      }
    }
  ]
}
```

每个机器只写自己 `hosts` 里的那一格，不会覆盖其他机器的记录。

## 本机身份

- **本机名称**：显示在索引里，留空自动用主机名。
- **本机唯一识别码**：8 位 Base32，字符集 `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`
  （去掉易混的 I/L/0/O/1），首次启用自动生成并持久化到插件配置，用于备份目录命名与索引槽位。

## 设置界面

分区注册在 `settings.section` 插槽（`id: session-relay`，`order: 60`），由
`dsh-client-ui-settings-general` 渲染。面板通过 `POST /api/session-relay/{config,config/update,workspaces,workspaces/add,workspaces/remove,push,pull,backups,status}`
与宿主插件通信：

- `config` / `workspaces` / `backups` / `status` 只读；`config/update` 带 `expectedRevision` 做乐观并发校验。
- 配置写入走 `dsh-settings` 的 `update(ns, patch, expectedRevision)`，插件配置声明为 `volatile`，
  因此**改动即时生效**，无需重启 DSH。
- 路由仅监听 `127.0.0.1`，并校验 `Host` 与 `Sec-Fetch-Site`，拒绝跨站请求。

## 推送 / 拉取

**推送（`push()`）**

1. 从索引解析本次要处理的工作区：显式指定的，或本机映射过的全部。
2. 本机侧目录 = `$DSH_HOME/sessions/<projectKey(本机路径)>`；接力侧 = `<targetDir>/sessions/<工作区文件夹>`。
3. `replaceDirectory(local, relay, { backup })`：先把本机目录复制到接力侧的临时目录，
   再把接力侧 rename 到备份目录，最后把临时目录 rename 成接力侧。任一步失败都会把备份搬回去。
4. 备份保留最近 10 份。

**拉取（`pull()`）**

1. 接力侧不存在时报错，先推送一次。
2. 本机侧存在**正在运行的会话**（`ctx.get('sessions').get(id)` 命中目录名或会话头 `id`）时拒绝该工作区：
   整目录替换会把运行中的会话从宿主脚下抽走。
3. 先把本机侧整目录复制到备份目录（跨卷时用复制 + 删除），再执行 `replaceDirectory(relay, local, { prepare })`。
4. `prepare` 在暂存目录上逐个会话调用 `rewriteSessionCwd(dir, localPath)`，把会话头 `cwd` 改写为本机路径；
   非会话目录的改写失败被忽略。
5. `primeProjectionCache()`：逐个会话重建投影缓存记录。缓存记录绑定会话生命周期（`version`、
   `createdAt`、`cwd`、`isSeeded`），`cwd` 被改写后，另一台机器写下的记录不再匹配：冷列表按 header
   读缓存，读不到标题，会话行显示「未命名」，直到点开会话才会重建。这里用
   `sessionData.open(id, { mode: 'write' })` + `sessions.prepare(data, { mode: 'restore' })` 打开会话，
   再 `sessionProjectionCache.write(session)` 按新身份落一条记录；记录仍匹配的会话跳过（不重开、
   也不会多出 resume 标记）。
6. `attachSessions()`：刷新注册表的头索引后逐个 `attachSession()`，让会话立即出现在对应工作区。

**备份命名**：`<机器码>_<PUSH|PULL>_<YYYYMMDD-HHmmss>`，同一秒内重复时追加 `-2`、`-3`……

## 用法

1. 打开 **设置 → 会话接力**，填写并保存接力文件夹。
2. 确认本机名称与识别码，点「保存」。
3. 点「添加映射」，选择接力文件夹里的工作区文件夹与本机工作区目录。
4. 完全退出 DSH。
5. 在工作机上勾选工作区点「推送所选」（或单个「推送」）。
6. 在家用机上勾选同一批工作区点「拉取所选」。
7. 重新打开 DSH，会话即可继续。

## 限制

- 同步前建议退出 DSH；推送会读取运行中会话的当前状态，拉取则会直接拒绝。
- 接力文件夹里的工作区按**文件夹名**区分，两台机器对同一项目应使用相同的文件夹名。
- 未映射的工作区不会被推送，也不会被拉取。
- 同一时刻只应在一台机器上同步，避免双向冲突。
- 索引文件被手工改坏时面板会显示错误，但不会自动覆盖它。
