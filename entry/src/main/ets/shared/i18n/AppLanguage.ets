export enum AppLanguage {
  Chinese = 'zh-Hans',
  English = 'en'
}

export function decodeAppLanguage(value: string): AppLanguage {
  if (value === '' || value === AppLanguage.Chinese) return AppLanguage.Chinese;
  if (value === AppLanguage.English) return AppLanguage.English;
  throw new Error('Unsupported application language.');
}

export interface AppLanguagePort {
  read(): string;
  write(language: AppLanguage): void;
  apply(language: AppLanguage): void;
}

export class AppLanguageSettings {
  language: AppLanguage = AppLanguage.Chinese;
  ready: boolean = false;
  private port: AppLanguagePort;
  private recoveryPending: boolean = false;
  private persistenceRecoveryPending: boolean = false;

  constructor(port: AppLanguagePort) {
    this.port = port;
  }

  restore(): void {
    this.ready = false;
    if (this.recoveryPending) {
      this.completeRecovery();
      return;
    }
    const language = decodeAppLanguage(this.port.read());
    this.port.apply(language);
    this.language = language;
    this.ready = true;
  }

  select(language: AppLanguage): void {
    if (!this.ready) throw new Error('Application language must be recovered before changing it.');
    if (language !== AppLanguage.Chinese && language !== AppLanguage.English) {
      throw new Error('Unsupported application language.');
    }
    if (language === this.language) return;
    let persistenceAttempted = false;
    try {
      this.port.apply(language);
      persistenceAttempted = true;
      this.port.write(language);
    } catch (error) {
      this.ready = false;
      this.recoveryPending = true;
      this.persistenceRecoveryPending = persistenceAttempted;
      this.completeRecovery();
      throw error as Error;
    }
    this.language = language;
  }

  private completeRecovery(): void {
    // A cached preference may still contain the failed choice; recover the last confirmed language.
    try {
      if (this.persistenceRecoveryPending) {
        this.port.write(this.language);
        this.persistenceRecoveryPending = false;
      }
    } finally {
      this.port.apply(this.language);
    }
    this.recoveryPending = false;
    this.ready = true;
  }
}
