# ServerConsole

**Encontre uma GPU com memória livre suficiente e abra experimentos, terminal e arquivos no mesmo aplicativo.**

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português (Brasil)](README.pt-BR.md)

[Baixar](https://github.com/Moguifeng-9119/server-console/releases/latest) · [Relatar problemas](https://github.com/Moguifeng-9119/server-console/issues) · [Histórico de alterações](CHANGELOG.md) · [CI](https://github.com/Moguifeng-9119/server-console/actions/workflows/ci.yml)

![Recursos de GPU dos servidores](assets/screenshots/workbench-light.png)

<details>
<summary>Ver demonstração</summary>

![Ver demonstração](assets/demo/workflow.gif)

[Ver demonstração em WebM](assets/demo/workflow.webm)

</details>

## Novidades da 0.22.1

- Em [Configurações → Aparência](assets/screenshots/settings-en.png), selecione o tema claro e “Vidro” sem alterar a transparência do Windows. Túneis interrompidos continuam desativados após a reinicialização. Os comandos rápidos aparecem na tela do servidor assim que são salvos.

- Os comandos paralelos mostram a saída e o estado de cada servidor. O último resultado continua disponível ao voltar. Pesquise por servidor ou comando no [histórico](assets/screenshots/commands.png).

- Compare alterações em YAML, JSON e Python no [editor remoto](assets/screenshots/editor.png), pesquise logs grandes por blocos e organize tarefas na [fila pessoal](assets/screenshots/queue.png). Revise scripts Slurm, envie e acompanhe trabalhos e confirme o cancelamento dos seus trabalhos individuais.

- Escolha SSH direto ou um [coletor permanente](docs/HEADLESS-MONITOR.md). Consulte [entregas](assets/screenshots/deliveries.png) e novas tentativas de webhook e Feishu em Alertas.

- Consulte os processos da GPU por usuário, memória e utilização. Abra uma execução verificada, exporte o ambiente em JSON ou consulte o MLflow via SSH em modo somente leitura.

- Compare até oito execuções por etapa ou tempo decorrido. Ajuste com o mouse ou teclado a largura dos painéis translúcidos de configurações, alertas e transferências.

- As execuções de treinamento guardam comandos, parâmetros, códigos de saída, métricas JSONL/texto, curvas e evidências de diagnóstico. Alterne Recursos e Experimentos na página inicial; as métricas expiram após 30 dias.

- A coleta em camadas de GPU, sistema e processos está ligada ao agendador real. Valores desconhecidos, horários e lacunas são preservados. A visão geral mantém quatro indicadores GPU por linha.

- Espaços de experimento salvam servidor, diretório, GPU, tmux, logs e serviços. Busca e divisão do terminal e atalhos de arquivos preservam o contexto.

- Códigos de saída e resultados de parada refletem a execução remota. A identidade de início protege contra PID reutilizado. Desconexões chegam às regras e ao resumo móvel.

- Histórico de 30 minutos, 1 hora, 12 horas, 1 dia e 1 semana, comparação GPU, disco/rede, exportações e eventos. Dados originais expiram em 24 horas e resumos em 30 dias.

- Tarefas, logs incrementais, alertas de GPU disponível, regras, contêineres e túneis.

- Revise mudanças e exclusões antes de sincronizar. O envio ao salvar distingue fila, transferência, sucesso e falha; o horário de sucesso só muda após a conclusão.

- Diagnóstico e backup de configuração sem credenciais ajudam na recuperação e migração. Webhooks HTTPS são opcionais e desativados inicialmente. Um coletor sem interface iniciado à parte mantém histórico com o aplicativo fechado.

[Notas da versão 0.22.1](docs/RELEASE-v0.22.1.md) · [Validação](docs/VALIDATION-0.22.1.md) · [Espaços de trabalho e ferramentas](docs/WORKBENCH-GUIDE.md)

## Primeiros passos

Escolha um pacote anexado em Releases. Windows não é assinado e pode mostrar SmartScreen. Compare SHA-256 com o arquivo da mesma versão. macOS/Linux dependem dos workflows e arquivos efetivamente publicados.

Adicione ou importe SSH, confirme a impressão digital e abra a visão geral ou área de trabalho. GPU precisa de nvidia-smi; sistema usa Linux /proc. Memória livre não é reserva.

[Uso e recuperação](docs/USER-GUIDE.md) · [Segurança](SECURITY.md) · [Coletor sem interface](docs/HEADLESS-MONITOR.md)

## Desenvolvimento

```sh
git clone https://github.com/Moguifeng-9119/server-console.git
cd server-console
npm ci
npm run dev
```

O navegador é uma demonstração simulada identificada. SSH, terminal e SFTP reais exigem Electron.

```sh
npm run electron:dev
```

React 18 · TypeScript · Electron · Vite · ssh2 · SQLite. [package.json](package.json) · [Arquitetura](docs/ARCHITECTURE.md)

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

## Validação e alcance

O registro de validação detalha testes reais de SSH, pacotes de desktop e uma simulação de dez servidores, incluindo o equipamento e o escopo.

[Validação da versão atual](docs/VALIDATION-0.22.1.md) · [Empacotamento](.github/workflows/package.yml) · [Metodologia de desempenho](docs/BENCHMARKS.md)

## Idiomas e guias

O aplicativo e o README estão disponíveis em dez idiomas. As traduções assistidas precisam de revisão nativa. As saídas remotas mantêm o idioma original. As capturas e a demonstração usam dados simulados no tema claro.

[Experimentos](assets/screenshots/experiments.png) · [Espaços de experimento](assets/screenshots/workspace.png) · [Lembretes e regras](assets/screenshots/reminders.png) · [Backup e migração](assets/screenshots/backup.png) · [Histórico](assets/screenshots/history.png) · [Configurações](assets/screenshots/settings-en.png) · [Todas as capturas](assets/screenshots/)

[Localização](docs/LOCALIZATION.md) · [Como contribuir](CONTRIBUTING.md) · [MIT](LICENSE)
