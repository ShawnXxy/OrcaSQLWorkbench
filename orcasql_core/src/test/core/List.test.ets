import loggerPrivacyTest from './diagnostics/LoggerPrivacy.test';
import tcpTransportTest from './transport/TcpTransport.test';

export default function testsuite(): void {
  loggerPrivacyTest();
  tcpTransportTest();
}
