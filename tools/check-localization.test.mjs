import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Script } from 'node:vm';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resourceRoot = path.join(root, 'entry', 'src', 'main', 'resources');

function catalog(locale) {
  const entries = JSON.parse(readFileSync(path.join(resourceRoot, locale, 'element', 'string.json'), 'utf8')).string;
  const values = new Map();
  for (const { name, value } of entries) {
    assert.match(name, /^[A-Za-z][A-Za-z0-9_]*$/);
    assert.equal(typeof value, 'string', name);
    assert.ok(value.trim().length > 0, name);
    assert.ok(!values.has(name), `Duplicate resource: ${locale}/${name}`);
    values.set(name, value);
  }
  return values;
}

function sources(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(folder, entry.name);
    return entry.isDirectory() ? sources(file) : file.endsWith('.ets') ? [file] : [];
  });
}

function placeholders(value) {
  return Array.from(value.matchAll(/%(?:\d+\$)?[sdf]/g), match => match[0]).sort();
}

test('Chinese is the base catalog and both supported locales have matching keys and placeholders', () => {
  const base = catalog('base');
  const chinese = catalog('zh_Hans');
  const english = catalog('en');
  assert.deepEqual(base, chinese);
  assert.deepEqual([...base.keys()].sort(), [...english.keys()].sort());
  assert.equal(base.get('settings'), '设置');
  assert.equal(english.get('settings'), 'Settings');
  for (const [name, value] of base) {
    assert.deepEqual(placeholders(value), placeholders(english.get(name)), name);
  }
});

test('every literal application string reference has a resource definition', () => {
  const names = new Set(catalog('base').keys());
  const appScope = JSON.parse(readFileSync(path.join(root, 'AppScope', 'resources', 'base', 'element', 'string.json'), 'utf8'));
  for (const item of appScope.string) names.add(item.name);
  for (const file of sources(path.join(root, 'entry', 'src', 'main', 'ets'))) {
    const text = readFileSync(file, 'utf8');
    for (const [, name] of text.matchAll(/\$r\('app\.string\.([^']+)'/g)) {
      assert.ok(names.has(name), `${path.relative(root, file)}: missing ${name}`);
    }
  }
});

test('language selection is independent of editor visibility and reaches the application service', () => {
  const dialog = readFileSync(path.join(root, 'entry', 'src', 'main', 'ets', 'features',
    'sql-editor', 'dialog', 'PreferencesDialog.ets'), 'utf8');
  const languageSelect = dialog.slice(dialog.indexOf("value: '简体中文'"),
    dialog.indexOf('if (this.languageFailed)'));
  assert.ok(languageSelect.includes('.enabled(this.languageReady)'));
  assert.ok(!languageSelect.includes('context.visible'));
  assert.ok(languageSelect.includes('this.onLanguageSelected(AppLanguage.Chinese)'));
  assert.ok(languageSelect.includes('this.onLanguageSelected(AppLanguage.English)'));
  const ability = readFileSync(path.join(root, 'entry', 'src', 'main', 'ets', 'app',
    'ability', 'EntryAbility.ets'), 'utf8');
  assert.ok(ability.includes('AppLanguageService.initialize(this.context)'));
  assert.ok(ability.indexOf('AppLanguageService.initialize(this.context)') < ability.indexOf('windowStage.loadContent'));
});

test('query tab status descriptions resolve every marker in the selected language', () => {
  const descriptions = [
    ['query_tab_status_opening', 'opening session', '正在打开会话'],
    ['query_tab_status_running', 'query running', '查询正在运行'],
    ['query_tab_status_cancelling', 'query cancelling', '正在取消查询'],
    ['query_tab_status_succeeded', 'last query succeeded', '上次查询成功'],
    ['query_tab_status_failed', 'last query failed', '上次查询失败'],
    ['query_tab_status_cancelled', 'last query cancelled', '上次查询已取消'],
    ['query_tab_status_timed_out', 'last query timed out', '上次查询已超时'],
    ['query_tab_status_unknown', 'last query outcome unknown', '上次查询结果未知'],
    ['query_tab_status_interrupted', 'last script interrupted', '上次脚本已中断']
  ];
  const chinese = catalog('zh_Hans');
  const english = catalog('en');
  for (const [name, en, zh] of descriptions) {
    assert.equal(english.get(name), en, name);
    assert.equal(chinese.get(name), zh, name);
  }
  const workspace = readFileSync(path.join(root, 'entry', 'src', 'main', 'ets', 'features',
    'sql-editor', 'components', 'SqlWorkspace.ets'), 'utf8');
  assert.match(workspace,
    /const status = localizedText\(this\.appLanguage,\s*queryTabStatusDescription\(this\.tabStatusMarker\(tab\)\)\)/);
});

test('metric rate-state labels cover the complete enum and both locale catalogs', () => {
  const definitions = [
    ['Initial', 'rateInitial', 'metrics_rate_initial', 'initial', '首次采样'],
    ['Available', 'rateAvailable', 'metrics_rate_available', 'available', '可用'],
    ['CounterDecreased', 'rateCounterDecreased', 'metrics_rate_counter_decreased',
      'counter-decreased', '计数器下降'],
    ['InvalidInterval', 'rateInvalidInterval', 'metrics_rate_invalid_interval',
      'invalid-interval', '采样间隔无效'],
    ['NonFinite', 'rateNonFinite', 'metrics_rate_non_finite', 'non-finite', '非有限值']
  ];
  const state = readFileSync(path.join(root, 'entry', 'src', 'main', 'ets', 'features',
    'server-metrics', 'model', 'ServerMetricsState.ets'), 'utf8');
  const enumBody = state.match(/export enum MetricCounterRateState \{([^}]+)\}/)?.[1];
  assert.ok(enumBody);
  assert.deepEqual([...enumBody.matchAll(/(\w+)\s*=\s*'([^']+)'/g)].map(([, name, value]) => [name, value]),
    definitions.map(([name, , , value]) => [name, value]));
  const pane = readFileSync(path.join(root, 'entry', 'src', 'main', 'ets', 'features',
    'server-metrics', 'components', 'ServerMetricsPane.ets'), 'utf8');
  const chinese = catalog('zh_Hans');
  const english = catalog('en');
  for (const [, field, resource, en, zh] of definitions) {
    assert.equal(english.get(resource), en, resource);
    assert.equal(chinese.get(resource), zh, resource);
    assert.ok(pane.includes(`labels.${field} = this.text($r('app.string.${resource}'));`), field);
  }
});

test('workspace descriptions follow both pane-selection states without changing their actions', () => {
  const workspace = readFileSync(path.join(root, 'entry', 'src', 'main', 'ets', 'features',
    'sql-editor', 'components', 'SqlWorkspace.ets'), 'utf8');
  const expressions = [...workspace.matchAll(/\.accessibilityDescription\(([\s\S]*?)\)\s*\r?\n/g)]
    .map(([, expression]) => new Script(`(${expression})`));
  assert.equal(expressions.length, 3);
  const descriptions = [
    ['activate_query_tab', 'Activate query tab', '激活查询标签页'],
    ['selected_pane', 'Selected pane', '已选中的面板'],
    ['show_editor_pane', 'Show editor pane', '显示编辑器面板'],
    ['show_results_pane', 'Show results pane', '显示结果面板']
  ];
  for (const locale of ['base', 'zh_Hans', 'en']) {
    const values = catalog(locale);
    for (const [resource, en, zh] of descriptions) {
      assert.equal(values.get(resource), locale === 'en' ? en : zh, resource);
    }
    for (const resultsActive of [false, true]) {
      const expected = ['activate_query_tab',
        resultsActive ? 'show_editor_pane' : 'selected_pane',
        resultsActive ? 'selected_pane' : 'show_results_pane'];
      for (let index = 0; index < expressions.length; index++) {
        const resource = expressions[index].runInNewContext({
          narrowResultsActive: () => resultsActive,
          $r: name => ({ name: name.replace('app.string.', '') })
        }, { timeout: 1000 });
        assert.equal(resource.name, expected[index]);
        assert.equal(typeof values.get(resource.name), 'string');
      }
    }
  }
  assert.ok(workspace.includes('.enabled(this.hasLowerPaneContent())'));
  assert.ok(workspace.includes(".onClick((): void => this.setNarrowPrimaryPane('editor'))"));
  assert.ok(workspace.includes(".onClick((): void => this.setNarrowPrimaryPane('results'))"));
});
