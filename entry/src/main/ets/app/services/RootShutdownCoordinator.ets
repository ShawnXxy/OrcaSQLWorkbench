export interface RootShutdownPort {
  disposeMetrics(): Promise<void>;
  shutdownWorker(): Promise<void>;
  reportDiagnostic(diagnostic: string): void;
}

export class RootShutdownCoordinator {
  private shutdownPromise: Promise<void> | null = null;

  shutdown(port: RootShutdownPort): Promise<void> {
    if (this.shutdownPromise !== null) return this.shutdownPromise;
    const shutdown = port.disposeMetrics().then(
      (): Promise<void> => port.shutdownWorker(),
      (error: Object): Promise<void> => {
        port.reportDiagnostic('Server metrics close failed');
        return port.shutdownWorker();
      }
    );
    this.shutdownPromise = shutdown;
    return shutdown;
  }
}
