import { TitleBar } from '../components/TitleBar';
import { MenuBar } from '../components/MenuBar';
import { Toolbar } from '../components/Toolbar';
import { SideNav } from '../components/SideNav';
import { StatusBar } from '../components/StatusBar';
import { ConnectionCard } from '../components/ConnectionCard';
import { ConnectionDialog } from '../dialog/ConnectionDialog';
import { MOCK_CONNECTIONS } from '../viewmodel/MockData';
import { driverByKind } from '../viewmodel/DbDrivers';
import { ConnectionProfile, sslModeLabel } from '../model/ConnectionProfile';
import { CoreClient, TestResult } from '../viewmodel/CoreClient';
import { ConnectionConfig } from '@arkdb/mysql';
import { AppColors, AppDimens, AppFonts } from '../common/theme/Tokens';

/**
 * The OrcaSQL app shell (Phase 0 foundation).
 * Frame: title bar · menu bar · toolbar · [sidebar | content] · status bar.
 * Mock data only — backend functions plug into these slots later.
 */
@Entry
@Component
struct Index {
  @State private connections: ConnectionProfile[] = MOCK_CONNECTIONS;
  @State private selectedId: string = '';
  @State private sideBarShown: boolean = true;
  @State private dialogDriverId: string = 'mysql';
  @State private dialogStartAtForm: boolean = false;
  private coreClient: CoreClient | null = null;

  private testConn(cfg: ConnectionConfig, password: string): Promise<TestResult> {
    if (this.coreClient === null) {
      this.coreClient = new CoreClient();
    }
    return this.coreClient.testConnection(cfg, password);
  }

  private dialogController: CustomDialogController = new CustomDialogController({
    builder: ConnectionDialog({
      initialDriverId: this.dialogDriverId,
      startAtForm: this.dialogStartAtForm,
      onSaved: (): void => {},
      onCancel: (): void => {},
      onTest: (cfg: ConnectionConfig, password: string): Promise<TestResult> => this.testConn(cfg, password)
    }),
    customStyle: true,
    autoCancel: true,
    alignment: DialogAlignment.Center
  });

  // New connection -> open the engine picker (defaults to MySQL).
  private openNewDialog(): void {
    this.dialogDriverId = 'mysql';
    this.dialogStartAtForm = false;
    this.dialogController.open();
  }

  // Edit -> jump straight to the settings form for that connection's engine.
  private openEditDialog(p: ConnectionProfile): void {
    this.dialogDriverId = driverByKind(p.kind).id;
    this.dialogStartAtForm = true;
    this.dialogController.open();
  }

  private currentProfile(): ConnectionProfile | null {
    for (const c of this.connections) {
      if (c.id === this.selectedId) {
        return c;
      }
    }
    return null;
  }

  @Builder
  addCard() {
    Column({ space: 8 }) {
      Text('＋').fontSize(30).fontColor(AppColors.accent)
      Text('New Connection').fontSize(AppFonts.md).fontColor(AppColors.accent).fontWeight(FontWeight.Medium)
    }
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .width('100%')
    .height(132)
    .backgroundColor(AppColors.panel)
    .borderRadius(AppDimens.radiusMd)
    .border({ width: 1, color: AppColors.accent, style: BorderStyle.Dashed })
    .onClick((): void => { this.openNewDialog(); })
  }

  @Builder
  homePane() {
    Scroll() {
      Column() {
        Column() {
          Text('Connections').fontSize(AppFonts.xl).fontColor(AppColors.ocean).fontWeight(FontWeight.Bold)
          Text('Saved database connections · passwords stored in the secure keystore')
            .fontSize(AppFonts.md).fontColor(AppColors.muted).margin({ top: 2 })
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
        .margin({ bottom: 18 })

        Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Start }) {
          Column() { this.addCard() }.width('33.33%').padding(8)
          ForEach(this.connections, (item: ConnectionProfile) => {
            Column() {
              ConnectionCard({ profile: item, onOpen: (id: string): void => { this.selectedId = id; } })
            }.width('33.33%').padding(8)
          }, (item: ConnectionProfile): string => item.id)
        }
        .width('100%')
      }
      .width('100%')
      .padding(26)
      .alignItems(HorizontalAlign.Start)
    }
    .layoutWeight(1)
    .align(Alignment.Top)
    .width('100%')
    .backgroundColor(AppColors.bg)
  }

  @Builder
  detailRow(k: string, v: string) {
    Row() {
      Text(k).fontSize(AppFonts.md).fontColor(AppColors.muted)
      Blank()
      Text(v).fontSize(AppFonts.md).fontColor(AppColors.text)
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 13, bottom: 13 })
  }

  @Builder
  detailPane(p: ConnectionProfile) {
    Scroll() {
      Column() {
        Text('← Connections')
          .fontSize(AppFonts.md)
          .fontColor(AppColors.accent)
          .margin({ bottom: 16 })
          .onClick((): void => { this.selectedId = ''; })

        Row({ space: 14 }) {
          Text(p.glyph)
            .width(56).height(56).borderRadius(12).textAlign(TextAlign.Center).fontSize(28)
            .linearGradient({ angle: 135, colors: [[AppColors.accent, 0.0], [AppColors.ocean, 1.0]] })
          Column() {
            Text(p.name).fontSize(22).fontColor(AppColors.text).fontWeight(FontWeight.Bold)
            Text(p.host + ' : ' + p.port).fontSize(AppFonts.md).fontColor(AppColors.muted).margin({ top: 4 })
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)
          Button('Connect').height(38).borderRadius(8).backgroundColor(AppColors.accent).fontColor(Color.White)
          Button('Edit')
            .height(38).borderRadius(8).backgroundColor(AppColors.panel).fontColor(AppColors.text)
            .border({ width: 1, color: AppColors.border })
            .onClick((): void => { this.openEditDialog(p); })
        }
        .width('100%')
        .margin({ bottom: 22 })

        Column() {
          this.detailRow('Server', p.serverVersion)
          Divider().color(AppColors.border)
          this.detailRow('Username', p.user)
          Divider().color(AppColors.border)
          this.detailRow('Database type', p.kind)
          Divider().color(AppColors.border)
          this.detailRow('Security', '🔒 ' + sslModeLabel(p.ssl))
          Divider().color(AppColors.border)
          this.detailRow('Last used', p.lastUsed)
        }
        .width('100%')
        .backgroundColor(AppColors.panel)
        .borderRadius(AppDimens.radiusMd)
        .border({ width: 1, color: AppColors.border })
        .clip(true)
      }
      .width('100%')
      .padding(26)
      .alignItems(HorizontalAlign.Start)
    }
    .layoutWeight(1)
    .align(Alignment.Top)
    .width('100%')
    .backgroundColor(AppColors.bg)
  }

  @Builder
  contentArea() {
    Column() {
      if (this.currentProfile() != null) {
        this.detailPane(this.currentProfile()!)
      } else {
        this.homePane()
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(AppColors.bg)
  }

  build() {
    Column() {
      TitleBar()
      MenuBar({
        onNewConnection: (): void => { this.openNewDialog(); },
        onToggleSidebar: (): void => { this.sideBarShown = !this.sideBarShown; },
        onRefresh: (): void => {}
      })
      Toolbar({
        onNewConnection: (): void => { this.openNewDialog(); },
        onRefresh: (): void => {}
      })

      SideBarContainer(SideBarContainerType.Embed) {
        SideNav({
          connections: this.connections,
          selectedId: this.selectedId,
          onSelect: (id: string): void => { this.selectedId = id; },
          onAdd: (): void => { this.openNewDialog(); }
        })
        this.contentArea()
      }
      .showSideBar(this.sideBarShown)
      .sideBarWidth(AppDimens.sideBarW)
      .minSideBarWidth(200)
      .maxSideBarWidth(330)
      .showControlButton(false)
      .layoutWeight(1)
      .width('100%')

      StatusBar({ active: this.currentProfile() })
    }
    .width('100%')
    .height('100%')
    .backgroundColor(AppColors.bg)
  }
}