import { AppColors, AppDimens, AppFonts } from '../../shared/theme/Tokens';

/** Action toolbar — primary "New Connection", refresh, and a search box. */
@Component
export struct Toolbar {
  onNewConnection: () => void = () => {};
  onRefresh: () => void = () => {};
  /** True while the navigator is an overlay drawer (portrait/narrow shells). */
  @Prop showNavigatorToggle: boolean = false;
  @Prop navigatorShown: boolean = false;
  onToggleNavigator: () => void = () => {};

  build() {
    Row({ space: 8 }) {
      if (this.showNavigatorToggle) {
        Button({ type: ButtonType.Normal }) {
          Text('☰').fontSize(18).fontColor(AppColors.text)
        }
        .width(40)
        .height(40)
        .borderRadius(AppDimens.radiusSm)
        .backgroundColor(AppColors.panel)
        .border({ width: 1, color: AppColors.border })
        .accessibilityText(this.navigatorShown ? 'Hide connections navigator' :
          'Show connections navigator')
        .onClick((): void => this.onToggleNavigator())
      }

      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          Text('＋').fontSize(16).fontColor(Color.White)
          Text('New Connection').fontSize(AppFonts.md).fontColor(Color.White)
        }
      }
      .height(32)
      .padding({ left: 12, right: 14 })
      .borderRadius(AppDimens.radiusSm)
      .backgroundColor(AppColors.accent)
      .onClick((): void => this.onNewConnection())

      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          Text('↻').fontSize(15).fontColor(AppColors.text)
          Text('Refresh').fontSize(AppFonts.md).fontColor(AppColors.text)
        }
      }
      .height(32)
      .padding({ left: 12, right: 14 })
      .borderRadius(AppDimens.radiusSm)
      .backgroundColor(AppColors.panel)
      .border({ width: 1, color: AppColors.border })
      .onClick((): void => this.onRefresh())

      Blank()

      Search({ placeholder: 'Search connections…' })
        .width(240)
        .height(34)
        .backgroundColor(AppColors.panel)
        .borderRadius(AppDimens.radiusSm)
        .border({ width: 1, color: AppColors.border })
    }
    .width('100%')
    .height(AppDimens.toolbarH)
    .padding({ left: 12, right: 12 })
    .backgroundColor(AppColors.panel2)
    .border({ width: { bottom: 1 }, color: AppColors.border })
  }
}
