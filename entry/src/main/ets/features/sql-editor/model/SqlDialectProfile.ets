export class SqlDialectProfile {
  driverId: string = '';
  codeMirrorDialect: string = '';
  formatterLanguage: string = '';
  identifierOpen: string = '';
  identifierClose: string = '';
  defaultDelimiter: string = ';';
  supportsDelimiterCommand: boolean = false;
  keywordCase: string = 'upper';
}