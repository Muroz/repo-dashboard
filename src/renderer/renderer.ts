import './assets/fonts/fonts.css';
import './styles/tokens.css';
import './styles/base.css';
import './notes/noteContent.css';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { RepoDashboardApi } from '../shared/types';
import { App } from './App';

declare global {
  interface Window {
    repoDashboard: RepoDashboardApi;
  }
}

const container = document.getElementById('root');
if (container === null) throw new Error('index.html has no #root element');
createRoot(container).render(createElement(App, { api: window.repoDashboard }));
