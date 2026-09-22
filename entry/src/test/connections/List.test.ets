import connectionProfileCodecTest from './ConnectionProfileCodec.test';
import connectionProfileDeletionTest from './ConnectionProfileDeletion.test';
import connectionDialogTest from './ConnectionDialog.test';
import credentialPersistenceTest from './CredentialPersistence.test';
import connectionFormValidationTest from './ConnectionFormValidation.test';
import connectionProfileLifecycleCoordinatorTest from './ConnectionProfileLifecycleCoordinator.test';
import connectionProfileMapperTest from './ConnectionProfileMapper.test';
import connectionSearchTest from './ConnectionSearch.test';
import connectionStoreTest from './ConnectionStore.test';
import serverIdentityTest from './ServerIdentity.test';

export default function testsuite(): void {
  connectionDialogTest();
  credentialPersistenceTest();
  connectionFormValidationTest();
  connectionProfileCodecTest();
  connectionProfileDeletionTest();
  connectionProfileLifecycleCoordinatorTest();
  connectionProfileMapperTest();
  connectionSearchTest();
  connectionStoreTest();
  serverIdentityTest();
}
