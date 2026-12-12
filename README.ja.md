# ServerConsole

**空き GPU メモリと利用者を確認し、同じデスクトップから実験・端末・ファイルを開けます。**

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português (Brasil)](README.pt-BR.md)

[ダウンロード](https://github.com/Moguifeng-9119/server-console/releases/latest) · [問題を報告](https://github.com/Moguifeng-9119/server-console/issues) · [変更履歴](CHANGELOG.md) · [CI](https://github.com/Moguifeng-9119/server-console/actions/workflows/ci.yml)

![複数サーバーの GPU リソース一覧](assets/screenshots/workbench-light.png)

<details>
<summary>操作デモを見る</summary>

![操作デモを見る](assets/demo/workflow.gif)

[WebM デモを見る](assets/demo/workflow.webm)

</details>

## 0.22.1 の更新

- [設定 → 外観](assets/screenshots/settings-en.png)でライトテーマと「ガラス」を選べます。Windows の透明効果の設定はそのままで使えます。停止したポート転送は再起動後も停止したままです。クイックコマンドを保存するとサーバー画面にすぐ反映されます。

- 並列コマンドの出力と終了状態をサーバー別に表示します。画面を切り替えても直近の結果を確認でき、[コマンド履歴](assets/screenshots/commands.png)をサーバー名やコマンドで検索できます。

- [リモートエディター](assets/screenshots/editor.png)で YAML、JSON、Python の変更を比較し、大きなログを分割検索できます。[個人キュー](assets/screenshots/queue.png)で実行順を調整できます。Slurm スクリプトのプレビュー、送信、状態確認、自分の単一ジョブの取り消しに対応します。

- 監視元を SSH 直接接続または[常駐コレクター](docs/HEADLESS-MONITOR.md)に切り替えられます。アラートで Webhook と Feishu の[配信履歴](assets/screenshots/deliveries.png)を確認できます。

- ユーザー別の GPU プロセス、メモリと使用率を表示。確認済みの実験を開き、環境を JSON で保存したり、SSH 経由で MLflow を読み取ったりできます。

- 最大 8 件の実験をステップまたは経過時間で比較できます。設定、アラート、転送の半透明パネルは、マウスやキーボードで幅を調整できます。

- 永続化された学習 Run にコマンド、パラメーター、終了コード、JSONL／テキストの指標、曲線と診断の根拠を保存します。ホームでリソースと実験を切り替えられます。学習指標は30日後に自動削除されます。

- GPU・システム・プロセスの段階的収集を実際のスケジューラーに接続。未取得値は不明のまま保持し、時刻と欠測を記録します。GPU メーターは各行4個です。

- 実験ワークスペースにサーバー、ディレクトリ、GPU、tmux、ログ、サービスを保存。端末検索、分割画面、ファイルへの移動で作業状況を保持します。

- タスク終了コードと停止結果を実際の処理に合わせ、プロセス開始識別子で PID 再利用を確認。オフライン状態を通知ルールとモバイル要約へ反映します。

- 履歴は30分・1時間・12時間・1日・1週間。GPU 比較、ディスク・ネットワーク、エクスポート、イベント表示に対応。生データ24時間、分集計30日で自動削除します。

- タスク、増分学習ログ、GPU 空き通知、ルール、コンテナー、サービス転送を利用できます。

- 同期の変更と除外を適用前に確認。保存時アップロードは待機・転送中・成功・失敗を区別し、完了後に成功時刻を更新します。

- 診断と認証情報を含まない設定バックアップで移行を支援。HTTPS Webhook は初期無効。別途起動するヘッドレス収集器はデスクトップ終了後も履歴を保存します。

[0.22.1 リリースノート](docs/RELEASE-v0.22.1.md) · [検証結果](docs/VALIDATION-0.22.1.md) · [ワークスペースとツール](docs/WORKBENCH-GUIDE.md)

## はじめに

Release に添付されたパッケージを選択。Windows は未署名で SmartScreen 警告が出る場合があります。同じリリースの SHA-256 を確認してください。macOS/Linux は実際のワークフローと公開成果物で判断します。

SSH 接続を追加・読み込みし、指紋を確認して概要またはワークベンチを開きます。GPU は nvidia-smi、システムは Linux /proc が必要。空きメモリは予約ではありません。

[使い方と復旧方法](docs/USER-GUIDE.md) · [セキュリティ](SECURITY.md) · [常駐コレクター](docs/HEADLESS-MONITOR.md)

## 開発

```sh
git clone https://github.com/Moguifeng-9119/server-console.git
cd server-console
npm ci
npm run dev
```

ブラウザーは明示された模擬デモです。実 SSH、端末、SFTP は Electron デスクトップで動作します。

```sh
npm run electron:dev
```

React 18 · TypeScript · Electron · Vite · ssh2 · SQLite. [package.json](package.json) · [アーキテクチャ](docs/ARCHITECTURE.md)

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

## 検証範囲

検証記録には実機 SSH、デスクトップパッケージ、模擬ホスト 10 台のテスト結果、使用機材、検証範囲を掲載しています。

[現行版の検証記録](docs/VALIDATION-0.22.1.md) · [パッケージ作成](.github/workflows/package.yml) · [ベンチマーク手順](docs/BENCHMARKS.md)

## 言語とガイド

アプリと README は 10 言語に対応しています。機械翻訳の内容は母語話者による確認が必要です。リモートの出力は原文のままです。画面とデモはライトテーマで模擬データを表示しています。

[実験](assets/screenshots/experiments.png) · [実験ワークスペース](assets/screenshots/workspace.png) · [リマインダーとルール](assets/screenshots/reminders.png) · [バックアップと移行](assets/screenshots/backup.png) · [監視履歴](assets/screenshots/history.png) · [設定](assets/screenshots/settings-en.png) · [すべての画面](assets/screenshots/)

[言語対応](docs/LOCALIZATION.md) · [貢献ガイド](CONTRIBUTING.md) · [MIT](LICENSE)
