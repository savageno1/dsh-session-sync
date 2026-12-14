# 会话接力（Session relay）

在不同机器之间接力 DSH 会话历史与附件，并在首次拉取时创建缺失的工作区。

## 安装

仓库地址：<https://github.com/savageno1/dsh-session-sync>

在**每台**要接力的机器上（先把接力文件夹目录配好，见下文「配置」）：

```
plugin_manager action=install_bundle target=github:savageno1/dsh-session-sync#0b77f6792860f7f32e12370772a9e27b0c1913ca
```

管理器会 `pnpm add`、把包写进 profile 的 `dependencies`、自动加入 `dsh.profile.bundles`
并应用插件自带的 `cordis.patch.yml`（entry id `session-relay`），无需手工改 profile 文件。

也可以只写仓库名（装默认分支最新提交）：

```
plugin_manager action=install_bundle target=github:savageno1/dsh-session-sync
```

> 本机若已用 `link:` 装着开发版，`install_bundle` 会因 `already-installed` 拒绝，先
> `plugin_manager action=remove_bundle target=@local/dsh-session-relay` 再装。

## 它解决什么

上班用的工作电脑上的 DSH 会话，回到家打开家里的 DSH 能直接接着聊——只要两台机器共用一个同步文件夹（iCloud Drive、坚果云、OneDrive、NAS 挂载等）。

## 不需要任何 API 密钥

插件只做两件事：

1. 用 `rsync` 在 `$DSH_HOME/sessions`、`$DSH_HOME/attachments` 与共享目录之间镜像；
2. 拉取后用 `git clone`（或直接建目录）补上本机缺失的工作区。

不调用任何第三方 API，不读取凭据文件。

## 配置

打开 **设置 → 会话接力**，或直接在本页设置：

- **targetDir**：承载接力的共享目录，**必填**。填成云盘目录即可自动跨机，例如
  `~/Library/Mobile Documents/com~apple~CloudDocs/DSH-Sync`；输入框右侧的「浏览…」
  会调起系统目录选择器（macOS / Windows / Linux 原生对话框，不可用时回退应用内选择器），
  也可以直接输入绝对路径。
  **没有保存接力文件夹之前，推送、拉取与会话同步状态都不可用**（设置页会给出提示，
  工具调用也会拒绝执行），避免把会话镜像到一个你没有指定的默认位置。
- **workspaces**：需要在本机补建的工作区。`path` 必须与产生会话那台机器上的路径**完全一致**（会话按路径归档）；`repo` 填写后会 `git clone`，留空则只建空目录。
  编辑工作区时，面板会列出**本机已有但尚未映射的工作区**（含会话数），点「映射」打开维护框：
  - **工作区名称**：只读，由所选目录名自动推导，保存后可在上方列表里修改；
  - **本机路径**：点「浏览…」调用系统目录选择器（macOS / Windows / Linux 各自的原生对话框，
    不可用时回退到应用内选择器），也可以直接输入绝对路径；
  - 名称或路径缺失、路径不是绝对路径时字段标红并给出提示，此时无法保存。
  已映射的工作区不再出现在下方列表中，也不会重复添加。

同一页面还能看到当前状态（接力文件夹、共享目录是否存在、共享/本机/已配置工作区数量），
并直接执行推送与拉取。设置改动即时生效，不需要重启 DSH。

## 会话同步状态

设置页在接力文件夹保存后会列出**本机与共享目录中的全部会话**，逐个给出同步状态：

| 状态 | 含义 |
| --- | --- |
| 已同步 | 本机与会话在共享目录中大小、时间一致 |
| 待推送 | 本机版本比共享目录新（或共享目录里没有） |
| 未推送 | 本机有、共享目录从未出现过 |
| 仅共享 | 只存在于共享目录，本机还没有（拉取后可用） |

可按状态筛选、按标题或会话 ID 搜索，并标注运行中 / 已归档的会话。

## 用法

在 **设置 → 会话接力** 里点按钮，或在插件提供的工具里直接调用（也可以让 agent 调用）：

- `session_relay_push`：本机 → 共享目录（下班前）
- `session_relay_pull`：共享目录 → 本机（到家后）
- `session_relay_status`：查看状态

推送与拉取都要求先保存接力文件夹目录，否则会返回错误提示。

设置界面通过本机回环地址 `/api/session-relay/*` 与插件通信，只监听 `127.0.0.1`，
并用浏览器会话 Cookie 校验来源，不对局域网开放。

## 约束

- **先设置接力文件夹**，再使用同步功能。
- 同步前请**完全退出 DSH**，避免同步写一半的文件。
- 两台机器的**工作区路径必须一致**，否则会话不会出现在列表里。
- 采用接力式使用：同一时刻只在一台机器上跑，不要双向同时同步。
