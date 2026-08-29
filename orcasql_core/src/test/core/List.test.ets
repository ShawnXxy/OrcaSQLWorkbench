import loggerPrivacyTest from './diagnostics/LoggerPrivacy.test';
import serverMetricsTest from './metrics/ServerMetrics.test';
import tcpTransportTest from './transport/TcpTransport.test';

export default function testsuite(): void {
  loggerPrivacyTest();
  serverMetricsTest();
  tcpTransportTest();
}
