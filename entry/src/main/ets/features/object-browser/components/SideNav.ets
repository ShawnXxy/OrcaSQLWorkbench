import { AppColors, AppFonts } from '../../../shared/theme/Tokens';
import { TreeRow, TreeKind } from '../model/ObjectTree';

/**
 * Left navigator — the object browser tree: Connection → Databases → object
 * groups → leaves. Renders a pre-flattened list of TreeRow with per-depth indent,
 * expand carets / loading spinners, and inline loading / empty / error rows.
 */
@Component
export struct SideNav {
  @Prop rows: TreeRow[];
  @Prop selectedKey: string;
  onTap: (key: string) => void = () => {};
  onAdd: () => void = () => {};

  private labelColor(row: TreeRow): string {
    if (row.kind === TreeKind.Connection && row.connState !== 'connected' && row.connState !== 'connecting') {
      return AppColors.muted;
    }
    return AppColors.text;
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
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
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
      }
    }
    .width('100%')
    .height(28)
    .padding({ left: 8 + row.depth * 14, right: 8 })
    .borderRadius(6)
    .backgroundColor(this.selectedKey === row.key ? AppColors.select : Color.Transparent)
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
