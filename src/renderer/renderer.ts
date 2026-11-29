import type { RepoDashboardApi, ScanEvent } from '../shared/types';

declare global {
  interface Window {
    repoDashboard: RepoDashboardApi;
  }
}

// Placeholder UI until the dashboard lands. It logs scan events as they arrive.

function describe(event: ScanEvent): string {
  switch (event.type) {
    case 'scanStarted':
      return `Scan started: ${event.roots.join(', ')}`;
    case 'repoFound':
      return `Found ${event.name} at ${event.displayPath}`;
    case 'repoDetails':
      return `Loaded details for ${event.id}`;
    case 'repoError':
      return `Error in ${event.id}: ${event.message}`;
    case 'repoGrouped':
      return `${event.id} is a worktree of ${event.mainId}`;
    case 'rootError':
    case 'dirError':
      return `Cannot read ${event.path} (${event.code}): ${event.message}`;
    case 'scanFinished':
      return 'Scan finished';
  }
}

const list = document.getElementById('events');
const scanButton = document.getElementById('scan');

window.repoDashboard.onScanEvent((event) => {
  const item = document.createElement('li');
  item.textContent = describe(event);
  list?.append(item);
});

scanButton?.addEventListener('click', () => {
  window.repoDashboard.startScan();
});
