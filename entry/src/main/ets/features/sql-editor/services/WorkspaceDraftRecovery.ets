import { EditorWorkspaceLoadState, EditorWorkspaceStore } from '../data/EditorWorkspaceStore';
import { EditorTab } from '../model/EditorTab';
import { WorkspaceViewModel } from './WorkspaceViewModel';

export enum WorkspaceDraftRecoveryStatus {
  Ready = 'ready',
  RecoveryRequired = 'recoveryRequired',
  WorkspaceLimit = 'workspaceLimit'
}

export class WorkspaceDraftRecovery {
  private loaded: boolean = false;
  private capacityBlocked: boolean = false;
  private model: WorkspaceViewModel;
  private store: EditorWorkspaceStore;

  constructor(model: WorkspaceViewModel, store: EditorWorkspaceStore) {
    this.model = model;
    this.store = store;
  }

  get status(): WorkspaceDraftRecoveryStatus {
    if (!this.model.draftRecoveryPending) return WorkspaceDraftRecoveryStatus.Ready;
    return this.capacityBlocked ? WorkspaceDraftRecoveryStatus.WorkspaceLimit :
      WorkspaceDraftRecoveryStatus.RecoveryRequired;
  }

  appear(): void {
    if (this.loaded) return;
    if (!this.model.isInitialized) {
      this.retry();
      return;
    }
    const recovered = this.store.load();
    this.loaded = true;
    this.syncRecoverySources();
    this.model.draftRecoveryPending = this.model.draftRecoveryPending ||
      recovered.state === EditorWorkspaceLoadState.RecoveryRequired;
    if (!this.model.draftRecoveryPending) this.scheduleSave();
  }

  retry(): void {
    this.model.draftRecoveryPending = true;
    this.capacityBlocked = false;
    const recovered = this.store.load();
    this.loaded = true;
    const sourceIds = this.store.recoverySourceIds();
    if (sourceIds !== null) this.model.setRecoverySources(sourceIds);
    try {
      if (sourceIds !== null || !this.model.isInitialized) {
        this.model.mergeRecovered(recovered.snapshot, sourceIds !== null ? sourceIds : []);
      }
    } catch (error) {
      this.capacityBlocked = true;
      return;
    }
    this.model.draftRecoveryPending = recovered.state === EditorWorkspaceLoadState.RecoveryRequired;
  }

  closeTab(tabId: string, discardDirty: boolean,
    newFallback: (recoveryPaused: boolean) => EditorTab): EditorTab {
    this.syncRecoverySources();
    this.model.closeTab(tabId, discardDirty);
    if (this.model.activeTab() === null && this.model.draftRecoveryPending) {
      this.retry();
    }
    const active = this.model.activeTab();
    return active !== null ? active : this.model.openTab(newFallback(this.model.draftRecoveryPending));
  }

  scheduleSave(): boolean {
    if (!this.loaded || this.model.draftRecoveryPending) return false;
    const scheduled = this.store.scheduleSave(this.model.snapshot());
    this.syncRecoverySources();
    if (!scheduled) {
      this.model.draftRecoveryPending = true;
      this.capacityBlocked = false;
      return false;
    }
    return true;
  }

  flush(): boolean {
    const saved = this.loaded && !this.model.draftRecoveryPending && this.store.flush();
    this.syncRecoverySources();
    return saved;
  }

  private syncRecoverySources(): void {
    const ids = this.store.recoverySourceIds();
    if (ids !== null) this.model.setRecoverySources(ids);
  }
}
