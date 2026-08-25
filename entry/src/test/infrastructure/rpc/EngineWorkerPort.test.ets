import { describe, expect, it } from '@ohos/hypium';
import { RpcRequest } from '../../../main/ets/infrastructure/rpc/RpcMessages';
import { FakeEngineWorkerPort } from './FakeEngineWorkerPort';

export default function engineWorkerPortTest(): void {
  describe('EngineWorkerPort', () => {
    it('supportsEveryWorkerLifecycleSignalAndOperation', 0, () => {
      const port = new FakeEngineWorkerPort();
      let messages = 0;
      let errors = 0;
      let messageErrors = 0;
      let exitCode = -1;
      port.setMessageHandler((): void => { messages++; });
      port.setErrorHandler((): void => { errors++; });
      port.setMessageErrorHandler((): void => { messageErrors++; });
      port.setExitHandler((code: number): void => { exitCode = code; });

      const request = new RpcRequest();
      port.postMessage(request);
      port.emitMessage(request);
      port.emitError('worker failed');
      port.emitMessageError();
      port.emitExit(1);
      port.terminate();

      expect(port.postedCount()).assertEqual(1);
      expect(port.postedRequest(0) === request).assertTrue();
      expect(messages).assertEqual(1);
      expect(errors).assertEqual(1);
      expect(messageErrors).assertEqual(1);
      expect(exitCode).assertEqual(1);
      expect(port.terminationCount()).assertEqual(1);
    });
  });
}
