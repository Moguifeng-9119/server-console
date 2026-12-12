# ServerConsole

**找到显存够用的 GPU，看清占用用户，在一个桌面进入实验、终端与文件。**

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português (Brasil)](README.pt-BR.md)

[下载](https://github.com/Moguifeng-9119/server-console/releases/latest) · [反馈问题](https://github.com/Moguifeng-9119/server-console/issues) · [更新日志](CHANGELOG.md) · [CI](https://github.com/Moguifeng-9119/server-console/actions/workflows/ci.yml)

![多服务器 GPU 资源总览](assets/screenshots/overview.png)

<details>
<summary>查看操作演示</summary>

![查看操作演示](assets/demo/workflow.gif)

[观看 WebM 演示](assets/demo/workflow.webm)

</details>

## 0.22.1 更新

- 在[设置 → 外观](assets/screenshots/settings.png)中将主题设为“浅色”、面板效果设为“玻璃”。无需修改 Windows 的透明效果。手动停止的端口转发重启后仍保持关闭，保存快捷命令后服务器页立即更新。

- 并行命令按服务器显示退出状态和输出。切换页面后可继续查看最近一轮结果，打开[命令历史](assets/screenshots/commands.png)可按命令或服务器搜索。

- 用[远程编辑器](assets/screenshots/editor.png)修改 YAML、JSON 和 Python，保存前并排核对差异。大日志可分块搜索。[个人队列](assets/screenshots/queue.png)支持排序和失败暂停。Slurm 支持预览脚本、提交、跟踪和确认取消自己的单个作业。

- 在工作台的“监控来源”里选择 SSH 直连或[常驻采集器](docs/HEADLESS-MONITOR.md)。在[告警中心](assets/screenshots/deliveries.png)查看 Webhook 和飞书通知的送达、重试与待确认状态。

- 在 GPU 进程中查看用户、显存和进程利用率，点击已核实的实验名进入对应记录。实验页可保存环境快照、导出 JSON，也能通过 SSH 只读查看 MLflow。

- 按步数或运行时长对齐，最多同时对比 8 次实验。设置、告警和传输改用浅色半透明抽屉，支持拖动边缘或用键盘调节宽度。

- 持久化训练 Run 串联启动命令、参数、退出码、JSONL/文本指标、曲线与异常证据。主页可切换“资源”和“实验”；训练指标保留 30 天并自动清理。

- GPU、系统和进程分层采集已接入实际调度。未知指标保留未知状态，时间戳与断流间隔独立记录；主页保持每行四张 GPU 圆形仪表。

- 实验工作区保存服务器、目录、GPU、tmux、日志和服务信息；终端搜索、分屏布局和文件快捷入口保留操作上下文。

- 任务退出码与停止结果反映远端实际执行；终止前核对进程启动标识，防止 PID 复用误杀。离线状态进入告警规则和手机摘要。

- 历史支持 30 分钟、1 小时、12 小时、1 天、1 周，提供多卡对比、磁盘与网络指标、导出及任务/告警事件标记。原始数据保留 24 小时，分钟汇总保留 30 天并自动清理。

- 工作台提供任务卡、增量训练日志、GPU 可用提醒、告警规则、容器和服务隧道模板。

- 文件同步先预览变更和排除规则，再确认执行。保存即上传区分排队、上传中、成功和失败，只有传输完成后才更新成功时间。

- 诊断与不含凭据的配置备份用于恢复和迁移。HTTPS Webhook 默认关闭，需主动配置；独立启动的无界面采集器可在桌面关闭后继续保存历史。

[0.22.1 发布说明](docs/RELEASE-v0.22.1.md) · [验证记录](docs/VALIDATION-0.22.1.md) · [工作区与工具指南](docs/WORKBENCH-GUIDE.md)

## 开始使用

在 Release 中选择实际附带的安装包。Windows 包未签名，SmartScreen 可能提示；使用该版本附带的 SHA-256 文件核对下载内容。macOS/Linux 以对应工作流与已上传附件的实际结果为准。

添加或导入 SSH 连接，核对主机指纹，再打开主页或工作台。GPU 监控需要远端 nvidia-smi，系统监控读取 Linux /proc。空闲显存是观测值，不代表预约或独占。

[使用与恢复指南](docs/USER-GUIDE.zh-CN.md) · [安全说明](SECURITY.md) · [常驻采集器](docs/HEADLESS-MONITOR.md)

## 开发

```sh
git clone https://github.com/Moguifeng-9119/server-console.git
cd server-console
npm ci
npm run dev
```

浏览器页面是明确标注的模拟演示。真实 SSH、终端和 SFTP 需要 Electron 桌面进程。

```sh
npm run electron:dev
```

React 18 · TypeScript · Electron · Vite · ssh2 · SQLite. [package.json](package.json) · [架构](docs/ARCHITECTURE.md)

```sh
npm run lint
npm run typecheck
npm test
npm run smoke
npm run build
npm run test:ui
npm run test:workflow
npm run test:editor
npm run test:orchestration
npm run test:previews
```

## 验证与范围

验证记录列出了真机 SSH、桌面安装包和十台模拟主机的测试结果、设备配置与未验证项目。

[当前版本验证记录](docs/VALIDATION-0.22.1.md) · [打包流程](.github/workflows/package.yml) · [性能测试方法](docs/BENCHMARKS.md)

## 语言与指南

应用和 README 均提供十种语言，机器辅助翻译仍需母语审校。远程命令保留原文。截图和动图均使用浅色主题与模拟数据。

[实验看板](assets/screenshots/experiments.png) · [实验工作区](assets/screenshots/workspace.png) · [提醒与规则](assets/screenshots/reminders.png) · [备份与迁移](assets/screenshots/backup.png) · [历史监控](assets/screenshots/history-zh.png) · [设置](assets/screenshots/settings.png) · [全部截图](assets/screenshots/)

[语言支持](docs/LOCALIZATION.md) · [参与贡献](CONTRIBUTING.md) · [MIT](LICENSE)
