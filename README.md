# 会话接力（Session relay）

在不同机器之间接力 DSH 会话历史。接力文件夹是唯一的目录来源：只有 `relay-index.json`
里映射过的工作区才会被读写。

## 安装

仓库地址：<https://github.com/savageno1/dsh-session-sync>

在**每台**要接力的机器上：

```
plugin_manager action=install_bundle target=github:savageno1/dsh-session-sync
```

管理器会 `pnpm add`、把包写进 profile 的 `dependencies`、自动加入 `dsh.profile.bundles`
并应用插件自带的 `cordis.patch.yml`（entry id `session-relay`），无需手工改 profile 文件。

> 本机若已用 `link:` 装着开发版，`install_bundle` 会因 `already-installed` 拒绝，先
> `plugin_manager action=remove_bundle target=@local/dsh-session-relay` 再装。

## 它解决什么

上班用的工作电脑上的 DSH 会话，回到家打开家里的 DSH 能直接接着聊——只要两台机器共用一个同步文件夹（iCloud Drive、坚果云、OneDrive、NAS 挂载等）。

不需要任何 API 密钥，也不调用任何第三方服务。

## 模型

```
接力文件夹/
├── relay-index.json          # 目录索引：文件夹 ↔ 各机器的本机路径
├── sessions/
│   └── <工作区文件夹>/       # 该工作区的会话目录（整目录）
│       └── <会话 id>/
└── .backup/
    └── <工作区文件夹>/
        └── <机器码>_PUSH_20261221-193000/   # 被覆盖的那一侧
```

- **索引** `relay-index.json`：每个工作区一条，`hosts` 里按机器唯一识别码记录该机器把它映射到哪个本机路径。
  文件不存在时，按 `sessions/` 下已有的文件夹生成默认索引（`hosts` 为空）。
  每个机器只写自己那一格，写入用临时文件 + rename，不会留下半个 JSON。
- **推送**：把本机 `sessions/<projectKey(本机路径)>/` 整目录覆盖到 `sessions/<工作区文件夹>/`，
  覆盖前把接力侧原样备份成 `<机器码>_PUSH_<时间戳>/`。
- **拉取**：把 `sessions/<工作区文件夹>/` 整目录覆盖回本机，覆盖前把本机侧备份成
  `<机器码>_PULL_<时间戳>/`，并逐会话把会话头 `cwd` 改写为本机路径。
- **批量**：列表里勾选多个工作区，一次推送或拉取，串行执行，逐个汇报结果。
- 每个工作区保留最近 **10 份**备份，更早的自动清理。

## 配置

打开 **设置 → 会话接力**：

- **接力文件夹**：承载接力的共享目录，必填。保存后自动生成索引文件并列出文件夹里已有的工作区。
- **本机名称**：显示在索引里，留空自动用主机名。
- **本机唯一识别码**：用于备份目录命名与索引槽位，留空自动生成 8 位（`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`，
  去掉易混的 I/L/0/O/1），建议记下来。
- **工作区列表**：每行一个工作区文件夹。点「添加映射」选择接力文件夹里的文件夹名与本机工作区目录；本机目录可以直接从下拉列表里选已注册的 DSH 工作区，也可以浏览或手输。
  未映射的工作区不会出现在列表里，也不会被推送或拉取。

## 用法

- `session_relay_push`：本机 → 接力文件夹（下班前）
- `session_relay_pull`：接力文件夹 → 本机（到家后）
- `session_relay_status`：查看接力文件夹、索引与各工作区的会话数

设置界面通过本机回环地址 `/api/session-relay/*` 与插件通信，只接受来自 `127.0.0.1` 的请求。

## 约束

- 同步前请**完全退出 DSH**，避免复制到写一半的文件。
- 有**正在运行的会话**时，该工作区的拉取会被拒绝（推送仍可读取快照）。
- 两台机器的**工作区路径可以不同**：索引里各自记录本机路径，拉取时改写会话头 `cwd`。
- 接力文件夹里的工作区按**文件夹名**区分；两台机器对同一项目应使用相同的文件夹名。
- 采用接力式使用：同一时刻只在一台机器上跑，不要双向同时同步。
