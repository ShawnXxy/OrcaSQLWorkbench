import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Script } from 'node:vm';
import {
  PRIVACY_SOURCE_FILES, PRIVACY_SOURCE_REPOSITORY, validatePrivacyPolicyManifest, writePrivacyPolicy
} from '../resources/sync-privacy-policy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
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

test('removed-profile messages follow the locale while existing names and identity routing remain unchanged', () => {
  const index = readFileSync(path.join(root, 'entry', 'src', 'main', 'ets', 'app', 'pages', 'Index.ets'), 'utf8');
  const workspace = readFileSync(path.join(root, 'entry', 'src', 'main', 'ets', 'features',
    'sql-editor', 'components', 'SqlWorkspace.ets'), 'utf8');
  const method = (source, name) => {
    const body = source.match(new RegExp(`  private ${name}\\([^)]*\\): string \\{([\\s\\S]*?)\\n  \\}`))?.[1];
    assert.ok(body, name);
    return new Script(`(function(profileId) {${body}}).call(target, profileId)`);
  };
  const name = method(index, 'workspaceProfileName');
  const summary = method(index, 'workspaceContextSummary');
  const tabProfileName = method(workspace, 'profileNameFor');
  const descriptions = [
    ['unavailable_connection', 'Unavailable connection', '连接不可用'],
    ['saved_connection_removed', 'Saved connection removed · choose another connection in the editor',
      '保存的连接已移除 · 请在编辑器中选择其他连接']
  ];
  const catalogs = new Map([['zh-Hans', catalog('zh_Hans')], ['en', catalog('en')]]);
  let profile = null;
  let identityCalls = 0;
  const identity = Object.freeze({ source: 'browser', detectedProduct: 'MySQL', version: '8.0.44' });
  const target = {
    appLanguage: 'zh-Hans',
    activeProfile: () => profile,
    serverIdentityFor(value) {
      assert.equal(value, profile);
      assert.ok(profile !== null);
      identityCalls++;
      return identity;
    }
  };
  const context = {
    target, profileId: '',
    $r: name => ({ name: name.replace('app.string.', '') }),
    localizedText: (language, resource) => {
      const value = catalogs.get(language).get(resource.name);
      assert.equal(typeof value, 'string', resource.name);
      return value;
    },
    ServerIdentityLabels: class {},
    formatServerIdentity(value, labels) {
      assert.equal(value, identity);
      assert.equal(labels.browserConnected, catalogs.get(target.appLanguage).get('browser_connected'));
      return 'unchanged server identity';
    }
  };
  for (const language of ['zh-Hans', 'en', 'zh-Hans']) {
    target.appLanguage = language;
    const values = catalogs.get(language);
    for (const [resource, en, zh] of descriptions) {
      assert.equal(values.get(resource), language === 'en' ? en : zh, resource);
    }
    profile = null;
    const callsBefore = identityCalls;
    assert.equal(name.runInNewContext(context), values.get('unavailable_connection'));
    assert.equal(summary.runInNewContext(context), values.get('saved_connection_removed'));
    assert.equal(identityCalls, callsBefore);
    profile = Object.freeze({ id: 'existing', name: 'Unavailable connection' });
    assert.equal(name.runInNewContext(context), profile.name);
    assert.equal(summary.runInNewContext(context), 'unchanged server identity');
    assert.equal(identityCalls, callsBefore + 1);

    context.target = {
      appLanguage: language, profileId: 'requested', profileName: 'Preserved supplied name',
      connectionById: id => id === profile.id ? profile : null
    };
    context.profileId = profile.id;
    assert.equal(tabProfileName.runInNewContext(context), profile.name);
    context.profileId = 'requested';
    assert.equal(tabProfileName.runInNewContext(context), 'Preserved supplied name');
    context.profileId = 'removed';
    assert.equal(tabProfileName.runInNewContext(context), values.get('unavailable_connection'));
    context.target = target;
  }
});

test('a missing connection selector keeps a resource label and unchanged option identities', () => {
  const workspace = readFileSync(path.join(root, 'entry', 'src', 'main', 'ets', 'features',
    'sql-editor', 'components', 'SqlWorkspace.ets'), 'utf8');
  const body = workspace.match(/  private syncConnectionOptions\(\): void \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(body);
  const script = new Script(`(function() {${
    body.replace(/:\s*(?:string\[\]|SelectOption\[\])(?=\s*=)/g, '')
  }}).call(target)`);
  const connection = Object.freeze({ id: 'existing', name: 'Unavailable connection' });
  const connections = Object.freeze([connection]);
  let published = 0;
  let activeProfileId = 'removed';
  const target = {
    connections, currentProfileId: () => activeProfileId,
    profileNameFor: () => 'Unavailable connection',
    publishEditorContext: () => { published++; }
  };
  script.runInNewContext({
    target, $r: name => ({ name: name.replace('app.string.', '') })
  });
  assert.deepEqual(Array.from(target.connectionValues), ['removed', 'existing']);
  assert.equal(target.connectionOptions[0].value.name, 'unavailable_connection');
  assert.equal(target.connectionOptions[1].value, connection.name);
  assert.equal(target.connections, connections);
  assert.equal(published, 1);
  for (const locale of ['zh_Hans', 'en']) {
    assert.equal(catalog(locale).get(target.connectionOptions[0].value.name),
      locale === 'en' ? 'Unavailable connection' : '连接不可用');
  }
  const restored = Object.freeze({ id: 'removed', name: '保留 original name' });
  target.connections = Object.freeze([connection, restored]);
  script.runInNewContext({ target });
  assert.deepEqual(Array.from(target.connectionValues), ['existing', 'removed']);
  assert.deepEqual(Array.from(target.connectionOptions, option => option.value),
    [connection.name, restored.name]);
  assert.equal(published, 2);
  activeProfileId = '';
  script.runInNewContext({ target });
  assert.deepEqual(Array.from(target.connectionValues), ['existing', 'removed']);
  assert.deepEqual(Array.from(target.connectionOptions, option => option.value),
    [connection.name, restored.name]);
  assert.equal(published, 3);
  assert.ok(workspace.includes('connectionLabels.push(option.value)'));
});

function privacySource(file) {
  return readFileSync(path.join(root, 'entry', 'src', 'main', 'ets', 'app', 'privacy', file), 'utf8');
}

function privacyMethod(source, name) {
  const body = source.match(new RegExp(
    `  (?:private )?${name}\\([^\\n]*\\): (?:void|boolean) \\{([\\s\\S]*?)\\n  \\}`
  ))?.[1];
  assert.ok(body, name);
  return new Script(`(function(action) {${body.replace(/ as (?:Object|common\.Context)/g, '')}}).call(target, action)`);
}

function privacyRuntime(policySource = privacySource('PrivacyPolicy.ets')) {
  const source = [policySource, privacySource('PrivacyConsent.ets')]
    .map(moduleSource => moduleSource.replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, ''))
    .join('\n');
  return new Script(`${stripTypeScriptTypes(source, { mode: 'transform' })}
    ({ validatePrivacyPolicyText, privacyPolicyParagraphs, PrivacyConsent,
      policyRevision: PRIVACY_POLICY_REVISION, policyHeadings: POLICY_HEADINGS,
      policyUrl: PRIVACY_POLICY_URL });`).runInNewContext({
    cryptoFramework: {
      createMd(algorithm) {
        assert.equal(algorithm, 'SHA256');
        const digest = createHash('sha256');
        return {
          updateSync(blob) { digest.update(blob.data); },
          digestSync() { return { data: new Uint8Array(digest.digest()) }; }
        };
      }
    },
    util: { TextEncoder: class { encodeInto(text) { return new Uint8Array(Buffer.from(text, 'utf8')); } } }
  }, { timeout: 1000 });
}

function approvedPrivacyText() {
  return readFileSync(path.join(resourceRoot, 'rawfile', 'privacy', 'policy-zh-Hans.txt'), 'utf8')
    .replace(/\r\n/g, '\n');
}

function approvedPrivacyManifest() {
  return JSON.parse(readFileSync(path.join(root, PRIVACY_SOURCE_FILES.snapshot), 'utf8')).manifest;
}

function changedPrivacyTexts() {
  const text = approvedPrivacyText();
  const lastHeading = approvedPrivacyManifest().headings.at(-1);
  return [
    text.slice(0, text.lastIndexOf(lastHeading) + lastHeading.length),
    text.slice(0, -2) + (text.at(-2) === '!' ? '?' : '!') + '\n',
    text + 'Additional unapproved policy text.\n',
    text.replace(/\n$/, '')
  ];
}

test('policy validation rejects trailing truncation and changed text even when every heading remains', () => {
  const { validatePrivacyPolicyText } = privacyRuntime();
  for (const text of changedPrivacyTexts()) {
    assert.throws(() => validatePrivacyPolicyText(text), /Privacy policy/);
  }
});

test('an unverified policy cannot become reviewed or persist the approved consent revision', () => {
  const { PrivacyConsent } = privacyRuntime();
  for (const text of changedPrivacyTexts()) {
    const writes = [];
    const consent = new PrivacyConsent({
      readRevision: () => '',
      writeRevision: revision => { writes.push(revision); },
      readPolicy: () => text
    });
    consent.restore();
    assert.throws(() => consent.openPolicy(), /Privacy policy/);
    const state = consent.snapshot();
    assert.equal(state.policyFailed, true);
    assert.equal(state.reviewed, false);
    assert.equal(state.reviewing, false);
    assert.equal(state.policyText, '');
    assert.throws(() => consent.accept(), /reviewed/);
    assert.equal(consent.snapshot().accepted, false);
    assert.deepEqual(writes, []);
  }
});

test('the approved LF and CRLF text validate and native policy fixtures match the complete resource', () => {
  const text = approvedPrivacyText();
  const runtime = privacyRuntime();
  const fixtureSource = readFileSync(path.join(root, 'entry', 'src', 'test', 'app', 'PrivacyPolicyFixture.ets'), 'utf8')
    .replace(/^export /gm, '').replace(/\r\n/g, '\n');
  const { fixture, fingerprint } = new Script(`${stripTypeScriptTypes(fixtureSource)};
    ({ fixture: privacyPolicyFixture(), fingerprint: privacyPolicyFixtureFingerprint });`)
    .runInNewContext({}, { timeout: 1000 });
  assert.equal(fixture, text);
  for (const original of [text, ...changedPrivacyTexts(), text + '\n']) {
    assert.equal(fingerprint(original), createHash('sha256').update(original, 'utf8').digest('hex'));
  }
  for (const original of [text, text.replace(/\n/g, '\r\n')]) {
    assert.doesNotThrow(() => runtime.validatePrivacyPolicyText(original));
    const writes = [];
    const consent = new runtime.PrivacyConsent({
      readRevision: () => '',
      writeRevision: revision => { writes.push(revision); },
      readPolicy: () => original
    });

    consent.restore();
    consent.openPolicy();
    assert.equal(consent.snapshot().reviewed, true);
    assert.equal(writes.length, 0);
    consent.accept();
    assert.deepEqual(writes, [createHash('sha256').update(text, 'utf8').digest('hex')]);
  }
});

test('imported byte-limit policies validate with LF and CRLF without widening the UTF-8 budget', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'orcasql-policy-runtime-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const file of Object.values(PRIVACY_SOURCE_FILES)) {
    await mkdir(path.dirname(path.join(directory, file)), { recursive: true });
    await cp(path.join(root, file), path.join(directory, file));
  }
  const prefix = 'ASCII policy\n\nFinal heading\n\n';
  const text = prefix + 'x'.repeat(65536 - Buffer.byteLength(prefix) - 1) + '\n';
  const revision = createHash('sha256').update(text, 'utf8').digest('hex');
  const manifest = {
    schemaVersion: 1, locale: 'zh-Hans', effectiveDate: '2026-10-11',
    policyFile: 'policy-zh-Hans.txt', sha256: revision, headings: ['ASCII policy', 'Final heading'],
    policyUrl: `https://orcasql-workbench.github.io/privacy/versions/${revision}/`
  };
  assert.equal(Buffer.byteLength(text, 'utf8'), 65536);
  validatePrivacyPolicyManifest(manifest, text);
  await writePrivacyPolicy({
    schemaVersion: 1, repository: PRIVACY_SOURCE_REPOSITORY, sourceCommit: null, manifest
  }, text, directory);
  const runtime = privacyRuntime(readFileSync(path.join(directory, PRIVACY_SOURCE_FILES.runtime), 'utf8'));
  assert.equal(runtime.policyRevision, revision);
  const crlf = text.replace(/\n/g, '\r\n');
  assert.ok(crlf.length > 65536);
  for (const original of [text, crlf]) {
    assert.doesNotThrow(() => runtime.validatePrivacyPolicyText(original));
    const writes = [];
    const consent = new runtime.PrivacyConsent({
      readRevision: () => '',
      writeRevision: value => { writes.push(value); },
      readPolicy: () => original
    });
    consent.restore();
    consent.openPolicy();
    consent.accept();
    assert.deepEqual(writes, [revision]);
  }
  const multibyteOverflow = text.replace('x', '\u00e9');
  assert.equal(multibyteOverflow.length, 65536);
  assert.equal(Buffer.byteLength(multibyteOverflow, 'utf8'), 65537);
  for (const original of [multibyteOverflow, multibyteOverflow.replace(/\n/g, '\r\n')]) {
    assert.throws(() => runtime.validatePrivacyPolicyText(original), /Privacy policy text is too large/);
  }
  assert.throws(() => runtime.validatePrivacyPolicyText(text + 'x'), /Privacy policy/);
  assert.throws(() => runtime.validatePrivacyPolicyText(text.trim()), /revision does not match/);
});

test('digest failures keep the policy unreviewed and cannot persist consent', () => {
  const { PrivacyConsent } = privacyRuntime();
  const writes = [];
  const consent = new PrivacyConsent({
    readRevision: () => '',
    writeRevision: revision => { writes.push(revision); },
    readPolicy: () => approvedPrivacyText()
  }, () => { throw new Error('Synthetic SHA-256 failure.'); });
  consent.restore();
  assert.throws(() => consent.openPolicy(), /Synthetic SHA-256 failure/);
  assert.equal(consent.snapshot().policyFailed, true);
  assert.equal(consent.snapshot().reviewed, false);
  assert.throws(() => consent.accept(), /reviewed/);
  assert.deepEqual(writes, []);
});

test('the complete offline Chinese policy is bound to its generated manifest and consent revision', () => {
  const runtime = privacyRuntime();
  const text = readFileSync(path.join(resourceRoot, 'rawfile', 'privacy', 'policy-zh-Hans.txt'), 'utf8')
    .replace(/\r\n/g, '\n');
  assert.equal(createHash('sha256').update(text, 'utf8').digest('hex'), runtime.policyRevision);
  assert.ok(Buffer.byteLength(text, 'utf8') <= 65536);
  const manifest = approvedPrivacyManifest();
  assert.equal(runtime.policyRevision, manifest.sha256);
  assert.deepEqual(Array.from(runtime.policyHeadings), manifest.headings);
  for (const heading of manifest.headings) {
    assert.ok(text.split('\n\n').includes(heading), heading);
  }
  assert.equal(runtime.policyUrl, manifest.policyUrl);
});

test('both locales expose explicit decisions, recovery and the original policy language without default agreement', () => {
  const names = [
    'privacy_notice_title', 'privacy_notice_description', 'privacy_read_policy',
    'privacy_accept_continue', 'privacy_decline', 'privacy_exit', 'privacy_declined_description',
    'privacy_decision_description', 'privacy_back_to_decision', 'privacy_consent_read_failed',
    'privacy_consent_save_failed', 'privacy_policy_read_failed', 'privacy_exit_failed',
    'privacy_policy_original_language', 'privacy_close_policy'
  ];
  for (const locale of ['base', 'zh_Hans', 'en']) {
    const values = catalog(locale);
    for (const name of names) assert.ok(values.get(name)?.length > 0, `${locale}/${name}`);
  }
  assert.match(catalog('en').get('privacy_policy_original_language'), /Simplified Chinese/);
  const gate = privacySource('PrivacyGate.ets');
  assert.ok(!gate.includes('Checkbox'));
  const acceptButton = gate.slice(gate.indexOf("Button($r('app.string.privacy_accept_continue'))"),
    gate.indexOf("Button($r('app.string.privacy_decline'))"));
  assert.ok(acceptButton.includes('.enabled(this.state.ready && this.state.reviewed && !this.state.declined && !this.exiting)'));
  assert.ok(!acceptButton.includes('defaultFocus'));
  assert.ok(gate.includes("Button($r('app.string.privacy_read_policy'))"));
  assert.ok(gate.includes('.defaultFocus(true)'));
  assert.ok(gate.includes("maxHeight: '90%'"));
  assert.ok(gate.includes('.constraintSize({ minHeight: 48 })'));
  const reader = privacySource('PrivacyPolicyView.ets');
  assert.ok(reader.includes('ForEach(privacyPolicyParagraphs(this.text)'));
  assert.ok(reader.includes('.copyOption(CopyOptions.LocalDevice)'));
  assert.ok(!reader.includes('.maxLines('));
});

test('root startup does no connection or file-log recovery before consent and initializes once after admission', () => {
  const index = readFileSync(path.join(root, 'entry', 'src', 'main', 'ets', 'app', 'pages', 'Index.ets'), 'utf8');
  const appear = privacyMethod(index, 'aboutToAppear');
  const initialize = privacyMethod(index, 'initializeAfterPrivacy');
  const back = privacyMethod(index, 'onBackPress');
  const events = [];
  const target = {
    applicationReady: false, logDir: '',
    recoverConnections() { events.push('connections'); }
  };
  const context = {
    target, action: undefined,
    getContext: () => ({ filesDir: 'synthetic-private' }),
    AppLogTag: { Ability: 'ability' },
    Logger: {
      level: 'info',
      enableFileSink(directory, thread, level) {
        assert.equal(directory, 'synthetic-private/logs');
        assert.equal(thread, 'main');
        assert.equal(level, 'info');
        events.push('file-log');
      },
      w() { events.push('warning'); }, errorToken: () => 'synthetic'
    }
  };
  appear.runInNewContext(context);
  assert.deepEqual(events, []);
  assert.equal(back.runInNewContext(context), true);
  initialize.runInNewContext(context);
  assert.deepEqual(events, ['file-log', 'connections']);
  assert.equal(target.applicationReady, true);
  initialize.runInNewContext(context);
  assert.deepEqual(events, ['file-log', 'connections']);
  assert.equal(back.runInNewContext(context), false);
  const ability = readFileSync(path.join(root, 'entry', 'src', 'main', 'ets', 'app',
    'ability', 'EntryAbility.ets'), 'utf8');
  assert.ok(!ability.includes('enableFileSink'));
  assert.ok(ability.includes('AppLanguageService.initialize(this.context)'));
  assert.match(index, /if \(this\.applicationReady\) \{\s*this\.applicationShell\(\)\s*\} else \{\s*PrivacyGate/);
});

test('the gate admits only a ready confirmed decision and never admits failed or detached actions', () => {
  const perform = privacyMethod(privacySource('PrivacyGate.ets'), 'perform');
  const states = [
    { ready: true, accepted: false },
    { ready: false, accepted: true },
    { ready: true, accepted: true }
  ];
  for (const state of states) {
    for (const active of [false, true]) {
      for (const fail of [false, true]) {
        let started = 0;
        let logged = 0;
        const target = {
          active, actionFailed: false, state: undefined,
          consent: { snapshot: () => state },
          onAccepted: () => { started++; }
        };
        perform.runInNewContext({
          target,
          action() { if (fail) throw new Error('Synthetic operation failure.'); },
          Logger: { e: () => { logged++; }, errorToken: () => 'synthetic' },
          AppLogTag: { App: 'app' }
        });
        assert.equal(started, !fail && active && state.ready && state.accepted ? 1 : 0);
        assert.equal(logged, fail ? 1 : 0);
        assert.equal(target.actionFailed, fail);
      }
    }
  }
});

test('policy re-reading uses the same complete native reader without editor or consent mutations', () => {
  const index = readFileSync(path.join(root, 'entry', 'src', 'main', 'ets', 'app', 'pages', 'Index.ets'), 'utf8');
  const dialog = readFileSync(path.join(root, 'entry', 'src', 'main', 'ets', 'features',
    'sql-editor', 'dialog', 'PreferencesDialog.ets'), 'utf8');
  const policyRow = dialog.slice(dialog.indexOf("Text($r('app.string.privacy_policy'))"),
    dialog.indexOf("Text($r('app.string.sql_editor'))"));
  assert.ok(policyRow.includes('this.onPrivacyPolicy()'));
  assert.ok(!policyRow.includes('context.visible'));
  assert.ok(index.includes('this.privacyPolicyController.open()'));
  const reader = privacySource('PrivacyPolicyView.ets');
  const gate = privacySource('PrivacyGate.ets');
  assert.ok(reader.includes('PrivacyPolicyContent({ text: this.policyText })'));
  assert.ok(gate.includes('PrivacyPolicyContent({ text: this.state.policyText })'));
  assert.ok(!reader.includes('writeRevision'));
  assert.ok(!reader.includes('.accept('));
  assert.ok(!reader.includes('onAccepted'));
  const store = privacySource('PrivacyConsentStore.ets');
  assert.match(store, /store\.putSync\(REVISION_KEY, revision\);\s*store\.flushSync\(\);/);
  assert.ok(store.includes("const STORE_NAME: string = 'orcasql_privacy'"));
  assert.ok(store.includes("typeof value !== 'string'"));
  assert.ok(store.includes('getRawFileContentSync(PRIVACY_POLICY_FILE)'));
  assert.ok(!store.includes('http'));
});
