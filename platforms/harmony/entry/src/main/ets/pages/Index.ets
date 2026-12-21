import { webview } from '@kit.ArkWeb';
import { common } from '@kit.AbilityKit';
import { picker, fileIo } from '@kit.CoreFileKit';
import { BusinessError } from '@kit.BasicServicesKit';

// 原生侧桥接：把 H5 的「导出结算单 / 导出全部 .csv」落到系统文件选择器。
class FxNativeBridge {
  private context: common.UIAbilityContext;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  saveText(name: string, content: string): void {
    const options = new picker.DocumentSaveOptions();
    options.newFileNames = [name];
    const docPicker = new picker.DocumentViewPicker(this.context);
    docPicker.save(options).then((uris: string[]) => {
      if (uris.length === 0) {
        return;
      }
      const file = fileIo.openSync(uris[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
      fileIo.writeSync(file.fd, content);
      fileIo.closeSync(file);
    }).catch((err: BusinessError) => {
      console.error('[FX] save failed: ' + JSON.stringify(err));
    });
  }
}

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private bridge: FxNativeBridge = new FxNativeBridge(getContext(this) as common.UIAbilityContext);

  build() {
    Column() {
      Web({ src: $rawfile('app/index.html'), controller: this.controller })
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .databaseAccess(true)
        .fileAccess(true)
        .zoomAccess(false)
        .backgroundColor('#070a10')
        .javaScriptProxy({
          object: this.bridge,
          name: 'fxNative',
          methodList: ['saveText'],
          controller: this.controller
        })
        .width('100%')
        .height('100%')
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#070a10')
  }
}
