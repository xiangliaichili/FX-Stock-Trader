/* Android-only bridge: route CSV / settlement exports through the native shell.
   Injected into assets/www only; the shared app/ source stays untouched. */
(function () {
  'use strict';
  var original = window.downloadFile;
  window.downloadFile = function (name, text, mime) {
    if (window.FxNative && typeof window.FxNative.save === 'function') {
      try {
        window.FxNative.save(name, text);
        return true;
      } catch (e) { /* fall through */ }
    }
    return typeof original === 'function' ? original(name, text, mime) : false;
  };
})();
