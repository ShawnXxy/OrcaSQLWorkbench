import { closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, historyKeymap, indentWithTab } from '@codemirror/commands';
import { foldKeymap } from '@codemirror/language';
import { lintKeymap } from '@codemirror/lint';
import { searchKeymap } from '@codemirror/search';
import { EditorState, Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';

export type EditorThemePreference = 'light' | 'dark';
export type TabKeyBehavior = 'indent' | 'focus';

export function editorKeymap(behavior: TabKeyBehavior): Extension {
  const bindings = [...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap,
    ...historyKeymap, ...foldKeymap, ...completionKeymap, ...lintKeymap];
  if (behavior === 'indent') bindings.push(indentWithTab);
  return keymap.of(bindings);
}

export function editorReadOnly(readOnly: boolean): Extension {
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];
}

export function editorTheme(theme: EditorThemePreference): Extension {
  const dark = theme === 'dark';
  return EditorView.theme({
    '&': {
      fontSize: '13px',
      color: dark ? '#E8EDF2' : '#1F2D3D',
      backgroundColor: dark ? '#151D24' : '#FFFFFF'
    },
    '.cm-content': { lineHeight: '1.65', caretColor: dark ? '#63C5DA' : '#0A7EA4' },
    '.cm-gutters': {
      color: dark ? '#9AA8B6' : '#6B7A8D',
      backgroundColor: dark ? '#1B252E' : '#F7F9FB',
      borderRightColor: dark ? '#33414D' : '#D8DEE6'
    },
    '.cm-gutterElement': { paddingLeft: '8px', paddingRight: '8px' },
    '.cm-activeLine': { backgroundColor: dark ? '#202E38' : '#F3F8FB' },
    '.cm-activeLineGutter': { backgroundColor: dark ? '#263640' : '#EAF3F7' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
      backgroundColor: dark ? '#31536A !important' : '#CFE5EF !important'
    },
    '.cm-lintRange-hint': {
      backgroundImage: 'none !important',
      borderBottom: '1px dotted #6677cc',
      paddingBottom: '0'
    }
  }, { dark });
}