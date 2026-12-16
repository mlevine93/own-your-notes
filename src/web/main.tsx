import { createRoot } from 'react-dom/client';
import { MantineProvider } from '@mantine/core';
import '@mantine/core/styles.css';
import '@blocknote/mantine/style.css';
import './styles.css';
import { App } from './App';
import { initTheme } from './theme';

initTheme();

createRoot(document.getElementById('root')!).render(
  <MantineProvider>
    <App />
  </MantineProvider>,
);
