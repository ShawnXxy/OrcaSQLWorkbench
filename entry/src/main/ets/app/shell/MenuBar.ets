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
  onServerStatus: () => void = () => {};
  @Prop serverStatusEnabled: boolean = false;
  @Prop serverStatusText: string = 'Server Status';
  @Prop serverStatusAccessibilityText: string =
    'Server Status requires a connected metrics-capable profile with a supported metrics profile identity';

  build() {
    Row() {
      Text('File')
        .menuItemStyle()
        .bindMenu([
          { value: 'New Connection…', action: (): void => this.onNewConnection() },
          { value: 'Open Recent', action: (): void => {} },
          { value: 'Import Connections…', action: (): void => {} },
          { value: 'Exit', action: (): void => {} }
        ])

      Text('Edit')
        .menuItemStyle()
        .bindMenu([
          { value: 'Copy', action: (): void => {} },
          { value: 'Paste', action: (): void => {} },
          { value: 'Preferences…', action: (): void => this.onPreferences() }
        ])

      Text('View')
        .menuItemStyle()
        .bindMenu([
          { value: 'Toggle Sidebar', action: (): void => this.onToggleSidebar() },
          { value: 'Refresh', action: (): void => this.onRefresh() }
        ])

      Text('Tools')
        .menuItemStyle()
        .accessibilityText(this.serverStatusAccessibilityText)
        .bindMenu([
          { value: 'Query Editor', action: (): void => {} },
          { value: this.serverStatusText, enabled: this.serverStatusEnabled,
            action: (): void => this.onServerStatus() },
          { value: 'Users & Privileges', action: (): void => {} }
        ])

      Text('Help')
        .menuItemStyle()
        .bindMenu([
          { value: 'Documentation', action: (): void => {} },
          { value: 'About OrcaSQL', action: (): void => {} }
        ])

      Blank()

      Text('shawn ▾')
        .menuItemStyle()
        .bindMenu([
          { value: 'Profile', action: (): void => {} },
          { value: 'Sign Out', action: (): void => {} }
        ])
    }
    .width('100%')
    .height(AppDimens.menuBarH)
    .backgroundColor(AppColors.ocean2)
    .padding({ left: 6, right: 10 })
  }
}
