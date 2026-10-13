import navigatorLayoutTest from './NavigatorLayout.test';
import appLanguageTest from './AppLanguage.test';
import profileContextCoordinatorTest from './ProfileContextCoordinator.test';
import rootShutdownCoordinatorTest from './RootShutdownCoordinator.test';
import savedConnectionOpenerTest from './SavedConnectionOpener.test';
import serverMetricsNavigationTest from './ServerMetricsNavigation.test';
import systemThemeTest from './SystemTheme.test';

export default function testsuite(): void {
  appLanguageTest();
  navigatorLayoutTest();
  profileContextCoordinatorTest();
  rootShutdownCoordinatorTest();
  savedConnectionOpenerTest();
  serverMetricsNavigationTest();
  systemThemeTest();
}
