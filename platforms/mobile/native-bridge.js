/* Injected into www/ only (the shared app/ stays untouched).
   Adapts the two browser-only features to a native WebView:
   1) CSV / settlement exports  -> Capacitor Filesystem, falls back to Blob download
   2) back button               -> no-op inside the game (Android)                 */
(function () {
  'use strict';
  var cap = window.Capacitor;
  if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return;

  function filesystem() {
    var p = cap.Plugins && cap.Plugins.Filesystem;
    if (p) return p;
    try {
      return typeof cap.registerPlugin === 'function'
        ? cap.registerPlugin('Filesystem')
        : null;
    } catch (e) { return null; }
  }

  var original = window.downloadFile;
  window.downloadFile = function (name, text, mime) {
    var fs = filesystem();
    if (!fs || typeof fs.writeFile !== 'function') {
      if (typeof original === 'function') return original(name, text, mime);
      return;
    }
    var data = text;
    if (mime && /csv|text/i.test(mime) && typeof window.btoa === 'function') {
      // Filesystem.writeFile takes plain text unless encoding is specified
    }
    fs.writeFile({
      path: name,
      data: data,
      directory: 'DOCUMENTS',
      encoding: 'utf8',
      recursive: false
    }).then(function (r) {
      if (window.toast) window.toast('已保存到 Documents/' + name, 'ok');
      if (fs.getUri) {
        fs.getUri({ path: name, directory: 'DOCUMENTS' }).then(function (u) {
          console.log('[FX] exported ->', u.uri);
        }).catch(function () {});
      }
    }).catch(function (err) {
      console.warn('[FX] native save failed, fallback', err);
      if (typeof original === 'function') original(name, text, mime);
    });
  };

  // Android hardware back: consume it so a mis-tap cannot close the session.
  document.addEventListener('backbutton', function (e) {
    e.preventDefault();
    if (window.toast) window.toast('再按一次返回键可退出（使用系统手势）', 'warn');
  }, false);
})();
