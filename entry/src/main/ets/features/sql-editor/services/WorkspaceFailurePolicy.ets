export enum EditorFailureKind {
  None = 'none',
  Load = 'load',
  Render = 'render',
  Bridge = 'bridge',
  Unresponsive = 'unresponsive'
}

export function editorFailureMessage(kind: EditorFailureKind): string {
  if (kind === EditorFailureKind.None) return '';
  if (kind === EditorFailureKind.Load) return 'Editor files could not be loaded.';
  if (kind === EditorFailureKind.Render) return 'Editor rendering stopped.';
  if (kind === EditorFailureKind.Bridge) return 'Editor communication failed.';
  return 'Editor is not responding.';
}