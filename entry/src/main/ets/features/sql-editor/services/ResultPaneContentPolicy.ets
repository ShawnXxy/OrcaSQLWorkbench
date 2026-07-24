export enum ResultPaneContentMode {
  Results = 'results',
  Messages = 'messages',
  History = 'history',
  Pressure = 'pressure'
}

export function resultPaneContentMode(retentionBlocked: boolean,
  selectedPane: string): ResultPaneContentMode {
  if (retentionBlocked) return ResultPaneContentMode.Pressure;
  if (selectedPane === ResultPaneContentMode.Messages) return ResultPaneContentMode.Messages;
  if (selectedPane === ResultPaneContentMode.History) return ResultPaneContentMode.History;
  return ResultPaneContentMode.Results;
}