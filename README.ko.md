# ServerConsole

**GPU 여유 메모리와 사용자를 확인하고 한 데스크톱에서 실험, 터미널, 파일을 엽니다.**

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português (Brasil)](README.pt-BR.md)

[다운로드](https://github.com/Moguifeng-9119/server-console/releases/latest) · [문제 신고](https://github.com/Moguifeng-9119/server-console/issues) · [변경 이력](CHANGELOG.md) · [CI](https://github.com/Moguifeng-9119/server-console/actions/workflows/ci.yml)

![서버별 GPU 리소스 개요](assets/screenshots/workbench-light.png)

<details>
<summary>사용 방법 보기</summary>

![사용 방법 보기](assets/demo/workflow.gif)

[WebM 데모 보기](assets/demo/workflow.webm)

</details>

## 0.22.1 변경 사항

- [설정 → 외관](assets/screenshots/settings-en.png)에서 밝은 테마와 ‘유리’를 선택하면 Windows 투명도 설정을 바꿀 필요가 없습니다. 중지한 포트 전달은 다시 시작해도 꺼져 있습니다. 빠른 명령을 저장하면 서버 화면에 바로 반영됩니다.

- 병렬 명령은 서버별 출력과 종료 상태를 표시합니다. 화면을 전환해도 최근 결과를 확인할 수 있으며 [명령 기록](assets/screenshots/commands.png)에서 서버나 명령을 검색할 수 있습니다.

- [원격 편집기](assets/screenshots/editor.png)에서 YAML, JSON, Python 변경 사항을 비교하고 대용량 로그를 블록 단위로 검색하세요. [개인 대기열](assets/screenshots/queue.png)에서 순서를 바꾸고 Slurm 스크립트 미리 보기, 제출, 상태 확인 및 본인의 단일 작업 취소를 할 수 있습니다.

- 모니터링 소스에서 SSH 직접 연결 또는 [상시 수집기](docs/HEADLESS-MONITOR.md)를 선택합니다. 알림에서 웹훅과 Feishu의 [전송 기록](assets/screenshots/deliveries.png)을 확인하세요.

- 사용자별 GPU 프로세스, 메모리 및 사용률을 확인하세요. 확인된 실행을 열어 환경을 JSON으로 내보내거나 SSH로 MLflow를 읽기 전용으로 살펴볼 수 있습니다.

- 단계 또는 경과 시간에 따라 최대 8개의 실행을 비교합니다. 마우스나 키보드로 반투명 설정, 알림, 전송 패널의 너비를 조절합니다.

- 훈련 Run은 명령, 매개변수, 종료 코드, JSONL/텍스트 지표, 곡선과 진단 근거를 저장합니다. 홈에서 리소스와 실험 보기를 전환할 수 있습니다. 훈련 지표는 30일 후 자동 정리됩니다.

- GPU·시스템·프로세스 계층 수집을 실제 스케줄러에 연결했습니다. 알 수 없는 값과 누락 구간을 보존하며 GPU 계기판은 한 줄에 4개입니다.

- 실험 작업 공간에 서버, 디렉터리, GPU, tmux, 로그, 서비스를 저장합니다. 터미널 검색, 분할 레이아웃, 파일 바로가기로 작업 맥락을 유지합니다.

- 작업 종료 코드와 중지 결과가 실제 실행을 반영합니다. 시작 식별자로 PID 재사용을 검사하며 오프라인 상태를 알림 규칙과 모바일 요약에 전달합니다.

- 기록 범위는 30분, 1시간, 12시간, 1일, 1주입니다. GPU 비교, 디스크·네트워크, 내보내기와 이벤트 표시를 지원합니다. 원본 24시간, 분 집계 30일 후 자동 정리합니다.

- 작업 카드, 증분 학습 로그, GPU 가용 알림, 규칙, 컨테이너, 서비스 터널을 제공합니다.

- 동기화 전 변경과 제외 규칙을 검토합니다. 저장 후 업로드는 대기·업로드·성공·실패를 구별하며 완료 후에만 성공 시간을 갱신합니다.

- 진단과 자격 증명 없는 설정 백업으로 복구·이전을 돕습니다. HTTPS Webhook은 기본 비활성입니다. 별도 실행하는 헤드리스 수집기는 데스크톱 종료 후에도 기록을 저장합니다.

[0.22.1 릴리스 노트](docs/RELEASE-v0.22.1.md) · [검증 결과](docs/VALIDATION-0.22.1.md) · [작업 공간 및 도구](docs/WORKBENCH-GUIDE.md)

## 시작하기

Release에 첨부된 패키지를 선택하세요. Windows는 서명되지 않아 SmartScreen 경고가 표시될 수 있습니다. 해당 버전의 SHA-256과 대조하세요. macOS/Linux는 실제 워크플로와 공개 첨부 파일 기준입니다.

SSH를 추가하거나 가져오고 지문을 확인한 뒤 개요 또는 작업대를 엽니다. GPU는 nvidia-smi, 시스템은 Linux /proc가 필요합니다. 여유 메모리는 예약이 아닙니다.

[사용 및 복구 방법](docs/USER-GUIDE.md) · [보안](SECURITY.md) · [상시 수집기](docs/HEADLESS-MONITOR.md)

## 개발

```sh
git clone https://github.com/Moguifeng-9119/server-console.git
cd server-console
npm ci
npm run dev
```

브라우저는 표시된 모의 데모입니다. 실제 SSH, 터미널, SFTP는 Electron 데스크톱이 필요합니다.

```sh
npm run electron:dev
```

React 18 · TypeScript · Electron · Vite · ssh2 · SQLite. [package.json](package.json) · [아키텍처](docs/ARCHITECTURE.md)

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

## 검증 범위

검증 기록에는 실제 SSH 연결, 데스크톱 패키지 및 모의 호스트 10대의 테스트 결과와 장비 및 검증 범위가 나와 있습니다.

[현재 버전 검증 기록](docs/VALIDATION-0.22.1.md) · [패키징 절차](.github/workflows/package.yml) · [성능 측정 방법](docs/BENCHMARKS.md)

## 언어와 가이드

앱과 README는 10개 언어를 제공합니다. 기계 보조 번역은 원어민 검토가 필요합니다. 원격 출력은 원문을 유지합니다. 스크린샷과 데모는 밝은 테마에서 모의 데이터를 표시합니다.

[실험](assets/screenshots/experiments.png) · [실험 작업 공간](assets/screenshots/workspace.png) · [알림 및 규칙](assets/screenshots/reminders.png) · [백업 및 이전](assets/screenshots/backup.png) · [모니터링 기록](assets/screenshots/history.png) · [설정](assets/screenshots/settings-en.png) · [모든 스크린샷](assets/screenshots/)

[언어 지원](docs/LOCALIZATION.md) · [기여 방법](CONTRIBUTING.md) · [MIT](LICENSE)
