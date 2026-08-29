import connectionProfileCodecTest from './ConnectionProfileCodec.test';
import connectionProfileLifecycleCoordinatorTest from './ConnectionProfileLifecycleCoordinator.test';
import connectionProfileMapperTest from './ConnectionProfileMapper.test';
import serverIdentityTest from './ServerIdentity.test';

export default function testsuite(): void {
  connectionProfileCodecTest();
  connectionProfileLifecycleCoordinatorTest();
  connectionProfileMapperTest();
  serverIdentityTest();
}
