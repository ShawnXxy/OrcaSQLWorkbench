import serverMetricsViewModelTest from './ServerMetricsViewModel.test';
import serverMetricsPaneTest from './ServerMetricsPane.test';
import serverMetricsPageControllerTest from './ServerMetricsPageController.test';

export default function testsuite(): void {
  serverMetricsPaneTest();
  serverMetricsViewModelTest();
  serverMetricsPageControllerTest();
}
