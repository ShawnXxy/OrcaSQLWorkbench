import { AppColors, AppFonts } from '../../../shared/theme/Tokens';
import { TreeRow, TreeKind } from '../model/ObjectTree';
import { ObjectBrowserAction, objectBrowserActions } from '../model/ObjectBrowserActions';
import { AppLanguage } from '../../../shared/i18n/AppLanguage';
import { localizedText } from '../../../shared/i18n/LocalizedText';

/**
 * Left navigator — the object browser tree: Connection → Databases → object
 * groups → leaves. Renders a pre-flattened list of TreeRow with per-depth indent,
 * expand carets / loading spinners, and inline loading / empty / error rows.
 */
@Component
export struct SideNav {
  @StorageProp('appLanguage') private appLanguage: AppLanguage = AppLanguage.Chinese;
  @Prop rows: TreeRow[];
  @Prop selectedKey: string;
  @Prop activeProfileId: string;
  @Prop actionStatus: string;
  onTap: (key: string) => void = () => {};
  onAdd: () => void = () => {};
  onAction: (row: TreeRow, action: ObjectBrowserAction) => void =
    (row: TreeRow, action: ObjectBrowserAction): void => {};

  private labelColor(row: TreeRow): ResourceColor {
    if (row.kind === TreeKind.Connection && row.connState !== 'connected' && row.connState !== 'connecting') {
      return AppColors.muted;
    }
    return AppColors.text;
  }

  private actionLabel(action: ObjectBrowserAction): ResourceStr {
    if (action === ObjectBrowserAction.NewQuery) return $r('app.string.new_query_in_schema');
    if (action === ObjectBrowserAction.SelectFirstRows) return $r('app.string.select_first_100_rows');
    if (action === ObjectBrowserAction.InsertQualifiedName) return $r('app.string.insert_qualified_name');
    if (action === ObjectBrowserAction.CopyQualifiedName) return $r('app.string.copy_qualified_name');
    if (action === ObjectBrowserAction.Disconnect) return $r('app.string.disconnect_profile');
    return $r('app.string.refresh_metadata');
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
    let text = this.rowLabel(row);
    if (row.kind === TreeKind.TableDetailGroup && row.objectName.length > 0) {
      text = localizedText(this.appLanguage, $r('app.string.table_group_accessibility'),
        this.rowLabel(row), row.objectName);
    } else if (row.kind === TreeKind.Column && row.objectName.length > 0) {
      text = localizedText(this.appLanguage, $r('app.string.column_accessibility'),
        row.label, row.objectName);
    } else if (row.kind === TreeKind.Index && row.objectName.length > 0) {
      text = localizedText(this.appLanguage, $r('app.string.index_accessibility'),
        row.label, row.objectName);
    } else if (row.kind === TreeKind.ForeignKey && row.objectName.length > 0) {
      text = localizedText(this.appLanguage, $r('app.string.foreign_key_accessibility'),
        row.label, row.objectName);
    }
    return row.stale ? localizedText(this.appLanguage, $r('app.string.metadata_stale_accessibility'), text) : text;
  }

  private rowLabel(row: TreeRow): string {
    if (row.kind === TreeKind.SystemGroup) {
      return localizedText(this.appLanguage, $r('app.string.system_databases'));
    }
    if (row.kind === TreeKind.ObjectGroup || row.kind === TreeKind.TableDetailGroup) {
      switch (row.group) {
        case 'tables': return localizedText(this.appLanguage, $r('app.string.tables'));
        case 'views': return localizedText(this.appLanguage, $r('app.string.views'));
        case 'routines': return localizedText(this.appLanguage, $r('app.string.routines'));
        case 'triggers': return localizedText(this.appLanguage, $r('app.string.triggers'));
        case 'events': return localizedText(this.appLanguage, $r('app.string.events'));
        case 'columns': return localizedText(this.appLanguage, $r('app.string.columns'));
        case 'indexes': return localizedText(this.appLanguage, $r('app.string.indexes'));
        case 'foreignKeys': return localizedText(this.appLanguage, $r('app.string.foreign_keys'));
      }
    }
    return row.label;
  }

  private placeholderText(row: TreeRow): ResourceStr {
    if (row.isError) return row.message;
    return row.message === 'Loading…' ? $r('app.string.loading') : $r('app.string.empty_placeholder');
  }

  @Builder
  rowItem(row: TreeRow) {
    Row({ space: 6 }) {
      if (row.isPlaceholder) {
        Row().width(12)
        Text(this.placeholderText(row))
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
        Text(this.rowLabel(row))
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
          Text($r('app.string.stale')).fontSize(AppFonts.xs).fontColor(AppColors.warn)
        }
        if (this.actionMenu(row).length > 0) {
          Button('⋮')
            .width(44)
            .height(44)
            .fontSize(AppFonts.lg)
            .fontColor(AppColors.muted)
            .backgroundColor(Color.Transparent)
            .hitTestBehavior(HitTestMode.Block)
            .accessibilityText($r('app.string.actions_for', this.rowLabel(row)))
            .bindTips($r('app.string.object_actions'))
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
        Text($r('app.string.navigator_connections'))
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
