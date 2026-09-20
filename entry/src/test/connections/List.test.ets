import connectionProfileCodecTest from './ConnectionProfileCodec.test';
import connectionDialogTest from './ConnectionDialog.test';
import connectionFormValidationTest from './ConnectionFormValidation.test';
import connectionProfileLifecycleCoordinatorTest from './ConnectionProfileLifecycleCoordinator.test';
import connectionProfileMapperTest from './ConnectionProfileMapper.test';
import connectionSearchTest from './ConnectionSearch.test';
import connectionStoreTest from './ConnectionStore.test';
import serverIdentityTest from './ServerIdentity.test';

export default function testsuite(): void {
  connectionDialogTest();
  connectionFormValidationTest();
  connectionProfileCodecTest();
  connectionProfileLifecycleCoordinatorTest();
  connectionProfileMapperTest();
  connectionSearchTest();
  connectionStoreTest();
  serverIdentityTest();
}
