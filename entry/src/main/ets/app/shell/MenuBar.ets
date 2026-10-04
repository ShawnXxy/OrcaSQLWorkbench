import { AppColors, AppDimens, AppFonts } from '../../shared/theme/Tokens';

@Extend(Text) function menuItemStyle() {
  .fontColor(AppColors.menuText)
  .fontSize(AppFonts.md)
  .height('100%')
  .padding({ left: 10, right: 10 })
}

/** Desktop-style menu bar with interactive dropdown menus. */
@Component
export struct MenuBar {
  onNewConnection: () => void = () => {};
  onToggleSidebar: () => void = () => {};
  onRefresh: () => void = () => {};
  onPreferences: () => void = () => {};
  onQueryEditor: () => void = () => {};
  onServerStatus: () => void = () => {};
  @Prop refreshEnabled: boolean = false;
  @Prop queryEditorEnabled: boolean = false;
  @Prop serverStatusEnabled: boolean = false;
  @Prop serverStatusText: ResourceStr = $r('app.string.server_status');

  build() {
    Row() {
      Text($r('app.string.menu_file'))
        .menuItemStyle()
        .bindMenu([
          { value: $r('app.string.new_connection_menu'), action: (): void => this.onNewConnection() }
        ])

      Text($r('app.string.menu_edit'))
        .menuItemStyle()
        .bindMenu([
          { value: $r('app.string.preferences_menu'), action: (): void => this.onPreferences() }
        ])

      Text($r('app.string.menu_view'))
        .menuItemStyle()
        .bindMenu([
          { value: $r('app.string.toggle_sidebar'), action: (): void => this.onToggleSidebar() },
          { value: $r('app.string.refresh'), enabled: this.refreshEnabled, action: (): void => this.onRefresh() }
        ])

      Text($r('app.string.menu_tools'))
        .menuItemStyle()
        .bindMenu([
          { value: $r('app.string.query_editor'), enabled: this.queryEditorEnabled,
            action: (): void => this.onQueryEditor() },
          { value: this.serverStatusText, enabled: this.serverStatusEnabled,
            action: (): void => this.onServerStatus() }
        ])

      Text($r('app.string.settings'))
        .menuItemStyle()
        .bindMenu([
          { value: $r('app.string.language_menu'), action: (): void => this.onPreferences() }
        ])

      Blank()
    }
    .width('100%')
    .height(AppDimens.menuBarH)
    .backgroundColor(AppColors.ocean2)
    .padding({ left: 6, right: 10 })
  }
}
