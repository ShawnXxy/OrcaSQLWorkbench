import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';

export interface PrivateFileSystem {
  exists(path: string): boolean;
  statSize(path: string): number;
  readText(path: string): string;
  writeDurable(path: string, text: string): void;
  rename(from: string, to: string): void;
  list(directory: string): string[];
  mkdir(path: string): void;
  unlink(path: string): void;
}

export class HarmonyPrivateFileSystem implements PrivateFileSystem {
  exists(path: string): boolean {
    try {
      return fileIo.accessSync(path);
    } catch (error) {
      return false;
    }
  }

  statSize(path: string): number {
    return fileIo.statSync(path).size;
  }

  readText(path: string): string {
    return fileIo.readTextSync(path);
  }

  writeDurable(path: string, text: string): void {
    const file = fileIo.openSync(path,
      fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    try {
      const written = fileIo.writeSync(file.fd, text);
      if (written !== new util.TextEncoder().encodeInto(text).length) {
        throw new Error('Incomplete private file write.');
      }
      fileIo.fsyncSync(file.fd);
    } finally {
      fileIo.closeSync(file);
    }
  }

  rename(from: string, to: string): void {
    fileIo.renameSync(from, to);
  }

  list(directory: string): string[] {
    return fileIo.listFileSync(directory);
  }

  mkdir(path: string): void {
    fileIo.mkdirSync(path, true);
  }

  unlink(path: string): void {
    fileIo.unlinkSync(path);
  }
}