import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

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
