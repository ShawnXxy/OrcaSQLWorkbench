import { AppLogTag } from '../../infrastructure/logging/AppLogTag';
import { common } from '@kit.AbilityKit';
import { Logger } from '@arkdb/mysql';
import { AppColors, AppDimens, AppFonts } from '../../shared/theme/Tokens';
import { PrivacyConsent, PrivacyConsentFailure, PrivacyConsentState } from './PrivacyConsent';
import { PrivacyConsentStore } from './PrivacyConsentStore';
import { PrivacyPolicyContent } from './PrivacyPolicyView';

@Component
export struct PrivacyGate {
  onAccepted: () => void = (): void => {};
  @State private state: PrivacyConsentState = new PrivacyConsentState();
  @State private actionFailed: boolean = false;
  @State private exiting: boolean = false;
  @State private exitFailed: boolean = false;
  private consent: PrivacyConsent | null = null;
  private active: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    this.restore();
  }

  aboutToDisappear(): void {
    this.active = false;
  }

  private perform(action: () => void): void {
    this.actionFailed = false;
    try {
      action();
    } catch (error) {
      this.actionFailed = true;
      Logger.e(AppLogTag.App, 'privacy decision failed error=' + Logger.errorToken(error as Object));
    }
    const consent = this.consent;
    if (consent === null) return;
    this.state = consent.snapshot();
    if (!this.actionFailed && this.state.ready && this.state.accepted && this.active) this.onAccepted();
  }

  private restore(): void {
    this.perform((): void => {
      const consent = PrivacyConsentStore.forContext(getContext(this) as common.Context);
      this.consent = consent;
      consent.restore();
    });
  }

  private requireConsent(): PrivacyConsent {
    const consent = this.consent;
    if (consent === null) throw new Error('Privacy decision storage is not initialized.');
    return consent;
  }

  private openPolicy(): void {
    this.perform((): void => this.requireConsent().openPolicy());
  }

  private closePolicy(): void {
    this.perform((): void => this.requireConsent().closePolicy());
  }

  private accept(): void {
    this.perform((): void => this.requireConsent().accept());
  }

  private decline(): void {
    this.perform((): void => this.requireConsent().decline());
  }

  private exit(): void {
    this.exiting = true;
    this.exitFailed = false;
    try {
      const context = getContext(this) as common.UIAbilityContext;
      context.terminateSelf().catch((error: Object): void => this.reportExitFailure(error));
    } catch (error) {
      this.reportExitFailure(error as Object);
    }
  }

  private reportExitFailure(error: Object): void {
    Logger.e(AppLogTag.App, 'privacy gate exit failed error=' + Logger.errorToken(error));
    if (!this.active) return;
    this.exiting = false;
    this.exitFailed = true;
  }

  @Builder
  failures() {
    if (this.state.storageFailure !== PrivacyConsentFailure.None) {
      Text(this.state.storageFailure === PrivacyConsentFailure.Read ?
        $r('app.string.privacy_consent_read_failed') : $r('app.string.privacy_consent_save_failed'))
        .fontSize(AppFonts.lg)
        .fontColor(AppColors.text)
      Button($r('app.string.retry'))
        .height(44)
        .enabled(!this.exiting)
        .onClick((): void => this.restore())
    }
    if (this.state.policyFailed) {
      Text($r('app.string.privacy_policy_read_failed'))
        .fontSize(AppFonts.lg)
        .fontColor(AppColors.text)
    }
    if (this.actionFailed && this.state.storageFailure === PrivacyConsentFailure.None &&
      !this.state.policyFailed) {
      Text($r('app.string.privacy_action_failed'))
        .fontSize(AppFonts.lg)
        .fontColor(AppColors.text)
      Button($r('app.string.retry'))
        .height(44)
        .enabled(!this.exiting)
        .onClick((): void => this.restore())
    }
    if (this.exitFailed) {
      Text($r('app.string.privacy_exit_failed'))
        .fontSize(AppFonts.lg)
        .fontColor(AppColors.text)
    }
  }

  build() {
    Column() {
      Blank()
      Scroll() {
        Column({ space: 16 }) {
          Text($r('app.string.privacy_notice_title'))
            .fontSize(AppFonts.xl)
            .fontWeight(FontWeight.Bold)
            .fontColor(AppColors.text)
          this.failures()
          if (this.state.reviewing) {
            Button($r('app.string.privacy_back_to_decision'))
              .height(44)
              .enabled(!this.exiting)
              .fontSize(AppFonts.lg)
              .backgroundColor(AppColors.panel2)
              .fontColor(AppColors.text)
              .onClick((): void => this.closePolicy())
            PrivacyPolicyContent({ text: this.state.policyText })
          } else {
            Text($r('app.string.privacy_notice_description'))
              .fontSize(16)
              .lineHeight(26)
              .fontColor(AppColors.text)
            if (this.state.declined) {
              Text($r('app.string.privacy_declined_description'))
                .fontSize(16)
                .lineHeight(26)
                .fontColor(AppColors.text)
            }
            Button($r('app.string.privacy_read_policy'))
              .width('100%')
              .constraintSize({ minHeight: 48 })
              .fontSize(AppFonts.lg)
              .backgroundColor(AppColors.panel2)
              .fontColor(AppColors.text)
              .defaultFocus(true)
              .enabled(!this.exiting)
              .onClick((): void => this.openPolicy())
          }
          Text($r('app.string.privacy_decision_description'))
            .fontSize(AppFonts.md)
            .fontColor(AppColors.text)
          Button($r('app.string.privacy_accept_continue'))
            .width('100%')
            .constraintSize({ minHeight: 48 })
            .fontSize(AppFonts.lg)
            .backgroundColor(AppColors.ocean)
            .fontColor(Color.White)
            .enabled(this.state.ready && this.state.reviewed && !this.state.declined && !this.exiting)
            .onClick((): void => this.accept())
          Button($r('app.string.privacy_decline'))
            .width('100%')
            .constraintSize({ minHeight: 48 })
            .fontSize(AppFonts.lg)
            .backgroundColor(AppColors.panel2)
            .fontColor(AppColors.text)
            .enabled(!this.exiting)
            .onClick((): void => this.decline())
          Button($r('app.string.privacy_exit'))
            .width('100%')
            .constraintSize({ minHeight: 48 })
            .fontSize(AppFonts.lg)
            .backgroundColor(AppColors.panel2)
            .fontColor(AppColors.text)
            .enabled(!this.exiting)
            .onClick((): void => this.exit())
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(24)
      }
      .width('92%')
      .constraintSize({ maxWidth: 680, maxHeight: '90%' })
      .scrollBar(BarState.Auto)
      .focusable(true)
      .backgroundColor(AppColors.panel)
      .borderRadius(AppDimens.radiusLg)
      Blank()
    }
    .width('100%')
    .height('100%')
    .backgroundColor(AppColors.bg)
  }
}
