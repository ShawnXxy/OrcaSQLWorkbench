import navigatorLayoutTest from './NavigatorLayout.test';
import rootShutdownCoordinatorTest from './RootShutdownCoordinator.test';
import serverMetricsNavigationTest from './ServerMetricsNavigation.test';

export default function testsuite(): void {
  navigatorLayoutTest();
  rootShutdownCoordinatorTest();
  serverMetricsNavigationTest();
}
