import { AppColors, AppDimens, AppFonts } from '../../../shared/theme/Tokens';
import { AppLanguage } from '../../../shared/i18n/AppLanguage';
import { EDITOR_THEME_LABELS, ERROR_POLICY_LABELS, KEYWORD_CASE_LABELS, preferenceLabels, ROW_LIMIT_LABELS,
  SqlEditorContext, TAB_KEY_LABELS, TIMEOUT_LABELS } from '../model/SqlEditorContext';

/**
 * Application language and SQL editor preferences.
 *
 * The workspace resolves editor selections against its own current options, so stale
 * labels cannot apply the wrong setting. Application language is available independently.
 */
@CustomDialog
export struct PreferencesDialog {
  controller: CustomDialogController;
  @StorageProp('appLanguage') private appLanguage: AppLanguage = AppLanguage.Chinese;
  @StorageProp('appLanguageReady') private languageReady: boolean = false;
  @StorageProp('appLanguageFailed') private languageFailed: boolean = false;
  onLanguageSelected: (language: AppLanguage) => void = (): void => {};
  onLanguageRetry: () => void = (): void => {};
  onPrivacyPolicy: () => void = (): void => {};
  @Prop context: SqlEditorContext;
  onKeywordSelected: (index: number) => void = (): void => {};
  onTabKeySelected: (index: number) => void = (): void => {};
  onThemeSelected: (index: number) => void = (): void => {};
  onTimeoutSelected: (index: number) => void = (): void => {};
  onErrorPolicySelected: (index: number) => void = (): void => {};
  onRowLimitSelected: (index: number) => void = (): void => {};
  onAutocommitChanged: (enabled: boolean) => void = (): void => {};

  private options(labels: ResourceStr[]): SelectOption[] {
    const options: SelectOption[] = [];
    for (const label of labels) options.push({ value: label });
    return options;
  }

  private selectedIndex(labels: ResourceStr[], index: number): number {
    return index >= 0 && index < labels.length ? index : 0;
  }

  @Builder
  settingRow(title: ResourceStr, description: ResourceStr, labels: ResourceStr[], index: number,
    accessibility: Resource, onSelected: (index: number) => void) {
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
    Scroll() {
    Column({ space: 0 }) {
      Row() {
        Text($r('app.string.preferences'))
          .fontSize(AppFonts.lg)
          .fontWeight(FontWeight.Bold)
          .fontColor(AppColors.heading)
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
        .accessibilityText($r('app.string.close_preferences'))
        .onClick((): void => { this.controller.close(); })
      }
      .width('100%')
      .padding({ bottom: 6 })

      Row({ space: 12 }) {
        Column({ space: 2 }) {
          Text($r('app.string.language'))
            .fontSize(AppFonts.md)
            .fontColor(AppColors.text)
          Text($r('app.string.language_description'))
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.muted)
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        Select([
          { value: '简体中文' },
          { value: 'English' }
        ])
          .selected(this.appLanguage === AppLanguage.English ? 1 : 0)
          .value(this.appLanguage === AppLanguage.English ? 'English' : '简体中文')
          .width(168)
          .height(44)
          .enabled(this.languageReady)
          .accessibilityText($r('app.string.application_language'))
          .onSelect((index: number): void => {
            if (index === 0) this.onLanguageSelected(AppLanguage.Chinese);
            else if (index === 1) this.onLanguageSelected(AppLanguage.English);
          })
      }
      .width('100%')
      .padding({ top: 10, bottom: 10 })

      if (this.languageFailed) {
        Row({ space: 8 }) {
          Text($r('app.string.language_error'))
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.err)
            .layoutWeight(1)
          Button($r('app.string.retry'))
            .height(40)
            .onClick((): void => this.onLanguageRetry())
        }
        .width('100%')
      }
      Divider().color(AppColors.border)

      Row({ space: 12 }) {
        Text($r('app.string.privacy_policy'))
          .fontSize(AppFonts.md)
          .fontColor(AppColors.text)
          .layoutWeight(1)
        Button($r('app.string.privacy_read_policy'))
          .width(168)
          .height(44)
          .fontSize(AppFonts.md)
          .backgroundColor(AppColors.panel2)
          .fontColor(AppColors.text)
          .onClick((): void => this.onPrivacyPolicy())
      }
      .width('100%')
      .padding({ top: 10, bottom: 10 })
      Divider().color(AppColors.border)

      Text($r('app.string.sql_editor'))
        .fontSize(AppFonts.xs)
        .fontWeight(FontWeight.Bold)
        .fontColor(AppColors.muted)
        .width('100%')
        .margin({ top: 6, bottom: 2 })

      this.settingRow($r('app.string.editor_theme'), $r('app.string.editor_theme_description'),
        preferenceLabels(this.context.themeLabels, EDITOR_THEME_LABELS),
        this.context.themeIndex, $r('app.string.editor_theme'),
        (index: number): void => this.onThemeSelected(index))
      Divider().color(AppColors.border)
      this.settingRow($r('app.string.keyword_case'), $r('app.string.keyword_case_description'),
        preferenceLabels(this.context.keywordLabels, KEYWORD_CASE_LABELS),
        this.context.keywordIndex, $r('app.string.keyword_case_accessibility'),
        (index: number): void => this.onKeywordSelected(index))
      Divider().color(AppColors.border)
      this.settingRow($r('app.string.tab_key'), $r('app.string.tab_key_description'),
        preferenceLabels(this.context.tabKeyLabels, TAB_KEY_LABELS),
        this.context.tabKeyIndex, $r('app.string.tab_key_accessibility'),
        (index: number): void => this.onTabKeySelected(index))

      Text($r('app.string.execution'))
        .fontSize(AppFonts.xs)
        .fontWeight(FontWeight.Bold)
        .fontColor(AppColors.muted)
        .width('100%')
        .margin({ top: 12, bottom: 2 })

      this.settingRow($r('app.string.statement_timeout'),
        $r('app.string.timeout_description'),
        preferenceLabels(this.context.timeoutLabels, TIMEOUT_LABELS),
        this.context.timeoutIndex, $r('app.string.statement_timeout'),
        (index: number): void => this.onTimeoutSelected(index))
      Divider().color(AppColors.border)
      this.settingRow($r('app.string.maximum_rows'), $r('app.string.maximum_rows_description'),
        preferenceLabels(this.context.rowLimitLabels, ROW_LIMIT_LABELS),
        this.context.rowLimitIndex, $r('app.string.maximum_rows_accessibility'),
        (index: number): void => this.onRowLimitSelected(index))
      Divider().color(AppColors.border)
      this.settingRow($r('app.string.script_errors'), $r('app.string.script_errors_description'),
        preferenceLabels(this.context.errorPolicyLabels, ERROR_POLICY_LABELS),
        this.context.errorPolicyIndex, $r('app.string.script_errors_accessibility'),
        (index: number): void => this.onErrorPolicySelected(index))
      Divider().color(AppColors.border)

      Row({ space: 12 }) {
        Column({ space: 2 }) {
          Text($r('app.string.autocommit'))
            .fontSize(AppFonts.md)
            .fontColor(AppColors.text)
          Text($r('app.string.autocommit_description'))
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.muted)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.context.autocommitEnabled })
          .enabled(this.context.autocommitEditable)
          .accessibilityText($r('app.string.autocommit_accessibility'))
          .accessibilityDescription(this.context.autocommitEnabled ?
            $r('app.string.autocommit_enabled') : $r('app.string.manual_transactions'))
          .onChange((enabled: boolean): void => this.onAutocommitChanged(enabled))
      }
      .width('100%')
      .padding({ top: 10, bottom: 10 })

      Row() {
        if (!this.context.visible) {
          Text($r('app.string.open_editor_settings'))
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.muted)
            .layoutWeight(1)
        } else {
          Blank()
        }
        Button($r('app.string.done'))
          .height(40)
          .width(96)
          .fontSize(AppFonts.sm)
          .backgroundColor(AppColors.accent)
          .fontColor(AppColors.onAccent)
          .onClick((): void => { this.controller.close(); })
      }
      .width('100%')
      .margin({ top: 14 })
    }
    .width('100%')
    .padding(AppDimens.pad)
    }
    .width('90%')
    .constraintSize({ maxWidth: 560, maxHeight: '90%' })
    .scrollBar(BarState.Auto)
    .backgroundColor(AppColors.panel)
    .borderRadius(AppDimens.radiusLg)
  }
}
