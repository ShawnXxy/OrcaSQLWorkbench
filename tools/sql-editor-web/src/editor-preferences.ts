import { closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, historyKeymap, indentWithTab } from '@codemirror/commands';
import { defaultHighlightStyle, foldKeymap, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { lintKeymap } from '@codemirror/lint';
import { searchKeymap } from '@codemirror/search';
import { EditorState, Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { tags } from '@lezer/highlight';

export type EditorThemePreference = 'light' | 'dark';
export type TabKeyBehavior = 'indent' | 'focus';
export type EditorLanguage = 'zh-Hans' | 'en';

const darkHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: '#A9C7FF' },
  { tag: tags.comment, color: '#AEBBC7' },
  { tag: tags.string, color: '#97D7AB' },
  { tag: [tags.number, tags.bool], color: '#F2C18A' },
  { tag: tags.operator, color: '#63C5DA' },
  { tag: tags.typeName, color: '#E8CE87' },
  { tag: tags.punctuation, color: '#C7D3DE' }
]);

export function editorLabel(language: EditorLanguage): string {
  return language === 'zh-Hans' ? 'SQL 编辑器' : 'SQL editor';
}

export function editorLanguage(language: EditorLanguage): Extension {
  return [
    EditorState.phrases.of(language === 'zh-Hans' ? {
      Find: '查找',
      Replace: '替换',
      next: '下一个',
      previous: '上一个',
      all: '全部',
      'match case': '区分大小写',
      'by word': '全词匹配',
      regexp: '正则表达式',
      replace: '替换',
      'replace all': '全部替换',
      close: '关闭',
      'Go to line': '跳转到行',
      go: '跳转',
      'current match': '当前匹配',
      'on line': '所在行',
      'replaced match on line $': '已替换第 $ 行的匹配项',
      'replaced $ matches': '已替换 $ 个匹配项',
      'Fold line': '折叠行',
      'Unfold line': '展开行',
      'Folded lines': '已折叠行',
      'Unfolded lines': '已展开行',
      'folded code': '已折叠的代码',
      unfold: '展开',
      to: '至',
      Diagnostics: '诊断信息',
      'No diagnostics': '无诊断信息',
      Completions: '补全',
      'Control character': '控制字符'
    } : {}),
    EditorView.contentAttributes.of({
      'aria-label': editorLabel(language),
      'aria-describedby': 'editor-status',
      lang: language
    })
  ];
}

export function editorStatusText(language: EditorLanguage,
  state: 'ready' | 'active' | 'revealed' | 'formatted', tabId = ''): string {
  const chinese = language === 'zh-Hans';
  if (state === 'ready') return chinese ? 'MySQL 编辑器已就绪' : 'MySQL editor ready';
  if (state === 'active') return (chinese ? '当前标签页：' : 'Active tab: ') + tabId;
  if (state === 'revealed') return chinese ? '已定位消息对应的行' : 'Revealed lines for message';
  return chinese ? '已格式化当前 SQL 范围' : 'Formatted current SQL range';
}

export function editorKeymap(behavior: TabKeyBehavior): Extension {
  const bindings = [...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap,
    ...historyKeymap, ...foldKeymap, ...completionKeymap, ...lintKeymap];
  if (behavior === 'indent') bindings.push(indentWithTab);
  return keymap.of(bindings);
}

export function editorTheme(theme: EditorThemePreference): Extension {
  const dark = theme === 'dark';
  return [EditorView.theme({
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
  }, { dark }), syntaxHighlighting(dark ? darkHighlightStyle : defaultHighlightStyle,
    { fallback: true })];
}