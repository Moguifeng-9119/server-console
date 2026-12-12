# ServerConsole

**找到顯存足夠的 GPU，確認使用者，在同一桌面開啟實驗、終端與檔案。**

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português (Brasil)](README.pt-BR.md)

[下載](https://github.com/Moguifeng-9119/server-console/releases/latest) · [回報問題](https://github.com/Moguifeng-9119/server-console/issues) · [更新日誌](CHANGELOG.md) · [CI](https://github.com/Moguifeng-9119/server-console/actions/workflows/ci.yml)

![多部伺服器的 GPU 資源總覽](assets/screenshots/overview.png)

<details>
<summary>觀看操作示範</summary>

![觀看操作示範](assets/demo/workflow.gif)

[觀看 WebM 示範](assets/demo/workflow.webm)

</details>

## 0.22.1 更新

- 在[設定 → 外觀](assets/screenshots/settings.png)中選取「淺色」主題及「玻璃」面板效果，無須變更 Windows 的透明設定。手動停止的連接埠轉送會在重新啟動後維持關閉。儲存快捷命令後，伺服器頁面會立即更新。

- 平行指令會分別顯示各伺服器的輸出與結束狀態。切換頁面後仍可查看最近一次結果，並依指令或伺服器搜尋[指令記錄](assets/screenshots/commands.png)。

- 用[遠端編輯器](assets/screenshots/editor.png)修改 YAML、JSON 和 Python，儲存前並排核對差異。大型日誌可分段搜尋。[個人佇列](assets/screenshots/queue.png)支援排序及失敗暫停。Slurm 支援預覽指令稿、提交、追蹤和確認取消自己的單一作業。

- 在工作台的「監控來源」選擇 SSH 直連或[常駐收集器](docs/HEADLESS-MONITOR.md)。在[警示中心](assets/screenshots/deliveries.png)查看 Webhook 和飛書通知的送達與重試記錄。

- 依使用者、顯示記憶體與使用率查看 GPU 行程。開啟已核實的實驗、記錄環境、匯出 JSON，或透過 SSH 唯讀瀏覽 MLflow。

- 依步數或執行時間對齊，最多可同時比較 8 次實驗。設定、警示與傳輸採用淺色半透明抽屜，可拖曳邊緣或用鍵盤調整寬度。

- 持久化訓練 Run 串聯啟動命令、參數、結束碼、JSONL／文字指標、曲線與異常證據。首頁可切換「資源」和「實驗」；訓練指標保留 30 天並自動清理。

- GPU、系統與程序分層採集已接入實際排程。未知指標維持未知，保留時間戳與中斷區間；首頁固定每列四個 GPU 圓形儀表。

- 實驗工作區儲存伺服器、目錄、GPU、tmux、日誌與服務資訊；終端搜尋、分割版面與檔案捷徑保留操作情境。

- 任務退出碼與停止結果反映遠端實際執行；停止前核對程序啟動識別，防止 PID 重用誤殺。離線狀態同步至警示規則與手機摘要。

- 歷史提供 30 分鐘、1 小時、12 小時、1 天、1 週，以及多卡比較、磁碟與網路指標、匯出及事件標記。原始資料保留 24 小時，分鐘彙總保留 30 天並自動清理。

- 提供任務卡、增量訓練日誌、GPU 可用提醒、警示、容器與服務通道範本。

- 檔案同步先預覽變更與排除規則。儲存即上傳區分排隊、上傳、成功與失敗，完成後才更新成功時間。

- 診斷與不含憑據的設定備份協助復原及遷移。HTTPS Webhook 預設關閉；另行啟動的無介面採集器可在桌面關閉後保存歷史。

[0.22.1 發行說明](docs/RELEASE-v0.22.1.md) · [驗證紀錄](docs/VALIDATION-0.22.1.md) · [工作區與工具指南](docs/WORKBENCH-GUIDE.md)

## 開始使用

從 Release 選擇實際附帶的安裝檔。Windows 未簽署，SmartScreen 可能警告；請比對該版本的 SHA-256。macOS/Linux 支援以工作流程及已上傳附件為準。

新增或匯入 SSH，確認主機指紋，再開啟首頁或工作台。GPU 需要遠端 nvidia-smi，系統指標讀取 Linux /proc。空閒顯存不代表預約或獨占。

[使用與復原指南](docs/USER-GUIDE.md) · [安全說明](SECURITY.md) · [常駐收集器](docs/HEADLESS-MONITOR.md)

## 開發

```sh
git clone https://github.com/Moguifeng-9119/server-console.git
cd server-console
npm ci
npm run dev
```

瀏覽器是已標示的模擬展示；真實 SSH、終端與 SFTP 需要 Electron 桌面程序。

```sh
npm run electron:dev
```

React 18 · TypeScript · Electron · Vite · ssh2 · SQLite. [package.json](package.json) · [架構](docs/ARCHITECTURE.md)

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

## 驗證與範圍

驗證記錄列出實機 SSH、桌面安裝包與十台模擬主機的測試結果、硬體配置與未驗證項目。

[目前版本驗證紀錄](docs/VALIDATION-0.22.1.md) · [封裝流程](.github/workflows/package.yml) · [效能測試方法](docs/BENCHMARKS.md)

## 語言與指南

應用程式及 README 均提供十種語言，機器輔助翻譯仍需母語審校。遠端命令保留原文。截圖與動畫均使用淺色主題及模擬資料。

[實驗看板](assets/screenshots/experiments.png) · [實驗工作區](assets/screenshots/workspace.png) · [提醒與規則](assets/screenshots/reminders.png) · [備份與移轉](assets/screenshots/backup.png) · [歷史監控](assets/screenshots/history-zh.png) · [設定](assets/screenshots/settings.png) · [全部截圖](assets/screenshots/)

[語言支援](docs/LOCALIZATION.md) · [參與貢獻](CONTRIBUTING.md) · [MIT](LICENSE)
