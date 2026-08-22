import connectionProfileCodecTest from './ConnectionProfileCodec.test';
import connectionProfileMapperTest from './ConnectionProfileMapper.test';
import serverIdentityTest from './ServerIdentity.test';

export default function testsuite(): void {
  connectionProfileCodecTest();
  connectionProfileMapperTest();
  serverIdentityTest();
}
