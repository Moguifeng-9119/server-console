# ServerConsole

**Encuentra una GPU con memoria libre suficiente y abre tus experimentos, terminal y archivos desde un escritorio.**

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português (Brasil)](README.pt-BR.md)

[Descargar](https://github.com/Moguifeng-9119/server-console/releases/latest) · [Incidencias](https://github.com/Moguifeng-9119/server-console/issues) · [Historial de cambios](CHANGELOG.md) · [CI](https://github.com/Moguifeng-9119/server-console/actions/workflows/ci.yml)

![Recursos GPU de varios servidores](assets/screenshots/workbench-light.png)

<details>
<summary>Ver demostración</summary>

![Ver demostración](assets/demo/workflow.gif)

[Ver la demo en WebM](assets/demo/workflow.webm)

</details>

## Novedades de 0.22.1

- En [Ajustes → Apariencia](assets/screenshots/settings-en.png), elige el tema claro y «Vidrio» sin cambiar la transparencia de Windows. Los túneles detenidos siguen desactivados tras reiniciar. Los comandos rápidos se actualizan en la vista del servidor al guardarlos.

- Las órdenes paralelas muestran el estado y la salida de cada servidor. Al volver, verás el último resultado. Busca por servidor o comando en el [historial](assets/screenshots/commands.png).

- Compara cambios de YAML, JSON y Python en el [editor remoto](assets/screenshots/editor.png), busca por bloques en registros grandes y ordena tareas en [tu cola](assets/screenshots/queue.png). Revisa scripts de Slurm, envía trabajos, consulta su estado y confirma la cancelación de tus trabajos individuales.

- Elige SSH directo o un [recolector permanente](docs/HEADLESS-MONITOR.md). Revisa [entregas](assets/screenshots/deliveries.png) y reintentos de webhook y Feishu en las alertas.

- Consulta los procesos de GPU por usuario, memoria y uso. Abre una ejecución verificada, exporta el entorno en JSON o consulta MLflow en modo de solo lectura por SSH.

- Compara hasta ocho ejecuciones por paso o tiempo transcurrido. Ajusta con el ratón o el teclado el ancho de los paneles translúcidos de ajustes, alertas y transferencias.

- Las ejecuciones de entrenamiento conservan comandos, parámetros, códigos de salida, métricas JSONL/texto, curvas y evidencias de diagnóstico. Alterna Recursos y Experimentos en Inicio; las métricas caducan a los 30 días.

- La recogida por niveles de GPU, sistema y procesos está conectada al planificador real. Conserva valores desconocidos, marcas temporales y lagunas. La vista general mantiene cuatro indicadores GPU por fila.

- Los espacios de experimento guardan servidor, directorio, GPU, tmux, registros y servicios. La búsqueda y división del terminal y los accesos a archivos conservan el contexto.

- Los códigos de salida y resultados de parada reflejan la ejecución remota. Se comprueba la identidad de inicio del proceso frente a PID reutilizados. El estado sin conexión llega a alertas y resumen móvil.

- Historial de 30 minutos, 1 hora, 12 horas, 1 día y 1 semana, comparación GPU, disco/red, exportaciones y eventos. Los datos originales caducan a las 24 horas y los resúmenes al cabo de 30 días.

- Incluye tareas, registros incrementales, avisos de GPU disponible, reglas, contenedores y túneles.

- Revisa cambios y exclusiones antes de sincronizar. La subida al guardar distingue cola, transferencia, éxito y fallo; registra el éxito tras completar la transferencia.

- Diagnóstico y copias de configuración sin credenciales para recuperar y migrar. Webhooks HTTPS opcionales, desactivados por defecto. El recolector sin interfaz se inicia aparte para guardar historial con el escritorio cerrado.

[Notas de la versión 0.22.1](docs/RELEASE-v0.22.1.md) · [Validación](docs/VALIDATION-0.22.1.md) · [Espacios de trabajo y herramientas](docs/WORKBENCH-GUIDE.md)

## Primeros pasos

Elige un paquete adjunto en Releases. Windows no está firmado y puede mostrar SmartScreen. Comprueba SHA-256 con el archivo del mismo lanzamiento. macOS/Linux dependen de sus flujos y archivos publicados.

Añade o importa SSH, verifica la huella y abre la vista general o el área de trabajo. GPU requiere nvidia-smi y sistema Linux /proc. La memoria libre no constituye una reserva.

[Uso y recuperación](docs/USER-GUIDE.md) · [Seguridad](SECURITY.md) · [Recolector sin interfaz](docs/HEADLESS-MONITOR.md)

## Desarrollo

```sh
git clone https://github.com/Moguifeng-9119/server-console.git
cd server-console
npm ci
npm run dev
```

El navegador es una demostración simulada identificada. SSH, terminal y SFTP reales requieren Electron.

```sh
npm run electron:dev
```

React 18 · TypeScript · Electron · Vite · ssh2 · SQLite. [package.json](package.json) · [Arquitectura](docs/ARCHITECTURE.md)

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

## Validación y alcance

El registro de validación detalla las pruebas SSH reales, los paquetes de escritorio y la simulación de diez servidores, con el equipo utilizado y los límites de las pruebas.

[Validación de esta versión](docs/VALIDATION-0.22.1.md) · [Empaquetado](.github/workflows/package.yml) · [Metodología de rendimiento](docs/BENCHMARKS.md)

## Idiomas y guías

La aplicación y el README están disponibles en diez idiomas. Las traducciones asistidas necesitan revisión nativa. La salida remota conserva su idioma. Las capturas y la demostración usan datos simulados y el tema claro.

[Experimentos](assets/screenshots/experiments.png) · [Espacios de experimento](assets/screenshots/workspace.png) · [Recordatorios y reglas](assets/screenshots/reminders.png) · [Copia y migración](assets/screenshots/backup.png) · [Historial](assets/screenshots/history.png) · [Ajustes](assets/screenshots/settings-en.png) · [Todas las capturas](assets/screenshots/)

[Localización](docs/LOCALIZATION.md) · [Cómo contribuir](CONTRIBUTING.md) · [MIT](LICENSE)
