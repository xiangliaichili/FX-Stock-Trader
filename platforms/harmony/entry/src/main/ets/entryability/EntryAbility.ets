import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { BusinessError } from '@kit.BasicServicesKit';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(0x0000, 'FX', 'Ability onCreate');
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/Index', (err: BusinessError) => {
      if (err.code) {
        hilog.error(0x0000, 'FX', 'loadContent failed: %{public}s', JSON.stringify(err));
        return;
      }
      // 沉浸式全屏，状态栏使用深色背景由 H5 安全区适配
      try {
        const win = windowStage.getMainWindowSync();
        win.setWindowLayoutFullScreen(true).catch((e: BusinessError) => {
          hilog.warn(0x0000, 'FX', 'fullscreen skipped: %{public}s', e.message);
        });
      } catch (e) {
        hilog.warn(0x0000, 'FX', 'fullscreen unavailable');
      }
    });
  }

  onWindowStageDestroy(): void {
    hilog.info(0x0000, 'FX', 'Ability onWindowStageDestroy');
  }

  onForeground(): void {
    hilog.info(0x0000, 'FX', 'Ability onForeground');
  }

  onBackground(): void {
    hilog.info(0x0000, 'FX', 'Ability onBackground');
  }
}
