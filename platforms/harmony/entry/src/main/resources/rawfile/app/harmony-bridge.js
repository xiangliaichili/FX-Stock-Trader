/* Injected into the rawfile copy only. Web 组件的 Blob 下载在 HarmonyOS 上不可用，
   改走 ArkTS 侧 fxNative.saveText()（系统文件选择器）。 */
(function () {
  'use strict';
  var original = window.downloadFile;
  window.downloadFile = function (name, text, mime) {
    var native = window.fxNative;
    if (native && typeof native.saveText === 'function') {
      try {
        native.saveText(name, text);
        if (window.toast) window.toast('已调起系统保存 · ' + name, 'ok');
        return;
      } catch (e) { /* fall through */ }
    }
    if (typeof original === 'function') return original(name, text, mime);
  };
})();
