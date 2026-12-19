import './app.css';
import './styles/desktop.css';
import App from './App.svelte';
import { registerSW } from 'virtual:pwa-register';
import { Capacitor } from '@capacitor/core';

// Register full App Shell + Offline Service Worker on Web/PWA (not needed inside Capacitor native shell)
if (!Capacitor.isNativePlatform()) {
  registerSW({ immediate: true });
}

const app = new App({ target: document.getElementById('app') });
export default app;
