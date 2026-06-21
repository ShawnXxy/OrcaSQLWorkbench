import { AppColors, AppDimens, AppFonts } from '../common/theme/Tokens';
import { ConnectionProfile, sslModeLabel } from '../model/ConnectionProfile';

/** Bottom status bar — connection state, server version, SSL badge. */
@Component
export struct StatusBar {
  active: ConnectionProfile | null = null;

  build() {
    Row() {
      Row({ space: 6 }) {
        Text('●')
          .fontSize(10)
          .fontColor(this.active != null ? AppColors.ok : AppColors.muted)
        Text(this.active != null ? 'Connected · ' + this.active.name : 'Not connected')
          .fontSize(AppFonts.sm)
          .fontColor(AppColors.muted)
      }

      Blank()

      if (this.active != null) {
        Row({ space: 12 }) {
          Text(this.active.serverVersion).fontSize(AppFonts.sm).fontColor(AppColors.muted)
          Text('🔒 ' + sslModeLabel(this.active.ssl)).fontSize(AppFonts.sm).fontColor(AppColors.ok)
        }
      } else {
        Text('OrcaSQL · ready').fontSize(AppFonts.sm).fontColor(AppColors.muted)
      }
    }
    .width('100%')
    .height(AppDimens.statusBarH)
    .padding({ left: 14, right: 14 })
    .backgroundColor(AppColors.panel2)
    .border({ width: { top: 1 }, color: AppColors.border })
  }
}
