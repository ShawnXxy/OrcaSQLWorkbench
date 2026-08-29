import { describe, expect, it } from '@ohos/hypium';
import { invokeConnectionSave } from '../../main/ets/features/connections/dialog/ConnectionDialog';

export default function connectionDialogTest(): void {
  describe('ConnectionDialog', () => {
    it('convertsSynchronousSaveThrowsIntoPromiseRejections', 0, async () => {
      let rejected = false;

      try {
        await invokeConnectionSave((): Promise<void> => {
          throw new Error('synchronous save failure');
        });
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
    });

    it('preservesAsynchronousSaveRejections', 0, async () => {
      let rejected = false;

      try {
        await invokeConnectionSave(
          (): Promise<void> => Promise.reject(new Error('asynchronous save failure'))
        );
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
    });
  });
}
