# ServerConsole

**Finde eine GPU mit genügend freiem Speicher und öffne Experimente, Terminal und Dateien auf einem Desktop.**

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português (Brasil)](README.pt-BR.md)

[Download](https://github.com/Moguifeng-9119/server-console/releases/latest) · [Probleme melden](https://github.com/Moguifeng-9119/server-console/issues) · [Änderungsprotokoll](CHANGELOG.md) · [CI](https://github.com/Moguifeng-9119/server-console/actions/workflows/ci.yml)

![GPU-Ressourcen mehrerer Server](assets/screenshots/workbench-light.png)

<details>
<summary>Ablauf ansehen</summary>

![Ablauf ansehen](assets/demo/workflow.gif)

[WebM-Demo ansehen](assets/demo/workflow.webm)

</details>

## Neu in 0.22.1

- Wähle in [Einstellungen → Darstellung](assets/screenshots/settings-en.png) das helle Design und „Glas“, ohne die Windows-Einstellungen zu ändern. Gestoppte Tunnel bleiben nach einem Neustart aus. Gespeicherte Kurzbefehle erscheinen sofort auf der Serverseite.

- Parallele Befehle zeigen Ausgabe und Status pro Server. Beim Seitenwechsel bleibt das letzte Ergebnis erhalten. Der [Befehlsverlauf](assets/screenshots/commands.png) lässt sich nach Server oder Befehl durchsuchen.

- Im [Remote-Editor](assets/screenshots/editor.png) Änderungen an YAML, JSON und Python vergleichen. Große Logs abschnittsweise durchsuchen und Aufgaben in der [eigenen Warteschlange](assets/screenshots/queue.png) sortieren. Slurm-Skripte prüfen, Jobs einreichen, verfolgen und eigene Einzeljobs nach Bestätigung abbrechen.

- Unter „Datenquelle“ zwischen direktem SSH und [Kollektor](docs/HEADLESS-MONITOR.md) wechseln. Die [Zustellungen](assets/screenshots/deliveries.png) zeigen den Status von Webhooks und Feishu.

- GPU-Prozesse nach Benutzer, Speicher und Auslastung prüfen. Verknüpfte Läufe öffnen, die Umgebung als JSON sichern und MLflow über SSH lesen.

- Bis zu acht Läufe nach Schritt oder Laufzeit vergleichen. Die Breite der durchscheinenden Seitenleisten für Einstellungen, Warnungen und Übertragungen lässt sich per Maus oder Tastatur anpassen.

- Persistente Trainingsläufe speichern Befehle, Parameter, Exit-Codes, JSONL/Text-Metriken, Kurven und Diagnosebelege. Die Startseite bietet Ressourcen und Experimente; Trainingsmetriken werden nach 30 Tagen automatisch gelöscht.

- GPU-, System- und Prozessmessungen sind in den tatsächlichen gestuften Scheduler eingebunden. Unbekannte Werte, Zeitstempel und Lücken bleiben erhalten. Die Übersicht zeigt vier GPU-Anzeigen pro Zeile.

- Experiment-Arbeitsbereiche speichern Server, Verzeichnis, GPU, tmux, Logs und Dienste. Terminalsuche, geteilte Ansichten und Dateiverknüpfungen erhalten den Kontext.

- Exitcodes und Stoppergebnisse entsprechen der entfernten Ausführung. Startkennungen schützen vor wiederverwendeten PIDs. Offlinezustände fließen in Regeln und mobile Übersicht ein.

- Verlauf für 30 Minuten, 1 Stunde, 12 Stunden, 1 Tag und 1 Woche mit GPU-Vergleich, Datenträger/Netzwerk, Exporten und Ereignissen. Rohwerte werden nach 24 Stunden, Minutenwerte nach 30 Tagen bereinigt.

- Aufgaben, inkrementelle Trainingslogs, freie GPUs, Regeln, Container und Tunnel.

- Änderungen und Ausschlüsse vor der Synchronisierung prüfen. Upload beim Speichern unterscheidet Warteschlange, Übertragung, Erfolg und Fehler; der Erfolgszeitpunkt wird erst nach Abschluss gesetzt.

- Diagnose und Konfigurationssicherung ohne Zugangsdaten helfen beim Umzug. HTTPS-Webhooks sind optional und zunächst aus. Ein separat gestarteter Headless-Sammler speichert Verlauf bei geschlossenem Desktop.

[Versionshinweise zu 0.22.1](docs/RELEASE-v0.22.1.md) · [Prüfbericht](docs/VALIDATION-0.22.1.md) · [Arbeitsbereiche und Werkzeuge](docs/WORKBENCH-GUIDE.md)

## Erste Schritte

Ein tatsächlich angehängtes Release-Paket wählen. Windows ist nicht signiert; SmartScreen kann warnen. SHA-256 mit derselben Veröffentlichung vergleichen. macOS/Linux gelten nur gemäß erfolgreichen Workflows und vorhandenen Dateien.

SSH hinzufügen/importieren und Fingerabdruck prüfen. GPU benötigt nvidia-smi, Systemwerte Linux /proc. Freier Speicher ist keine Reservierung.

[Nutzung und Wiederherstellung](docs/USER-GUIDE.md) · [Sicherheit](SECURITY.md) · [Kollektor ohne Oberfläche](docs/HEADLESS-MONITOR.md)

## Entwicklung

```sh
git clone https://github.com/Moguifeng-9119/server-console.git
cd server-console
npm ci
npm run dev
```

Der Browser ist eine gekennzeichnete Simulation. Echtes SSH, Terminal und SFTP benötigen Electron.

```sh
npm run electron:dev
```

React 18 · TypeScript · Electron · Vite · ssh2 · SQLite. [package.json](package.json) · [Architektur](docs/ARCHITECTURE.md)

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

## Prüfungen und Umfang

Das Prüfprotokoll dokumentiert reale SSH-Tests, Desktop-Pakete und eine Simulation mit zehn Hosts einschließlich Testumgebung und Umfang.

[Aktueller Prüfbericht](docs/VALIDATION-0.22.1.md) · [Paketerstellung](.github/workflows/package.yml) · [Benchmark-Methodik](docs/BENCHMARKS.md)

## Sprachen und Anleitungen

App und README sind in zehn Sprachen verfügbar. Maschinell unterstützte Übersetzungen benötigen noch eine muttersprachliche Prüfung. Remote-Ausgaben behalten ihre Originalsprache. Bildschirmfotos und Demo zeigen simulierte Daten im hellen Design.

[Experimente](assets/screenshots/experiments.png) · [Experiment-Arbeitsbereiche](assets/screenshots/workspace.png) · [Erinnerungen & Regeln](assets/screenshots/reminders.png) · [Sicherung und Migration](assets/screenshots/backup.png) · [Verlauf](assets/screenshots/history.png) · [Einstellungen](assets/screenshots/settings-en.png) · [Alle Bildschirmfotos](assets/screenshots/)

[Lokalisierung](docs/LOCALIZATION.md) · [Mitwirken](CONTRIBUTING.md) · [MIT](LICENSE)
