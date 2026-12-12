import { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { StoreProvider } from './state';
import { TransferProvider } from './transfers';
import '@xterm/xterm/css/xterm.css';
import { initializeLanguage } from './i18n';
import { api } from './api';
import { recoverPresentationImports, type ImportReceipt } from './telemetry/config-backup';
import { applyPanelMaterial, panelMaterial, readPreference } from './telemetry/preferences';
import './styles.css';
import './workbench.css';
import './window-layout.css';
import './shell.css';

async function start() {
  let recoveryWarning = false;
  // Recover committed imports before i18n and React read their initial values.
  // A normal launch has no pending record and makes no extra IPC call.
  const desktop = api;
  if (desktop) {
    try {
      await recoverPresentationImports(localStorage, async () => {
        const result = await desktop.workbenchRequest<ImportReceipt[]>({ operation: 'backupResults' });
        if (!result.ok || !Array.isArray(result.data)) throw new Error('Import results unavailable');
        return result.data;
      });
    } catch { recoveryWarning = true; }
  }
  applyPanelMaterial(panelMaterial(readPreference('sc.opaque')));
  await initializeLanguage();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Suspense fallback={<div role="status" className="empty">Loading…</div>}>
        <StoreProvider recoveryWarning={recoveryWarning}>
          <TransferProvider>
            <App />
          </TransferProvider>
        </StoreProvider>
      </Suspense>
    </StrictMode>,
  );
}
void start().catch((error) => {
  console.error('Application initialization failed', error);
  document.getElementById('root')!.textContent = 'Unable to load the application. Please restart.';
});
