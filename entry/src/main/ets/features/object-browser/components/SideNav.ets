import { AppColors, AppFonts } from '../../../shared/theme/Tokens';
import { TreeRow, TreeKind } from '../model/ObjectTree';
import { ObjectBrowserAction, objectBrowserActions } from '../model/ObjectBrowserActions';

/**
 * Left navigator — the object browser tree: Connection → Databases → object
 * groups → leaves. Renders a pre-flattened list of TreeRow with per-depth indent,
 * expand carets / loading spinners, and inline loading / empty / error rows.
 */
@Component
export struct SideNav {
  @Prop rows: TreeRow[];
  @Prop selectedKey: string;
  @Prop activeProfileId: string;
  @Prop actionStatus: string;
  onTap: (key: string) => void = () => {};
  onAdd: () => void = () => {};
  onAction: (row: TreeRow, action: ObjectBrowserAction) => void =
    (row: TreeRow, action: ObjectBrowserAction): void => {};

  private labelColor(row: TreeRow): string {
    if (row.kind === TreeKind.Connection && row.connState !== 'connected' && row.connState !== 'connecting') {
      return AppColors.muted;
    }
    return AppColors.text;
  }

  private actionLabel(action: ObjectBrowserAction): string {
    if (action === ObjectBrowserAction.NewQuery) return 'New query in schema';
    if (action === ObjectBrowserAction.SelectFirstRows) return 'Select first 100 rows';
    if (action === ObjectBrowserAction.InsertQualifiedName) return 'Insert qualified name';
    if (action === ObjectBrowserAction.CopyQualifiedName) return 'Copy qualified name';
    if (action === ObjectBrowserAction.Disconnect) return 'Disconnect connection';
    return 'Refresh metadata';
  }

  private actionMenu(row: TreeRow): MenuElement[] {
    const items: MenuElement[] = [];
    for (const action of objectBrowserActions(row, row.connId === this.activeProfileId,
      row.connState === 'connected')) {
      items.push({
        value: this.actionLabel(action),
        action: (): void => this.onAction(row, action)
      });
    }
    return items;
  }

  private rowAccessibilityText(row: TreeRow): string {
    let text = row.label;
    if (row.kind === TreeKind.TableDetailGroup && row.objectName.length > 0) {
      text = row.label + ' for table ' + row.objectName;
    } else if (row.kind === TreeKind.Column && row.objectName.length > 0) {
      text = 'Column ' + row.label + ' in table ' + row.objectName;
    } else if (row.kind === TreeKind.Index && row.objectName.length > 0) {
      text = 'Index ' + row.label + ' on table ' + row.objectName;
    } else if (row.kind === TreeKind.ForeignKey && row.objectName.length > 0) {
      text = 'Foreign key ' + row.label + ' on table ' + row.objectName;
    }
    return text + (row.stale ? ', metadata stale' : '');
  }

  @Builder
  rowItem(row: TreeRow) {
    Row({ space: 6 }) {
      if (row.isPlaceholder) {
        Row().width(12)
        Text(row.message)
          .fontSize(AppFonts.sm)
          .fontColor(row.isError ? AppColors.err : AppColors.muted)
          .fontStyle(FontStyle.Italic)
          .layoutWeight(1)
      } else {
        if (row.loading) {
          LoadingProgress().width(12).height(12).color(AppColors.muted)
        } else if (row.expandable) {
          Text(row.expanded ? '▾' : '▸')
            .fontSize(10).fontColor(AppColors.muted).width(12).textAlign(TextAlign.Center)
        } else {
          Row().width(12)
        }
        Text(row.glyph).fontSize(14).width(18).textAlign(TextAlign.Center)
        Text(row.label)
          .fontSize(AppFonts.md)
          .fontColor(this.labelColor(row))
          .fontWeight(row.kind === TreeKind.Connection ? FontWeight.Medium : FontWeight.Normal)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (row.kind === TreeKind.Connection && row.connState === 'connected') {
          Text('●').fontSize(9).fontColor(AppColors.ok)
        }
        if (row.stale) {
          Text('stale').fontSize(AppFonts.xs).fontColor(AppColors.warn)
        }
        if (this.actionMenu(row).length > 0) {
          Button('⋮')
            .width(44)
            .height(44)
            .fontSize(AppFonts.lg)
            .fontColor(AppColors.muted)
            .backgroundColor(Color.Transparent)
            .hitTestBehavior(HitTestMode.Block)
            .accessibilityText('Actions for ' + row.label)
            .bindTips('Object actions')
            .bindMenu(this.actionMenu(row))
        }
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 44 })
    .padding({ left: 8 + row.depth * 14, right: 8 })
    .borderRadius(6)
    .backgroundColor(this.selectedKey === row.key ? AppColors.select : Color.Transparent)
    .accessibilityText(this.rowAccessibilityText(row))
    .onClick((): void => {
      if (row.isPlaceholder) {
        return;
      }
      this.onTap(row.key);
    })
  }

  build() {
    Column() {
      Row() {
        Text('CONNECTIONS')
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.muted)
          .fontWeight(FontWeight.Bold)
        Blank()
        Text('＋')
          .fontSize(18)
          .fontColor(AppColors.accent)
          .onClick((): void => this.onAdd())
      }
      .width('100%')
      .height(36)
      .padding({ left: 14, right: 12 })

      Divider().color(AppColors.border)

      if (this.actionStatus.length > 0) {
        Text(this.actionStatus)
          .width('100%')
          .height(28)
          .padding({ left: 10, right: 10 })
          .fontSize(AppFonts.xs)
          .fontColor(this.actionStatus.endsWith('failed') ? AppColors.err : AppColors.muted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }

      List({ space: 1 }) {
        ForEach(this.rows, (row: TreeRow) => {
          ListItem() {
            this.rowItem(row)
          }
        }, (row: TreeRow): string => row.key + '|' + row.connState + (row.loading ? '|L' : '') +
          (row.expanded ? '|E' : '') + (row.stale ? '|S' : '') + (row.isError ? '|X' : ''))
      }
      .layoutWeight(1)
      .width('100%')
      .padding({ left: 6, right: 6, top: 6 })
      .scrollBar(BarState.Off)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(AppColors.panel2)
  }
}
