import { pasteboard } from '@kit.BasicServicesKit';

export class ClipboardService {
  static copyText(text: string): Promise<void> {
    if (text.length === 0) return Promise.resolve();
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    return pasteboard.getSystemPasteboard().setData(data);
  }
}