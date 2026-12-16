import { createRoot } from 'react-dom/client';
import { MantineProvider } from '@mantine/core';
import '@mantine/core/styles.css';
import '@blocknote/mantine/style.css';
import './styles.css';
import { App } from './App';
import { initTheme } from './theme';
import { startPwa } from './pwa';

initTheme();
startPwa();

createRoot(document.getElementById('root')!).render(
  <MantineProvider>
    <App />
  </MantineProvider>,
);
