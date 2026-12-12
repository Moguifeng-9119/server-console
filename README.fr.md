# ServerConsole

**Trouvez une GPU avec assez de mémoire libre et ouvrez expériences, terminal et fichiers depuis un même bureau.**

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português (Brasil)](README.pt-BR.md)

[Télécharger](https://github.com/Moguifeng-9119/server-console/releases/latest) · [Signaler un problème](https://github.com/Moguifeng-9119/server-console/issues) · [Historique des modifications](CHANGELOG.md) · [CI](https://github.com/Moguifeng-9119/server-console/actions/workflows/ci.yml)

![Ressources GPU des serveurs](assets/screenshots/workbench-light.png)

<details>
<summary>Voir la démonstration</summary>

![Voir la démonstration](assets/demo/workflow.gif)

[Voir la démo WebM](assets/demo/workflow.webm)

</details>

## Nouveautés de 0.22.1

- Dans [Paramètres → Apparence](assets/screenshots/settings-en.png), choisissez le thème clair et « Verre » sans modifier la transparence de Windows. Les tunnels arrêtés restent désactivés au redémarrage. La liste des commandes rapides se met à jour dès l’enregistrement.

- Les commandes parallèles affichent la sortie et le statut de chaque serveur. Le dernier résultat reste visible à votre retour. Recherchez une commande ou un serveur dans [l’historique](assets/screenshots/commands.png).

- Comparez les modifications YAML, JSON et Python dans l’[éditeur distant](assets/screenshots/editor.png). Recherchez par blocs dans les grands journaux et ordonnez les tâches dans [votre file](assets/screenshots/queue.png). Prévisualisez les scripts Slurm, soumettez et suivez les tâches, puis confirmez l’annulation de vos propres tâches individuelles.

- Choisissez SSH direct ou un [collecteur permanent](docs/HEADLESS-MONITOR.md) comme source. Consultez les [envois](assets/screenshots/deliveries.png) et les tentatives Webhook et Feishu dans les alertes.

- Consultez les processus GPU par utilisateur, mémoire et charge. Ouvrez une exécution vérifiée, exportez son environnement en JSON ou consultez MLflow en lecture seule par SSH.

- Comparez jusqu’à huit exécutions par étape ou durée. Réglez à la souris ou au clavier la largeur des volets translucides des réglages, alertes et transferts.

- Les exécutions conservent commandes, paramètres, codes de sortie, métriques JSONL/texte, courbes et preuves de diagnostic. Basculez entre Ressources et Expériences sur l’accueil ; les métriques expirent après 30 jours.

- La collecte GPU, système et processus par niveaux est reliée au véritable ordonnanceur. Valeurs inconnues, horodatages et interruptions sont conservés. La vue générale garde quatre jauges GPU par ligne.

- Les espaces de travail enregistrent serveur, dossier, GPU, tmux, journaux et services. Recherche et division du terminal ainsi que raccourcis fichiers préservent le contexte.

- Codes de sortie et résultats d’arrêt suivent l’exécution distante. L’identité de démarrage protège contre la réutilisation des PID. Le mode hors ligne alimente alertes et résumé mobile.

- Historique de 30 minutes, 1 heure, 12 heures, 1 jour et 1 semaine, comparaison GPU, disque/réseau, exports et événements. Données brutes conservées 24 heures, synthèses 30 jours, puis nettoyées.

- Tâches, journaux incrémentaux, disponibilité GPU, règles, conteneurs et tunnels.

- Vérifiez changements et exclusions avant synchronisation. L’envoi à l’enregistrement distingue attente, transfert, réussite et échec ; la date de réussite suit la fin du transfert.

- Diagnostic et sauvegarde de configuration sans identifiants pour récupération et migration. Webhooks HTTPS facultatifs, désactivés par défaut. Collecteur sans interface démarré séparément pour garder l’historique bureau fermé.

[Notes de version 0.22.1](docs/RELEASE-v0.22.1.md) · [Validation](docs/VALIDATION-0.22.1.md) · [Espaces de travail et outils](docs/WORKBENCH-GUIDE.md)

## Démarrage

Choisissez un paquet joint aux Releases. Windows est non signé et SmartScreen peut avertir. Comparez son SHA-256 au fichier de la même version. macOS/Linux dépendent des workflows et fichiers effectivement publiés.

Ajoutez ou importez SSH, vérifiez l’empreinte, puis ouvrez la vue générale ou l’espace de travail. GPU requiert nvidia-smi, le système Linux /proc. La mémoire libre ne réserve aucune ressource.

[Utilisation et récupération](docs/USER-GUIDE.md) · [Sécurité](SECURITY.md) · [Collecteur sans interface](docs/HEADLESS-MONITOR.md)

## Développement

```sh
git clone https://github.com/Moguifeng-9119/server-console.git
cd server-console
npm ci
npm run dev
```

Le navigateur affiche une démo simulée identifiée. SSH, terminal et SFTP réels nécessitent Electron.

```sh
npm run electron:dev
```

React 18 · TypeScript · Electron · Vite · ssh2 · SQLite. [package.json](package.json) · [Architecture](docs/ARCHITECTURE.md)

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

## Validation et portée

Le bilan de validation détaille les essais SSH réels, les paquets de bureau et une simulation de dix serveurs, avec le matériel et les limites des essais.

[Validation de cette version](docs/VALIDATION-0.22.1.md) · [Création des paquets](.github/workflows/package.yml) · [Méthode de mesure des performances](docs/BENCHMARKS.md)

## Langues et guides

L’application et le README sont disponibles en dix langues. Les traductions assistées nécessitent une relecture par des locuteurs natifs. Les sorties distantes gardent leur langue. Les captures et la démonstration utilisent des données simulées avec le thème clair.

[Expériences](assets/screenshots/experiments.png) · [Espaces expérimentaux](assets/screenshots/workspace.png) · [Rappels et règles](assets/screenshots/reminders.png) · [Sauvegarde et migration](assets/screenshots/backup.png) · [Historique](assets/screenshots/history.png) · [Réglages](assets/screenshots/settings-en.png) · [Toutes les captures](assets/screenshots/)

[Localisation](docs/LOCALIZATION.md) · [Contribuer](CONTRIBUTING.md) · [MIT](LICENSE)
