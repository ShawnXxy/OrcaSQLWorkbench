import { describe, it, expect } from '@ohos/hypium';
import { ColumnDef, DbValueKind } from '@arkdb/mysql';
import { ResultSetState } from '../../../main/ets/features/sql-editor/model/QueryExecution';
import { buildResultView, cellRangeContains, createCellRange, formatSqlValue,
  formatSqlValuePreview, moveResultCell, nextSortDirection, resizedResultColumnWidth,
  resultCellsToTsv, resultGridWidth, ResultSortDirection, ResultViewOptions, resultRowsToTsv } from
  '../../../main/ets/features/sql-editor/services/ResultGridModel';

export default function resultGridModelTest() {
  describe('ResultGridModel', () => {
    it('filtersDisplayedValuesAndRestoresServerOrder', 0, () => {
      const result = fixtureResult();
      const options = new ResultViewOptions();
      options.filterText = 'north';
      let rows = buildResultView(result, options);
      expect(rows.length).assertEqual(1);
      expect(rows[0].resultSetId).assertEqual('result');
      expect(rows[0].sourceIndex).assertEqual(1);

      options.filterText = '';
      options.sortColumn = 0;
      options.sortDirection = ResultSortDirection.Ascending;
      rows = buildResultView(result, options);
      expect(rows[0].sourceIndex).assertEqual(1);
      expect(rows[1].sourceIndex).assertEqual(2);
      expect(rows[2].sourceIndex).assertEqual(0);

      options.sortDirection = ResultSortDirection.None;
      rows = buildResultView(result, options);
      expect(rows[0].sourceIndex).assertEqual(0);
      expect(rows[1].sourceIndex).assertEqual(1);
      expect(rows[2].sourceIndex).assertEqual(2);
    });

    it('sortsDecimalTextWithoutPrecisionLossAndKeepsNullLast', 0, () => {
      const result = fixtureResult();
      const options = new ResultViewOptions();
      options.sortColumn = 2;
      options.sortDirection = ResultSortDirection.Ascending;
      const rows = buildResultView(result, options);
      expect(rows[0].values[2] === null).assertTrue();
      expect(rows[1].values[2] as string).assertEqual('2.05');
      expect(rows[2].values[2] as string).assertEqual('9007199254740993.01');
      options.sortDirection = ResultSortDirection.Descending;
      const descending = buildResultView(result, options);
      expect(descending[0].values[2] as string).assertEqual('9007199254740993.01');
      expect(descending[2].values[2] === null).assertTrue();
    });

    it('cyclesSortDirectionsAndQuotesTsvFields', 0, () => {
      expect(nextSortDirection(-1, 0, ResultSortDirection.None)).assertEqual(ResultSortDirection.Ascending);
      expect(nextSortDirection(0, 0, ResultSortDirection.Ascending)).assertEqual(ResultSortDirection.Descending);
      expect(nextSortDirection(0, 0, ResultSortDirection.Descending)).assertEqual(ResultSortDirection.None);
      const result = fixtureResult();
      const rows = buildResultView(result, new ResultViewOptions()).slice(0, 1);
      const tsv = resultRowsToTsv(result, rows);
      expect(tsv).assertContain('id\tname\ttotal');
      expect(tsv).assertContain('"Line 1\nLine 2"');
      expect(tsv).assertContain('NULL');
    });

    it('neutralizesSpreadsheetFormulasOnlyForTextValues', 0, () => {
      const result = fixtureResult();
      result.rows = [[-1n, '=HYPERLINK("https://example.invalid")', '-2']];
      const tsv = resultRowsToTsv(result, buildResultView(result, new ResultViewOptions()));
      expect(tsv).assertContain('-1');
      expect(tsv).assertContain("'=HYPERLINK");
      expect(tsv).assertContain("'-2");
    });

    it('boundsGridPreviewsWithoutChangingExactValues', 0, () => {
      const text = 'abcdefghijklmnopqrstuvwxyz';
      expect(formatSqlValuePreview(text, 8)).assertEqual('abcdefgh…');
      expect(formatSqlValue(text)).assertEqual(text);

      const binary = new Uint8Array([0, 1, 2, 3, 4, 5]);
      expect(formatSqlValuePreview(binary, 4)).assertEqual('6 bytes · 00 01 02 03 …');
      expect(formatSqlValue(binary)).assertEqual('6 bytes · 00 01 02 03 04 05');
      expect(formatSqlValue(true)).assertEqual('true');
      expect(formatSqlValue(false)).assertEqual('false');
      expect(formatSqlValuePreview(true, 8)).assertEqual('true');
    });

    it('sortsBooleanColumnValuesDeterministically', 0, () => {
      const result = new ResultSetState();
      result.resultSetId = 'pg-bool';
      const active = new ColumnDef();
      active.name = 'active';
      active.valueKind = DbValueKind.Boolean;
      result.columns = [active];
      result.rows = [[true], [null], [false]];
      const options = new ResultViewOptions();
      options.sortColumn = 0;
      options.sortDirection = ResultSortDirection.Ascending;
      const asc = buildResultView(result, options);
      expect(asc[0].values[0] === null).assertTrue();
      expect(asc[1].values[0] as boolean).assertFalse();
      expect(asc[2].values[0] as boolean).assertTrue();
    });

    it('normalizesRectanglesAndCopiesOnlySelectedCells', 0, () => {
      const result = fixtureResult();
      const rows = buildResultView(result, new ResultViewOptions());
      const range = createCellRange(2, 2, 1, 1);

      expect(range.startRow).assertEqual(1);
      expect(range.endRow).assertEqual(2);
      expect(range.startColumn).assertEqual(1);
      expect(range.endColumn).assertEqual(2);
      expect(cellRangeContains(range, 1, 2)).assertTrue();
      expect(cellRangeContains(range, 0, 2)).assertFalse();
      expect(resultCellsToTsv(result, rows, range)).assertEqual(
        'name\ttotal\r\nNorthwind\t9007199254740993.01\r\nAtlas\t2.05');
    });

    it('clampsColumnResizeAndComputesStableGridWidth', 0, () => {
      expect(resizedResultColumnWidth(150, -500)).assertEqual(80);
      expect(resizedResultColumnWidth(150, 500)).assertEqual(480);
      expect(resizedResultColumnWidth(150, 25)).assertEqual(175);
      expect(resultGridWidth([120, 180, 90])).assertEqual(440);
    });

    it('clampsKeyboardCellMovementToVisibleGridBounds', 0, () => {
      let position = moveResultCell(1, 1, 3, 4, -1, 2);
      expect(position.row).assertEqual(0);
      expect(position.column).assertEqual(3);
      position = moveResultCell(position.row, position.column, 3, 4, -1, 1);
      expect(position.row).assertEqual(0);
      expect(position.column).assertEqual(3);
      position = moveResultCell(position.row, position.column, 3, 4, 20, -20);
      expect(position.row).assertEqual(2);
      expect(position.column).assertEqual(0);
      expectRejected((): void => { moveResultCell(0, 0, 0, 4, 1, 0); });
    });
  });
}

function fixtureResult(): ResultSetState {
  const id = new ColumnDef();
  id.name = 'id';
  id.valueKind = DbValueKind.BigInteger;
  const name = new ColumnDef();
  name.name = 'name';
  name.valueKind = DbValueKind.Text;
  const total = new ColumnDef();
  total.name = 'total';
  total.valueKind = DbValueKind.Decimal;
  const result = new ResultSetState();
  result.resultSetId = 'result';
  result.columns = [id, name, total];
  result.rows = [
    [3n, 'Line 1\nLine 2', null],
    [1n, 'Northwind', '9007199254740993.01'],
    [2n, 'Atlas', '2.05']
  ];
  return result;
}

function expectRejected(operation: () => void): void {
  let rejected = false;
  try {
    operation();
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}