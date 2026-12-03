/* Kepler Wegweiser – Installation als WebApp + Update-Hinweis */
(function () {
  'use strict';
  const btn = document.getElementById('btn-install');
  const dlg = document.getElementById('install-dialog');
  const upd = document.getElementById('update-banner');
  const T = () => (window.I18N && I18N[document.documentElement.lang]) || {};
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let deferred = null;
  let embedded = false;
  try { embedded = window.top !== window.self; } catch (e) { embedded = true; }

  if (standalone) document.body.classList.add('standalone');

  // Chrome / Edge / Android: echter Installationsdialog
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    if (!standalone && !embedded) btn.hidden = false;
  });
  window.addEventListener('appinstalled', () => { btn.hidden = true; deferred = null; });

  // iPhone / iPad: Anleitung „Zum Home-Bildschirm“
  if (ios && !standalone && !embedded) btn.hidden = false;

  btn.addEventListener('click', async () => {
    if (deferred) {
      deferred.prompt();
      await deferred.userChoice;
      deferred = null;
      btn.hidden = true;
    } else {
      dlg.querySelector('[data-ios]').hidden = !ios;
      dlg.querySelector('[data-other]').hidden = ios;
      dlg.showModal();
    }
  });

  // Service Worker
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', async () => {
      try {
        const reg = await navigator.serviceWorker.register('sw.js');
        const showUpdate = (w) => {
          upd.hidden = false;
          upd.querySelector('button').onclick = () => w.postMessage('SKIP_WAITING');
        };
        if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg.waiting);
        reg.addEventListener('updatefound', () => {
          const w = reg.installing;
          w.addEventListener('statechange', () => {
            if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdate(w);
          });
        });
        let reloading = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloading) { reloading = true; location.reload(); } });
        setInterval(() => reg.update(), 60 * 60 * 1000);
      } catch (e) { console.warn('Service Worker nicht registriert', e); }
    });
  }

  // Offline-Hinweis
  const off = document.getElementById('offline-note');
  const sync = () => { off.hidden = navigator.onLine; };
  window.addEventListener('online', sync); window.addEventListener('offline', sync); sync();
})();
