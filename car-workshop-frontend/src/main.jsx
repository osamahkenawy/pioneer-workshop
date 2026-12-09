import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import 'leaflet/dist/leaflet.css';
import './i18n';
import './styles/pioneer-tokens.css';
import './styles/admin-tokens.css';
import './styles/page-kit.css';
import './styles/harmonize.css';
import './styles/rtl.css';
import { AuthProvider } from './context/AuthContext';
import { CustomerAuthProvider } from './context/CustomerAuthContext';
import App from './App';
import { startSortingDropdowns } from './lib/sortDropdowns';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <HelmetProvider>
      <BrowserRouter>
        <AuthProvider>
          <CustomerAuthProvider>
            <App />
          </CustomerAuthProvider>
        </AuthProvider>
      </BrowserRouter>
    </HelmetProvider>
  </React.StrictMode>
);

// Every dropdown in alphabetical order (lib/sortDropdowns.js).
startSortingDropdowns();

// Installable app + web push (public/sw.js). Production builds only, so the
// dev server never serves stale cached files.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
