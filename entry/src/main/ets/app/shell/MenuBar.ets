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
  @Prop serverStatusText: string = 'Server Status';

  build() {
    Row() {
      Text('File')
        .menuItemStyle()
        .bindMenu([
          { value: 'New Connection…', action: (): void => this.onNewConnection() }
        ])

      Text('Edit')
        .menuItemStyle()
        .bindMenu([
          { value: 'Preferences…', action: (): void => this.onPreferences() }
        ])

      Text('View')
        .menuItemStyle()
        .bindMenu([
          { value: 'Toggle Sidebar', action: (): void => this.onToggleSidebar() },
          { value: 'Refresh', enabled: this.refreshEnabled, action: (): void => this.onRefresh() }
        ])

      Text('Tools')
        .menuItemStyle()
        .bindMenu([
          { value: 'Query Editor', enabled: this.queryEditorEnabled,
            action: (): void => this.onQueryEditor() },
          { value: this.serverStatusText, enabled: this.serverStatusEnabled,
            action: (): void => this.onServerStatus() }
        ])

      Blank()
    }
    .width('100%')
    .height(AppDimens.menuBarH)
    .backgroundColor(AppColors.ocean2)
    .padding({ left: 6, right: 10 })
  }
}
