import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { MAX_RESULT_EXPORT_BYTES } from '../services/ResultExportModel';

export class ResultExportFileService {
  write(documentUri: string, text: string): number {
    const encoded = new util.TextEncoder().encodeInto(text);
    if (encoded.length > MAX_RESULT_EXPORT_BYTES) {
      throw new Error('Result export exceeds the 64 MiB file limit.');
    }
    const file = fileIo.openSync(documentUri,
      fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    try {
      const written = fileIo.writeSync(file.fd, encoded.buffer);
      if (written !== encoded.length) throw new Error('Result export could not be written completely.');
      fileIo.fsyncSync(file.fd);
      return written;
    } finally {
      fileIo.closeSync(file);
    }
  }
}