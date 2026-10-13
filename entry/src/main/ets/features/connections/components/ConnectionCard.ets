import { AppColors, AppDimens, AppFonts } from '../../../shared/theme/Tokens';
import { ConnectionProfile, sslModeLabel } from '../model/ConnectionProfile';
import { driverById } from '../data/DbDrivers';
import { SslMode } from '@arkdb/mysql';
import { AppLanguage } from '../../../shared/i18n/AppLanguage';
import { localizedText } from '../../../shared/i18n/LocalizedText';

/** A saved-connection card for the home launcher grid. */
@Component
export struct ConnectionCard {
  @StorageProp('appLanguage') private appLanguage: AppLanguage = AppLanguage.Chinese;
  @Require profile: ConnectionProfile;
  onOpen: (id: string) => void = () => {};
  @State private hovered: boolean = false;

  @Builder
  tag(label: ResourceStr, fg: ResourceColor, bg: ResourceColor) {
    Text(label)
      .fontSize(AppFonts.xs)
      .fontColor(fg)
      .backgroundColor(bg)
      .padding({ left: 8, right: 8, top: 2, bottom: 2 })
      .borderRadius(999)
  }

  @Builder
  securityTag() {
    if (this.profile.ssl === SslMode.REQUIRED) {
      this.tag($r('app.string.secure_label', localizedText(this.appLanguage,
        sslModeLabel(this.profile.ssl))), AppColors.ok, AppColors.okBg)
    } else if (this.profile.ssl === SslMode.VERIFY_CA || this.profile.ssl === SslMode.VERIFY_IDENTITY) {
      this.tag(sslModeLabel(this.profile.ssl), AppColors.warn, AppColors.warnBg)
    } else {
      this.tag(sslModeLabel(this.profile.ssl), AppColors.muted, AppColors.mutedBg)
    }
  }

  @Builder
  metaRow(k: ResourceStr, v: string) {
    Row() {
      Text(k).fontSize(AppFonts.sm).fontColor(AppColors.muted)
      Blank()
      Text(v).fontSize(AppFonts.sm).fontColor(AppColors.text)
    }.width('100%')
  }

  build() {
    Column() {
      Row({ space: 10 }) {
        Text(this.profile.glyph)
          .width(38)
          .height(38)
          .borderRadius(9)
          .textAlign(TextAlign.Center)
          .fontSize(18)
          .linearGradient({ angle: 135, colors: [[AppColors.accent, 0.0], [AppColors.ocean, 1.0]] })
        Column() {
          Text(this.profile.name)
            .fontSize(AppFonts.lg)
            .fontColor(AppColors.text)
            .fontWeight(FontWeight.Medium)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.profile.host + ' : ' + this.profile.port)
            .fontSize(AppFonts.sm)
            .fontColor(AppColors.muted)
            .margin({ top: 2 })
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        Text('⋯').fontSize(16).fontColor(AppColors.muted)
      }
      .width('100%')

      Column({ space: 6 }) {
        this.metaRow($r('app.string.user'), this.profile.user)
        this.metaRow($r('app.string.engine'), driverById(this.profile.driverId).name)
        Row() {
          Text($r('app.string.security')).fontSize(AppFonts.sm).fontColor(AppColors.muted)
          Blank()
          this.securityTag()
        }.width('100%')
      }
      .width('100%')
      .margin({ top: 12 })
    }
    .width('100%')
    .padding(AppDimens.pad)
    .backgroundColor(AppColors.panel)
    .borderRadius(AppDimens.radiusMd)
    .border({ width: 1, color: this.hovered ? AppColors.accent : AppColors.border })
    .onHover((isHover: boolean): void => { this.hovered = isHover; })
    .onClick((): void => this.onOpen(this.profile.id))
  }
}
