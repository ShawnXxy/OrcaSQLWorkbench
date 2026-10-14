import { AppColors, AppDimens, AppFonts } from '../../shared/theme/Tokens';

/** Shell toolbar with primary actions, editor selectors, and Home-only search. */
@Component
export struct Toolbar {
  onHome: () => void = () => {};
  onNewConnection: () => void = () => {};
  onRefresh: () => void = () => {};
  onSearchChange: (value: string) => void = (value: string): void => {};
  @Prop homeActive: boolean = false;
  @Prop refreshEnabled: boolean = false;
  @Prop searchValue: string = '';
  @Prop searchVisible: boolean = false;
  /** True while the navigator is an overlay drawer (portrait/narrow shells). */
  @Prop showNavigatorToggle: boolean = false;
  @Prop navigatorShown: boolean = false;
  onToggleNavigator: () => void = () => {};
  @Prop sqlEditorVisible: boolean = false;
  @Prop connectionLabels: ResourceStr[] = [];
  @Prop connectionIndex: number = 0;
  @Prop connectionEnabled: boolean = false;
  @Prop schemaLabels: ResourceStr[] = [];
  @Prop schemaIndex: number = 0;
  @Prop schemaDisplay: ResourceStr = '';
  @Prop schemaEnabled: boolean = false;
  onConnectionSelected: (index: number) => void = (): void => {};
  onSchemaSelected: (index: number) => void = (): void => {};

  private options(labels: ResourceStr[]): SelectOption[] {
    const options: SelectOption[] = [];
    for (const label of labels) options.push({ value: label });
    return options;
  }

  private selectedIndex(labels: ResourceStr[], index: number): number {
    return index >= 0 && index < labels.length ? index : 0;
  }

  build() {
    Scroll() {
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
        .accessibilityText(this.navigatorShown ? $r('app.string.hide_navigator') :
          $r('app.string.show_navigator'))
        .onClick((): void => this.onToggleNavigator())
      }

      Button({ type: ButtonType.Normal }) {
        Text('⌂').fontSize(18).fontColor(AppColors.text)
      }
      .width(40)
      .height(40)
      .borderRadius(AppDimens.radiusSm)
      .backgroundColor(this.homeActive ? AppColors.select : AppColors.panel)
      .border({ width: 1, color: this.homeActive ? AppColors.accent : AppColors.border })
      .accessibilityText(this.homeActive ? $r('app.string.connections_home') : $r('app.string.go_connections_home'))
      .bindTips($r('app.string.home'))
      .onClick((): void => this.onHome())

      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          Text('＋').fontSize(16).fontColor(AppColors.onAccent)
          Text($r('app.string.new_connection')).fontSize(AppFonts.md).fontColor(AppColors.onAccent)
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
          Text($r('app.string.refresh')).fontSize(AppFonts.md).fontColor(AppColors.text)
        }
      }
      .height(32)
      .padding({ left: 12, right: 14 })
      .borderRadius(AppDimens.radiusSm)
      .backgroundColor(AppColors.panel)
      .border({ width: 1, color: AppColors.border })
      .enabled(this.refreshEnabled)
      .onClick((): void => this.onRefresh())

      if (this.sqlEditorVisible && this.connectionLabels.length > 0) {
        Divider().vertical(true).height(28).color(AppColors.border)
        Select(this.options(this.connectionLabels))
          .selected(this.selectedIndex(this.connectionLabels, this.connectionIndex))
          .value(this.connectionLabels[this.selectedIndex(this.connectionLabels,
            this.connectionIndex)])
          .width(170)
          .height(40)
          .font({ size: AppFonts.xs })
          .enabled(this.connectionEnabled)
          .accessibilityText($r('app.string.active_connection'))
          .onSelect((index: number, value: string): void => this.onConnectionSelected(index))
      }

      if (this.sqlEditorVisible && this.schemaLabels.length > 0) {
        Select(this.options(this.schemaLabels))
          .selected(this.selectedIndex(this.schemaLabels, this.schemaIndex))
          .value(this.schemaDisplay)
          .width(170)
          .height(40)
          .font({ size: AppFonts.xs })
          .enabled(this.schemaEnabled)
          .accessibilityText($r('app.string.active_schema'))
          .onSelect((index: number, value: string): void => this.onSchemaSelected(index))
      }

      Blank()

      if (this.searchVisible) {
        Search({ value: this.searchValue, placeholder: $r('app.string.search_connections') })
          .width(240)
          .height(34)
          .backgroundColor(AppColors.panel)
          .borderRadius(AppDimens.radiusSm)
          .border({ width: 1, color: AppColors.border })
          .accessibilityText($r('app.string.search_saved_connections'))
          .onChange((value: string): void => this.onSearchChange(value))
      }
      }
      .width('100%')
      .height(AppDimens.toolbarH)
      .padding({ left: 12, right: 12 })
    }
    .width('100%')
    .height(AppDimens.toolbarH)
    .scrollable(ScrollDirection.Horizontal)
    .scrollBar(BarState.Off)
    .backgroundColor(AppColors.panel2)
    .border({ width: { bottom: 1 }, color: AppColors.border })
  }
}
