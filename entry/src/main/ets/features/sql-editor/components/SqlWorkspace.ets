import { AppColors, AppFonts } from '../../../shared/theme/Tokens';
import { EditorBridgeEvent } from '../model/EditorBridgeMessages';
import { CodeEditorHost } from './CodeEditorHost';

@Component
export struct SqlWorkspace {
  @Prop profileId: string;
  @Prop profileName: string;
  @Prop schema: string;
  @State private editorStatus: string = 'Loading local editor...';

  private initialSql(): string {
    const context = this.schema.length > 0 ? this.schema : 'your database';
    return '-- ' + this.profileName + ' / ' + context + '\n' +
      '-- Authoring is available. Query execution lands in the next engine/RPC slice.\n\n' +
      'SELECT 1;';
  }

  private onEditorEvent(event: EditorBridgeEvent): void {
    if (event.event === 'ready') {
      this.editorStatus = 'MySQL editor ready';
    } else if (event.event === 'documentChanged') {
      this.editorStatus = 'Draft changed locally';
    } else if (event.event === 'executeRequested') {
      this.editorStatus = 'Execution bridge ready; engine streaming is not implemented yet';
    } else if (event.event === 'bridgeError') {
      this.editorStatus = 'Editor bridge error';
    }
  }

  build() {
    Column() {
      Row({ space: 10 }) {
        Text('SQL Editor')
          .fontSize(AppFonts.lg)
          .fontWeight(FontWeight.Bold)
          .fontColor(AppColors.ocean)
        Text(this.profileName + (this.schema.length > 0 ? ' / ' + this.schema : ''))
          .fontSize(AppFonts.sm)
          .fontColor(AppColors.muted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Blank()
        Text(this.editorStatus)
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.muted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .height(38)
      .padding({ left: 12, right: 12 })
      .backgroundColor(AppColors.panel2)
      .border({ width: { bottom: 1 }, color: AppColors.border })

      CodeEditorHost({
        tabId: 'query-' + this.profileId,
        initialText: this.initialSql(),
        documentVersion: 0,
        onEditorEvent: (event: EditorBridgeEvent): void => { this.onEditorEvent(event); }
      })
    }
    .width('100%')
    .height('100%')
    .backgroundColor(AppColors.panel)
  }
}