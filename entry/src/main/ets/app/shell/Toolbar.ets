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
  @Prop sqlEditorVisible: boolean = false;
  @Prop connectionLabels: string[] = [];
  @Prop connectionIndex: number = 0;
  @Prop connectionEnabled: boolean = false;
  @Prop schemaLabels: string[] = [];
  @Prop schemaIndex: number = 0;
  @Prop schemaDisplay: string = '';
  @Prop schemaEnabled: boolean = false;
  @Prop keywordLabels: string[] = [];
  @Prop keywordIndex: number = 0;
  @Prop darkTheme: boolean = false;
  onConnectionSelected: (index: number) => void = (): void => {};
  onSchemaSelected: (index: number) => void = (): void => {};
  onKeywordSelected: (index: number) => void = (): void => {};
  onToggleTheme: () => void = (): void => {};

  private options(labels: string[]): SelectOption[] {
    const options: SelectOption[] = [];
    for (const label of labels) options.push({ value: label });
    return options;
  }

  private selectedIndex(labels: string[], index: number): number {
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
          .accessibilityText('Active database connection')
          .onSelect((index: number, value: string): void => this.onConnectionSelected(index))
        Select(this.options(this.schemaLabels))
          .selected(this.selectedIndex(this.schemaLabels, this.schemaIndex))
          .value(this.schemaDisplay)
          .width(150)
          .height(40)
          .font({ size: AppFonts.xs })
          .enabled(this.schemaEnabled)
          .accessibilityText('Default database schema')
          .onSelect((index: number, value: string): void => this.onSchemaSelected(index))
        Select(this.options(this.keywordLabels))
          .selected(this.selectedIndex(this.keywordLabels, this.keywordIndex))
          .value(this.keywordLabels[this.selectedIndex(this.keywordLabels, this.keywordIndex)])
          .width(120)
          .height(40)
          .font({ size: AppFonts.xs })
          .accessibilityText('SQL keyword case')
          .onSelect((index: number, value: string): void => this.onKeywordSelected(index))
      }

      Blank()

      if (this.sqlEditorVisible) {
        Button({ type: ButtonType.Normal }) {
          Text(this.darkTheme ? '☾' : '☀')
            .fontSize(18)
            .fontColor(this.darkTheme ? AppColors.ocean : AppColors.warn)
        }
        .width(44)
        .height(40)
        .borderRadius(AppDimens.radiusSm)
        .backgroundColor(AppColors.panel)
        .border({ width: 1, color: AppColors.border })
        .accessibilityText(this.darkTheme ? 'Switch editor to light theme' :
          'Switch editor to dark theme')
        .bindTips(this.darkTheme ? 'Light theme' : 'Dark theme')
        .onClick((): void => this.onToggleTheme())
      }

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
    }
    .width('100%')
    .height(AppDimens.toolbarH)
    .scrollable(ScrollDirection.Horizontal)
    .scrollBar(BarState.Off)
    .backgroundColor(AppColors.panel2)
    .border({ width: { bottom: 1 }, color: AppColors.border })
  }
}
