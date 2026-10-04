import { AppColors, AppDimens, AppFonts } from '../../shared/theme/Tokens';

/** Window title bar — ocean gradient, decorative traffic lights, app name. */
@Component
export struct TitleBar {
  build() {
    Row() {
      Row({ space: 8 }) {
        Circle().width(12).height(12).fill('#FF5F57')
        Circle().width(12).height(12).fill('#FEBC2E')
        Circle().width(12).height(12).fill('#28C840')
      }

      Text() {
        Span($r('app.string.app_name'))
        Span($r('app.string.title_subtitle'))
          .fontColor(AppColors.titleMuted)
          .fontSize(AppFonts.sm)
      }
      .margin({ left: 14 })
      .layoutWeight(1)
      .maxLines(1)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
      .fontColor(AppColors.titleText)
      .fontSize(AppFonts.md)
      .fontWeight(FontWeight.Medium)

      Image($r('app.media.foreground'))
        .width(32)
        .height(32)
        .objectFit(ImageFit.Contain)
        .accessibilityLevel('no')
    }
    .width('100%')
    .height(AppDimens.titleBarH)
    .padding({ left: 14, right: 14 })
    .linearGradient({
      angle: 180,
      colors: [[AppColors.ocean, 0.0], [AppColors.ocean2, 1.0]]
    })
  }
}
