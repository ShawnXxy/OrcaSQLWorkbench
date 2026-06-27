/**
 * Logging primitives shared by every sink and module.
 *
 * `LogLevel` orders severity (DEBUG lowest → FATAL highest, OFF disables all).
 * `LOG_DOMAIN` is the single app-wide hilog service domain (replaces the IDE
 * template's `0x0000`). `LogTag` enumerates the `Orcas.*` subsystem tags so one
 * filter (`Orcas.*`) shows everything while a specific tag narrows the view.
 */

/** Severity ordering. A message is emitted only when its level >= Logger.level. */
export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARN = 2,
  ERROR = 3,
  FATAL = 4,
  OFF = 5
}

/** App-wide hilog service domain (0x0000–0xFFFF for third-party apps). */
export const LOG_DOMAIN: number = 0xF0C5;

/** A destination for log records. The Logger fans every gated call to each sink. */
export interface LogSink {
  write(level: LogLevel, tag: string, message: string, timestampMs: number): void;
}

/** Canonical `Orcas.*` subsystem tags. Use these instead of raw strings. */
export class LogTag {
  static readonly Ability: string = 'Orcas.Ability';
  static readonly App: string = 'Orcas.App';
  static readonly Store: string = 'Orcas.Store';
  static readonly Rpc: string = 'Orcas.Rpc';
  static readonly Worker: string = 'Orcas.Worker';
  static readonly Conn: string = 'Orcas.Conn';
  static readonly Auth: string = 'Orcas.Auth';
  static readonly Proto: string = 'Orcas.Proto';
  static readonly Net: string = 'Orcas.Net';
  static readonly Query: string = 'Orcas.Query';
}
