import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const etsRoot = path.join(root, 'entry', 'src', 'main', 'ets');
const colorMode = Object.freeze({
  COLOR_MODE_NOT_SET: -1, COLOR_MODE_DARK: 0, COLOR_MODE_LIGHT: 1
});

function loadEts(relativePath, symbols, context = {}) {
  const source = readFileSync(path.join(etsRoot, relativePath), 'utf8')
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export default /gm, '')
    .replace(/^export /gm, '');
  const javascript = stripTypeScriptTypes(source, { mode: 'transform' });
  return new Script(`${javascript}\n;({ ${symbols.join(', ')} })`)
    .runInNewContext(context, { timeout: 1000 });
}

function colorCatalog(mode) {
  const resource = path.join(root, 'entry', 'src', 'main', 'resources',
    mode === 'dark' ? 'dark' : 'base', 'element', 'color.json');
  return new Map(JSON.parse(readFileSync(resource, 'utf8')).color
    .map(entry => [entry.name, entry.value]));
}

function palette(mode) {
  const catalog = colorCatalog(mode);
  return loadEts(path.join('shared', 'theme', 'Tokens.ets'), ['AppColors'], {
    $r(name) {
      assert.ok(name.startsWith('app.color.'), name);
      const value = catalog.get(name.slice('app.color.'.length));
      assert.equal(typeof value, 'string', `${mode}: ${name}`);
      return value;
    }
  }).AppColors;
}

function luminance(hex) {
  const channels = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrastRatio(foreground, background) {
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

test('shared tokens retain resource identities with matching light and dark catalogs', () => {
  const { AppColors } = loadEts(path.join('shared', 'theme', 'Tokens.ets'), ['AppColors'], {
    $r: name => Object.freeze({ name })
  });
  const light = colorCatalog('light');
  const dark = colorCatalog('dark');
  assert.deepEqual([...light.keys()].sort(), [...dark.keys()].sort());
  for (const [token, resource] of Object.entries(AppColors)) {
    assert.equal(typeof resource, 'object', token);
    const name = resource.name.replace('app.color.', '');
    assert.match(light.get(name), /^#[\dA-F]{6}$/i, `${token}: light`);
    assert.match(dark.get(name), /^#[\dA-F]{6}$/i, `${token}: dark`);
  }
});

test('native panel, text, selection, and status colors follow the system resource mode', () => {
  const light = palette('light');
  const dark = palette('dark');
  assert.equal(light.panel.toUpperCase(), '#FFFFFF');
  for (const token of ['panel', 'panel2', 'bg', 'bgTop', 'border', 'text', 'muted',
    'select', 'ok', 'okBg', 'warn', 'warnBg', 'err', 'errBg']) {
    assert.notEqual(dark[token], light[token], `${token} must adapt in dark mode`);
  }
});

test('dark native text and status foregrounds meet the documented 5:1 floor', () => {
  const dark = palette('dark');
  for (const [foreground, background] of [
    ['text', 'panel'], ['text', 'panel2'], ['text', 'bg'],
    ['muted', 'panel'], ['muted', 'panel2'], ['muted', 'select'],
    ['heading', 'panel'], ['heading', 'bg'], ['ok', 'okBg'], ['warn', 'warnBg'],
    ['err', 'errBg'], ['info', 'infoBg'],
    ['titleText', 'ocean'], ['titleMuted', 'ocean'], ['menuText', 'ocean2']
  ]) {
    const ratio = contrastRatio(dark[foreground], dark[background]);
    assert.ok(ratio >= 5, `${foreground}/${background}: ${ratio.toFixed(2)}:1`);
  }
});

for (const mode of ['light', 'dark']) {
  const minimum = mode === 'dark' ? 5 : 4.5;
  for (const background of ['accent', 'ok', 'warn', 'err']) {
    test(`${mode} native ${background} actions meet ${minimum}:1 text contrast`, () => {
      const colors = palette(mode);
      const ratio = contrastRatio(colors.onAccent, colors[background]);
      assert.ok(ratio >= minimum, `${mode} onAccent/${background}: ${ratio.toFixed(2)}:1`);
    });
  }
}

test('light semantic colors remain readable as status text on their tinted surfaces', () => {
  const light = palette('light');
  for (const [foreground, background] of [['ok', 'okBg'], ['warn', 'warnBg'], ['err', 'errBg']]) {
    const ratio = contrastRatio(light[foreground], light[background]);
    assert.ok(ratio >= 4.5, `${foreground}/${background}: ${ratio.toFixed(2)}:1`);
  }
});

function themeHarness(storage = new Map()) {
  const theme = loadEts(path.join('shared', 'theme', 'SystemTheme.ets'),
    ['updateSystemColorMode', 'resolvedEditorTheme'], {
      ConfigurationConstant: { ColorMode: colorMode },
      AppStorage: {
        get: name => storage.get(name),
        setOrCreate: (name, value) => storage.set(name, value)
      }
    });
  return { ...theme, storage };
}

function abilityHarness(mode, debug = true) {
  const { storage, updateSystemColorMode } = themeHarness();
  const selectedModes = [];
  const logLevels = [];
  const { EntryAbility } = loadEts(path.join('app', 'ability', 'EntryAbility.ets'),
    ['EntryAbility'], {
      UIAbility: class {},
      BuildProfile: { DEBUG: debug },
      LogLevel: { DEBUG: 0, INFO: 1 },
      ConfigurationConstant: { ColorMode: colorMode },
      updateSystemColorMode,
      AppLanguageService: { initialize() {} },
      Logger: { setLevel(level) { logLevels.push(level); }, enableFileSink() {}, i() {}, w() {}, e() {} },
      AppLogTag: { Ability: 'ability' }
    });
  const ability = new EntryAbility();
  ability.context = {
    filesDir: 'test-files', config: { colorMode: mode },
    getApplicationContext: () => ({
      setColorMode: value => selectedModes.push(value)
    })
  };
  return { ability, storage, selectedModes, logLevels };
}

test('app startup selects logging from the app build rather than the release HAR default', () => {
  for (const debug of [true, false]) {
    const { ability, logLevels } = abilityHarness(colorMode.COLOR_MODE_LIGHT, debug);
    ability.onCreate({}, {});
    assert.deepEqual(logLevels, [debug ? 0 : 1]);
  }
});

test('cold start follows the system and publishes its dark or light mode before loading UI', () => {
  for (const mode of [colorMode.COLOR_MODE_DARK, colorMode.COLOR_MODE_LIGHT]) {
    const { ability, storage, selectedModes } = abilityHarness(mode);
    ability.onCreate({}, {});
    assert.deepEqual(selectedModes, [colorMode.COLOR_MODE_NOT_SET]);
    assert.equal(storage.get('currentColorMode'), mode);
  }
});

test('running configuration changes publish the mode without rebuilding the workspace', () => {
  const { ability, storage } = abilityHarness(colorMode.COLOR_MODE_LIGHT);
  ability.onCreate({}, {});
  assert.equal(typeof ability.onConfigurationUpdate, 'function');
  for (const mode of [colorMode.COLOR_MODE_DARK, colorMode.COLOR_MODE_LIGHT]) {
    ability.onConfigurationUpdate({ colorMode: mode });
    assert.equal(storage.get('currentColorMode'), mode);
  }
});

test('partial configuration updates do not erase color mode and foreground refresh catches up', () => {
  const { ability, storage } = abilityHarness(colorMode.COLOR_MODE_DARK);
  ability.onCreate({}, {});
  for (const config of [{ language: 'en' }, { colorMode: undefined },
    { colorMode: colorMode.COLOR_MODE_NOT_SET }]) {
    ability.onConfigurationUpdate(config);
    assert.equal(storage.get('currentColorMode'), colorMode.COLOR_MODE_DARK);
  }
  ability.context.config.colorMode = colorMode.COLOR_MODE_LIGHT;
  ability.onForeground();
  assert.equal(storage.get('currentColorMode'), colorMode.COLOR_MODE_LIGHT);
});

test('the final cold-start configuration is published before the window loads content', () => {
  const { ability, storage } = abilityHarness(colorMode.COLOR_MODE_LIGHT);
  ability.onCreate({}, {});
  ability.context.config.colorMode = colorMode.COLOR_MODE_DARK;
  let loaded = false;
  ability.onWindowStageCreate({
    loadContent(page, callback) {
      assert.equal(page, 'app/pages/Index');
      assert.equal(storage.get('currentColorMode'), colorMode.COLOR_MODE_DARK);
      loaded = true;
      callback({ code: 0 });
    }
  });
  assert.equal(loaded, true);
});

function settingsModule() {
  return loadEts(path.join('features', 'sql-editor', 'model',
    'SqlEditorSettings.ets'), ['SqlEditorSettings', 'encodeSqlEditorSettings',
    'decodeSqlEditorSettings', 'EDITOR_THEME_VALUES', 'editorThemeOptionIndex'], {
      DEFAULT_HISTORY_MAX_AGE_MS: 30 * 24 * 60 * 60 * 1000,
      DEFAULT_HISTORY_MAX_BYTES: 5 * 1024 * 1024,
      DEFAULT_HISTORY_MAX_ENTRIES: 500
    });
}

test('new editor settings follow the system instead of forcing a light editor', () => {
  const { SqlEditorSettings } = settingsModule();
  assert.equal(new SqlEditorSettings().editorTheme, 'system');
});

test('all theme choices persist while legacy explicit choices and other settings survive migration', () => {
  const { SqlEditorSettings, decodeSqlEditorSettings, encodeSqlEditorSettings,
    EDITOR_THEME_VALUES, editorThemeOptionIndex } = settingsModule();
  assert.deepEqual(Array.from(EDITOR_THEME_VALUES), ['system', 'light', 'dark']);
  for (const theme of EDITOR_THEME_VALUES) {
    const settings = new SqlEditorSettings();
    settings.editorTheme = theme;
    const restored = decodeSqlEditorSettings(encodeSqlEditorSettings(settings));
    assert.equal(restored.editorTheme, theme);
    assert.equal(EDITOR_THEME_VALUES[editorThemeOptionIndex(theme)], theme);
  }
  for (const version of [6, 7]) {
    for (const theme of ['light', 'dark']) {
      const settings = new SqlEditorSettings();
      settings.version = version;
      settings.editorTheme = theme;
      settings.keywordCase = 'lower';
      settings.historyEnabled = false;
      settings.lowerPaneHeight = 360;
      settings.narrowPrimaryPane = 'results';
      settings.tabKeyBehavior = 'focus';
      settings.paneOrientation = 'below';
      const restored = decodeSqlEditorSettings(JSON.stringify(settings));
      assert.equal(restored.version, 8);
      assert.equal(restored.editorTheme, theme);
      for (const field of ['keywordCase', 'historyEnabled', 'lowerPaneHeight',
        'narrowPrimaryPane', 'tabKeyBehavior', 'paneOrientation']) {
        assert.equal(restored[field], settings[field], `${version}: ${field}`);
      }
      settings.editorTheme = 'system';
      assert.throws(() => decodeSqlEditorSettings(JSON.stringify(settings)), /settings/);
    }
  }
  for (const version of [1, 2, 3, 4, 5]) {
    const settings = new SqlEditorSettings();
    settings.version = version;
    assert.equal(decodeSqlEditorSettings(JSON.stringify(settings)).editorTheme, 'system');
  }
  assert.throws(() => editorThemeOptionIndex('neon'), /theme/);
});

function hostMethod(name, context) {
  const source = readFileSync(path.join(etsRoot, 'features', 'sql-editor', 'components',
    'CodeEditorHost.ets'), 'utf8');
  const body = source.match(new RegExp(`  (?:private )?${name}\\(\\): void \\{([\\s\\S]*?)\\n  \\}`))?.[1];
  assert.ok(body, name);
  const javascript = stripTypeScriptTypes(`function ${name}() {${body}}`, { mode: 'transform' });
  return new Script(`${javascript}\n;${name}`).runInNewContext(context, { timeout: 1000 });
}

test('the mounted Web host follows system changes without persisting or reloading editor state', () => {
  const { resolvedEditorTheme } = themeHarness();
  const { themeCommand } = loadEts(path.join('features', 'sql-editor', 'model',
    'EditorBridgeMessages.ets'), ['themeCommand']);
  const context = {
    resolvedEditorTheme, themeCommand,
    getContext: () => ({ eventHub: { on() {} } })
  };
  const commands = [];
  const document = Object.freeze({ text: 'SELECT 1; -- unsaved', dirty: true, version: 5 });
  const target = {
    editorTheme: 'system', currentColorMode: colorMode.COLOR_MODE_DARK,
    resolvedTheme: 'light', pageReady: false, contextSequence: 0,
    tabId: 'active', documentVersion: 5, document,
    sendCommand: command => commands.push(command)
  };
  target.sendThemePreference = hostMethod('sendThemePreference', context);
  target.onThemeChanged = hostMethod('onThemeChanged', context);
  const onSystemChange = hostMethod('onSystemColorModeChanged', context);
  hostMethod('aboutToAppear', context).call(target);
  assert.equal(target.resolvedTheme, 'dark');
  assert.equal(commands.length, 0);
  target.pageReady = true;
  target.sendThemePreference();
  for (const mode of [colorMode.COLOR_MODE_LIGHT, colorMode.COLOR_MODE_DARK]) {
    target.currentColorMode = mode;
    onSystemChange.call(target);
  }
  assert.deepEqual(commands.map(command => command.payload.theme), ['dark', 'light', 'dark']);
  for (const command of commands) {
    assert.equal(command.command, 'setTheme');
    assert.equal(command.tabId, 'active');
    assert.equal(command.documentVersion, 5);
  }
  assert.equal(target.editorTheme, 'system');
  assert.equal(target.document, document);
  assert.equal(target.documentVersion, 5);
  for (const explicit of ['light', 'dark']) {
    target.editorTheme = explicit;
    target.onThemeChanged();
    const count = commands.length;
    for (const mode of [colorMode.COLOR_MODE_LIGHT, colorMode.COLOR_MODE_DARK]) {
      target.currentColorMode = mode;
      onSystemChange.call(target);
      assert.equal(target.resolvedTheme, explicit);
      assert.equal(commands.length, count);
    }
  }
  const source = readFileSync(path.join(etsRoot, 'features', 'sql-editor', 'components',
    'CodeEditorHost.ets'), 'utf8');
  assert.match(source, /@StorageProp\('currentColorMode'\) @Watch\('onSystemColorModeChanged'\)/);
  assert.match(source, /\.darkMode\(this\.resolvedTheme === 'dark' \? WebDarkMode\.On : WebDarkMode\.Off\)/);
  assert.match(source, /\.forceDarkAccess\(false\)/);
});

test('theme preference labels are localized and wired through the shell to workspace handlers', () => {
  const keys = ['editor_theme', 'editor_theme_description', 'theme_system', 'theme_light', 'theme_dark'];
  for (const locale of ['base', 'zh_Hans', 'en']) {
    const catalog = new Map(JSON.parse(readFileSync(path.join(root, 'entry', 'src', 'main',
      'resources', locale, 'element', 'string.json'), 'utf8')).string
      .map(entry => [entry.name, entry.value]));
    for (const key of keys) assert.ok(catalog.get(key)?.length > 0, `${locale}: ${key}`);
  }
  const index = readFileSync(path.join(etsRoot, 'app', 'pages', 'Index.ets'), 'utf8');
  assert.ok(index.includes('this.sqlEditorHandlers.selectTheme(index)'));
  const workspace = readFileSync(path.join(etsRoot, 'features', 'sql-editor', 'components',
    'SqlWorkspace.ets'), 'utf8');
  assert.match(workspace, /context\.editorThemeDark = resolvedEditorTheme\(this\.editorTheme, this\.currentColorMode\) === 'dark'/);
  assert.ok(workspace.includes('handlers.selectTheme ='));
  const preferences = readFileSync(path.join(etsRoot, 'features', 'sql-editor', 'dialog',
    'PreferencesDialog.ets'), 'utf8');
  assert.ok(preferences.includes('this.onThemeSelected(index)'));
  assert.ok(preferences.includes('this.context.themeIndex'));
});

test('the integrated gate retains appearance, privacy, and store-icon checks', () => {
  const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const steps = scripts['check:sql-editor'].split(' && ');
  for (const command of ['npm run test:app-theme', 'npm run test:localization',
    'npm run check:appgallery-icon']) {
    assert.equal(steps.filter(step => step === command).length, 1, command);
  }
  const suite = readFileSync(path.join(root, 'entry', 'src', 'test', 'app', 'List.test.ets'), 'utf8');
  for (const name of ['systemThemeTest', 'privacyConsentTest', 'privacyPolicyTest']) {
    assert.ok(suite.includes(`${name}();`), name);
  }
});
