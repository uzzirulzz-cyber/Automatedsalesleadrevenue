import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { startErrorTracking } from './lib/errorTracking';

if (import.meta.env.PROD) void startErrorTracking(import.meta.env.VITE_SENTRY_DSN);

createRoot(document.getElementById('root')!).render(<App />);
