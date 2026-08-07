import { AppColors, AppDimens, AppFonts } from '../../shared/theme/Tokens';

/** Bottom status bar — live connection state, server version, SSL badge. */
@Component
export struct StatusBar {
  @Prop connState: string;
  @Prop name: string;
  @Prop serverVersion: string;
  @Prop sslLabel: string;
  @Prop tlsActive: boolean;
  @Prop hasActive: boolean;

  private dotColor(): string {
    if (this.connState === 'connected') {
      return AppColors.ok;
    }
    if (this.connState === 'connecting') {
      return AppColors.warn;
    }
    return AppColors.muted;
  }

  private statusText(): string {
    if (!this.hasActive) {
      return 'Not connected';
    }
    if (this.connState === 'connected') {
      return 'Connected · ' + this.name;
    }
    if (this.connState === 'connecting') {
      return 'Connecting · ' + this.name;
    }
    if (this.connState === 'error') {
      return 'Error · ' + this.name;
    }
    return this.name;
  }

  build() {
    Row() {
      Row({ space: 6 }) {
        Text('●')
          .fontSize(10)
          .fontColor(this.dotColor())
        Text(this.statusText())
          .fontSize(AppFonts.sm)
          .fontColor(AppColors.muted)
      }

      Blank()

      if (this.hasActive) {
        Row({ space: 12 }) {
          Text(this.serverVersion).fontSize(AppFonts.sm).fontColor(AppColors.muted)
          Text((this.tlsActive ? '🔒 ' : '⚠ ') + this.sslLabel)
            .fontSize(AppFonts.sm)
            .fontColor(this.tlsActive ? AppColors.ok : AppColors.warn)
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
