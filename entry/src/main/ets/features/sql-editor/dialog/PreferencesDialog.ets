import { AppColors, AppDimens, AppFonts } from '../../../shared/theme/Tokens';
import { ERROR_POLICY_LABELS, KEYWORD_CASE_LABELS, preferenceLabels, ROW_LIMIT_LABELS,
  SqlEditorContext, TAB_KEY_LABELS, TIMEOUT_LABELS } from '../model/SqlEditorContext';

/**
 * Shell-level editor preferences (Edit > Preferences...).
 *
 * The dialog only presents values published by `SqlWorkspace` and calls back with the
 * chosen index; the workspace resolves each index against its own current values, so a
 * stale label list can never apply the wrong setting.
 */
@CustomDialog
export struct PreferencesDialog {
  controller: CustomDialogController;
  @Prop context: SqlEditorContext;
  onKeywordSelected: (index: number) => void = (): void => {};
  onTabKeySelected: (index: number) => void = (): void => {};
  onTimeoutSelected: (index: number) => void = (): void => {};
  onErrorPolicySelected: (index: number) => void = (): void => {};
  onRowLimitSelected: (index: number) => void = (): void => {};
  onAutocommitChanged: (enabled: boolean) => void = (): void => {};

  private options(labels: string[]): SelectOption[] {
    const options: SelectOption[] = [];
    for (const label of labels) options.push({ value: label });
    return options;
  }

  private selectedIndex(labels: string[], index: number): number {
    return index >= 0 && index < labels.length ? index : 0;
  }

  @Builder
  settingRow(title: string, description: string, labels: string[], index: number,
    accessibility: string, onSelected: (index: number) => void) {
    Row({ space: 12 }) {
      Column({ space: 2 }) {
        Text(title)
          .fontSize(AppFonts.md)
          .fontColor(AppColors.text)
        Text(description)
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.muted)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
      if (labels.length > 0) {
        Select(this.options(labels))
          .selected(this.selectedIndex(labels, index))
          .value(labels[this.selectedIndex(labels, index)])
          .width(168)
          .height(44)
          .font({ size: AppFonts.xs })
          .enabled(this.context.visible)
          .accessibilityText(accessibility)
          .onSelect((selected: number, value: string): void => onSelected(selected))
      }
    }
    .width('100%')
    .padding({ top: 10, bottom: 10 })
  }

  build() {
    Column({ space: 0 }) {
      Row() {
        Text('Preferences')
          .fontSize(AppFonts.lg)
          .fontWeight(FontWeight.Bold)
          .fontColor(AppColors.ocean)
          .layoutWeight(1)
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.xmark'))
            .fontSize(18)
            .fontColor([AppColors.text])
        }
        .width(44)
        .height(44)
        .padding(0)
        .backgroundColor(Color.Transparent)
        .accessibilityText('Close preferences')
        .onClick((): void => { this.controller.close(); })
      }
      .width('100%')
      .padding({ bottom: 6 })

      Text('SQL editor')
        .fontSize(AppFonts.xs)
        .fontWeight(FontWeight.Bold)
        .fontColor(AppColors.muted)
        .width('100%')
        .margin({ top: 6, bottom: 2 })

      this.settingRow('Keyword case', 'How SQL keywords are completed and formatted.',
        preferenceLabels(this.context.keywordLabels, KEYWORD_CASE_LABELS),
        this.context.keywordIndex, 'SQL keyword case',
        (index: number): void => this.onKeywordSelected(index))
      Divider().color(AppColors.border)
      this.settingRow('Tab key', 'Indent SQL or move focus out of the editor.',
        preferenceLabels(this.context.tabKeyLabels, TAB_KEY_LABELS),
        this.context.tabKeyIndex, 'Tab key behavior',
        (index: number): void => this.onTabKeySelected(index))

      Text('Execution')
        .fontSize(AppFonts.xs)
        .fontWeight(FontWeight.Bold)
        .fontColor(AppColors.muted)
        .width('100%')
        .margin({ top: 12, bottom: 2 })

      this.settingRow('Statement timeout',
        'Applies only where the driver supports graceful cancellation.',
        preferenceLabels(this.context.timeoutLabels, TIMEOUT_LABELS),
        this.context.timeoutIndex, 'Statement timeout',
        (index: number): void => this.onTimeoutSelected(index))
      Divider().color(AppColors.border)
      this.settingRow('Maximum rows', 'Rows fetched per result before truncating.',
        preferenceLabels(this.context.rowLimitLabels, ROW_LIMIT_LABELS),
        this.context.rowLimitIndex, 'Maximum rows per result',
        (index: number): void => this.onRowLimitSelected(index))
      Divider().color(AppColors.border)
      this.settingRow('Script errors', 'What a script does after a failed statement.',
        preferenceLabels(this.context.errorPolicyLabels, ERROR_POLICY_LABELS),
        this.context.errorPolicyIndex, 'Script error policy',
        (index: number): void => this.onErrorPolicySelected(index))
      Divider().color(AppColors.border)

      Row({ space: 12 }) {
        Column({ space: 2 }) {
          Text('Autocommit')
            .fontSize(AppFonts.md)
            .fontColor(AppColors.text)
          Text('Shared by every query tab. A tab with an open transaction must be resolved first.')
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.muted)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.context.autocommitEnabled })
          .enabled(this.context.autocommitEditable)
          .accessibilityText('Autocommit for all query tabs')
          .accessibilityDescription(this.context.autocommitEnabled ?
            'Autocommit enabled' : 'Manual transactions')
          .onChange((enabled: boolean): void => this.onAutocommitChanged(enabled))
      }
      .width('100%')
      .padding({ top: 10, bottom: 10 })

      Row() {
        if (!this.context.visible) {
          Text('Open a query editor to change these settings.')
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.muted)
            .layoutWeight(1)
        } else {
          Blank()
        }
        Button('Done')
          .height(40)
          .width(96)
          .fontSize(AppFonts.sm)
          .backgroundColor(AppColors.accent)
          .fontColor(AppColors.panel)
          .onClick((): void => { this.controller.close(); })
      }
      .width('100%')
      .margin({ top: 14 })
    }
    .width(560)
    .padding(AppDimens.pad)
    .backgroundColor(AppColors.panel)
    .borderRadius(AppDimens.radiusLg)
  }
}
