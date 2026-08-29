import connectionProfileCodecTest from './ConnectionProfileCodec.test';
import connectionDialogTest from './ConnectionDialog.test';
import connectionProfileLifecycleCoordinatorTest from './ConnectionProfileLifecycleCoordinator.test';
import connectionProfileMapperTest from './ConnectionProfileMapper.test';
import serverIdentityTest from './ServerIdentity.test';

export default function testsuite(): void {
  connectionDialogTest();
  connectionProfileCodecTest();
  connectionProfileLifecycleCoordinatorTest();
  connectionProfileMapperTest();
  serverIdentityTest();
}
