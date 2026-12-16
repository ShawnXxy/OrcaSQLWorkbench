import { AppLogTag } from '../../infrastructure/logging/AppLogTag';
import { common } from '@kit.AbilityKit';
import { Logger } from '@arkdb/mysql';
import { AppColors, AppDimens, AppFonts } from '../../shared/theme/Tokens';
import { privacyPolicyParagraphs, PrivacyPolicyParagraph, PRIVACY_POLICY_URL } from './PrivacyPolicy';
import { readPrivacyPolicy } from './PrivacyConsentStore';

@Component
export struct PrivacyPolicyContent {
  @Prop text: string = '';

  build() {
    Column({ space: 16 }) {
      Text($r('app.string.privacy_policy_original_language'))
        .fontSize(AppFonts.md)
        .fontColor(AppColors.text)
      Text($r('app.string.privacy_policy_source'))
        .fontSize(AppFonts.sm)
        .fontColor(AppColors.text)
      Text(PRIVACY_POLICY_URL)
        .fontSize(AppFonts.md)
        .fontColor(AppColors.text)
        .copyOption(CopyOptions.LocalDevice)
      Divider().color(AppColors.border)
      ForEach(privacyPolicyParagraphs(this.text), (paragraph: PrivacyPolicyParagraph) => {
        Text(paragraph.text)
          .width('100%')
          .fontSize(paragraph.heading ? 18 : 16)
          .fontWeight(paragraph.heading ? FontWeight.Bold : FontWeight.Normal)
          .lineHeight(26)
          .fontColor(AppColors.text)
          .copyOption(CopyOptions.LocalDevice)
      }, (paragraph: PrivacyPolicyParagraph): string => paragraph.text)
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }
}

@CustomDialog
export struct PrivacyPolicyDialog {
  controller: CustomDialogController;
  @State private policyText: string = '';
  @State private policyFailed: boolean = false;

  aboutToAppear(): void {
    this.loadPolicy();
  }

  private loadPolicy(): void {
    try {
      this.policyText = readPrivacyPolicy(getContext(this) as common.Context);
      this.policyFailed = false;
    } catch (error) {
      this.policyText = '';
      this.policyFailed = true;
      Logger.e(AppLogTag.App, 'privacy policy read failed error=' + Logger.errorToken(error as Object));
    }
  }

  build() {
    Scroll() {
      Column({ space: 16 }) {
        Row({ space: 12 }) {
          Text($r('app.string.privacy_policy'))
            .fontSize(AppFonts.xl)
            .fontWeight(FontWeight.Bold)
            .fontColor(AppColors.text)
            .layoutWeight(1)
          Button($r('app.string.privacy_close_policy'))
            .height(44)
            .fontSize(AppFonts.md)
            .backgroundColor(AppColors.panel2)
            .fontColor(AppColors.text)
            .accessibilityText($r('app.string.privacy_close_policy'))
            .onClick((): void => this.controller.close())
        }
        .width('100%')
        if (this.policyFailed) {
          Text($r('app.string.privacy_policy_read_failed'))
            .fontSize(AppFonts.lg)
            .fontColor(AppColors.text)
          Button($r('app.string.retry'))
            .height(44)
            .onClick((): void => this.loadPolicy())
        } else if (this.policyText.length > 0) {
          PrivacyPolicyContent({ text: this.policyText })
        }
      }
      .width('100%')
      .padding(AppDimens.pad)
      .alignItems(HorizontalAlign.Start)
    }
    .width('92%')
    .constraintSize({ maxWidth: 680, maxHeight: '90%' })
    .scrollBar(BarState.Auto)
    .focusable(true)
    .backgroundColor(AppColors.panel)
    .borderRadius(AppDimens.radiusLg)
  }
}
