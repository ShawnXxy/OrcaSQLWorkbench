/**
 * Unified logger facade — the single entry point every module and thread uses.
 *
 * Each call composes one already-safe message string (no printf varargs) and is
 * fanned out to a registry of sinks: a HilogSink (always) and, once the app calls
 * `enableFileSink`, a rotating PII-free FileSink. Levels gate output cheaply.
 *
 * Privacy: never pass secrets (passwords/scrambles/RSA/salt). Wrap sensitive-but-
 * useful identifiers (host/user/schema/SQL) with `mask()` — a stable, non-
 * reversible token so two lines about the same value correlate without disclosure.
 *
 * Each JS context (UI thread, Worker) loads its own Logger instance with its own
 * level and file handle; hilog merges them and the per-thread files share a dir.
 */
import { LogLevel, LogSink } from './LogSink';
import { HilogSink } from './HilogSink';
import { FileSink } from './FileSink';
import BuildProfile from '../../../../../BuildProfile';

export class Logger {
  /** Gate — messages below this level are dropped before any sink.
   *  Build-aware default: DEBUG in debug builds, INFO in release. Override via setLevel(). */
  static level: LogLevel = BuildProfile.DEBUG ? LogLevel.DEBUG : LogLevel.INFO;

  /** Rotating-file budget (per thread). Override before `enableFileSink`. */
  static fileMaxBytes: number = 1024 * 1024; // 1 MiB
  static fileMaxFiles: number = 5;            // ~5 MiB/thread

  private static sinks: LogSink[] = [new HilogSink()];
  private static fileEnabled: boolean = false;

  static setLevel(level: LogLevel): void {
    Logger.level = level;
  }

  static addSink(sink: LogSink): void {
    Logger.sinks.push(sink);
  }

  /** Activate the rotating file sink (idempotent within a thread). */
  static enableFileSink(dir: string, baseName: string, level: LogLevel): void {
    if (Logger.fileEnabled) {
      return;
    }
    Logger.addSink(new FileSink(dir, baseName, level, Logger.fileMaxBytes, Logger.fileMaxFiles));
    Logger.fileEnabled = true;
  }

  static d(tag: string, message: string): void {
    Logger.emit(LogLevel.DEBUG, tag, message);
  }

  static i(tag: string, message: string): void {
    Logger.emit(LogLevel.INFO, tag, message);
  }

  static w(tag: string, message: string): void {
    Logger.emit(LogLevel.WARN, tag, message);
  }

  static e(tag: string, message: string): void {
    Logger.emit(LogLevel.ERROR, tag, message);
  }

  static f(tag: string, message: string): void {
    Logger.emit(LogLevel.FATAL, tag, message);
  }

  /** Stable, non-reversible token for a sensitive value (FNV-1a → `#xxxx`). */
  static mask(value: string): string {
    if (value.length === 0) {
      return '#empty';
    }
    let hash = 0x811c9dc5;
    for (let i = 0; i < value.length; i++) {
      hash = hash ^ value.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    let token = (hash >>> 0).toString(16);
    while (token.length < 4) {
      token = '0' + token;
    }
    return '#' + token.substring(0, 4);
  }

  static errorToken(error: Object): string {
    const message = error instanceof Error ? error.message : String(error);
    return Logger.mask(message);
  }

  private static emit(level: LogLevel, tag: string, message: string): void {
    if (level < Logger.level) {
      return;
    }
    const ts = Date.now();
    for (let i = 0; i < Logger.sinks.length; i++) {
      Logger.sinks[i].write(level, tag, message, ts);
    }
  }
}
