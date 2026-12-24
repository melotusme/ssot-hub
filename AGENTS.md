# AGENTS.md

项目背景见 [BRIEF.md](BRIEF.md) 和 [GLOSSARY.md](GLOSSARY.md)。

## GitHub Actions 额度约束（必须遵守）

账户是 GitHub Free，私有仓库每月只有 $12 的 Actions 额度，用完后 Actions 会被暂停（预算为 $0，不会扣费）。macOS runner 单价约为 Linux 的 10 倍，是主要开销。

- **macOS 版本只在本机构建**：构建、测试、签名、打包、上传都在本机 Mac 上做。不要在私有仓库的工作流里使用 `macos-*` runner，检查、测试、发布工作流都一样。
- **不要定时任务**：不要添加 `schedule` / cron 触发的工作流，发布只能手动触发。
- 新增或修改工作流前，先确认不会加回 macOS runner 或定时触发；拿不准就先问用户。
- 公开仓库的 Actions 免费，不受以上额度限制。
- 本项目现状（2026-11-07 起）：仓库 `melotusme/ssot-hub` 公开，Actions（含 macOS）免费。`verify.yml` 在 push 时跑前端检查和 macOS / Windows 打包；预览版用手动触发的 `release.yml` 在 CI 构建并发布：`gh workflow run "Publish preview release" -R melotusme/ssot-hub -f tag=v<版本>-preview.<n>`。
- 仓库是公开的：不要把真实机器名、本机路径、IP、账号或台账数据写进代码、文档、测试或提交说明。

## PanePals 程序发布与素材分发

- GitHub 只发布桌宠程序及其代码、必要说明与校验文件。桌宠素材不得上传。原画、形象包、动作图集、画风、参考图、预览、视频、素材压缩包和私人清单均不得提交到 Git、Release、Actions、构建附件或其他外部服务。不得放进程序包、SSOT Hub、同步快照或日志。
- 在仓库外本地维护素材源。更新与安装统一由 SSOT Hub 的桌宠管理入口执行，程序从正式 Release 下载校验，素材仅本地处理并通过 SSH 直接传给用户指定的家庭设备。逐包比对完整文件名和 SHA-256，保留其他形象、用户配置和登录启动偏好。设备名单和路径只放本机。
- 每次提交、构建和发布前分别核对暂存区、包内文件与发布附件。有素材或不确定时停止发布并说明。需要更换素材源或清单结构时同步检查 SSOT Hub 的分发与验证逻辑。桌宠与系统更新使用独立的设备范围。
