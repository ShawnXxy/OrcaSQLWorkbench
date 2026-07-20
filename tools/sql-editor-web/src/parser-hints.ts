import { syntaxTree } from '@codemirror/language';
import type { Diagnostic } from '@codemirror/lint';
import type { EditorState } from '@codemirror/state';

const MAX_PARSER_HINTS = 100;

export function parserHintDiagnostics(state: EditorState): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const seen = new Set<string>();
  syntaxTree(state).iterate({
    enter(node): boolean | void {
      if (!node.type.isError || diagnostics.length >= MAX_PARSER_HINTS) return;
      let from = node.from;
      let to = node.to;
      if (from === to) {
        if (to < state.doc.length) to++;
        else if (from > 0) from--;
      }
      const key = from + ':' + to;
      if (seen.has(key)) return false;
      seen.add(key);
      diagnostics.push({
        from,
        to,
        severity: 'hint',
        source: 'Parser hint',
        message: 'SQL may be incomplete or unsupported by the editor parser.'
      });
      return false;
    }
  });
  return diagnostics;
}

export function parserHintDiagnosticsFromView(view: { state: EditorState }): Diagnostic[] {
  return parserHintDiagnostics(view.state);
}