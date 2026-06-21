import { AppColors, AppFonts } from '../common/theme/Tokens';
import { ConnectionProfile } from '../model/ConnectionProfile';

/** Left navigator — the "connection view": a selectable list of saved connections. */
@Component
export struct SideNav {
  connections: ConnectionProfile[] = [];
  selectedId: string = '';
  onSelect: (id: string) => void = () => {};
  onAdd: () => void = () => {};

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

      List({ space: 2 }) {
        ForEach(this.connections, (item: ConnectionProfile) => {
          ListItem() {
            Row({ space: 10 }) {
              Text(item.glyph).fontSize(16)
              Column() {
                Text(item.name)
                  .fontSize(AppFonts.md)
                  .fontColor(AppColors.text)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                Text(item.host)
                  .fontSize(AppFonts.xs)
                  .fontColor(AppColors.muted)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1)
            }
            .width('100%')
            .padding({ left: 14, right: 12, top: 9, bottom: 9 })
            .backgroundColor(this.selectedId === item.id ? AppColors.select : Color.Transparent)
            .borderRadius(6)
            .onClick((): void => this.onSelect(item.id))
          }
        }, (item: ConnectionProfile): string => item.id)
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
