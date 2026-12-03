import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { after, before, test } from 'node:test';
import type { TestContext } from 'node:test';
import { chromium } from 'playwright';
import type { Browser, Page } from 'playwright';
import { generateAssets } from '../scripts/build-lib.mjs';
import { BRIDGE_VERSION } from '../src/protocol';
import type { EditorCommand, EditorEvent } from '../src/protocol';
import type {} from '../src/main';

declare global {
  interface Window {
    editorTestEvents: EditorEvent[];
  }
}

let browser: Browser | null = null;
let server: Server | null = null;
let origin = '';
let requestSequence = 0;
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

before(async () => {
  const assets = await generateAssets();
  browser = await chromium.launch({ headless: true });
  const contentTypes = new Map([
    ['index.html', 'text/html; charset=utf-8'],
    ['editor.js', 'application/javascript; charset=utf-8'],
    ['editor.css', 'text/css; charset=utf-8']
  ]);
  const listener = createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    const name = pathname === '/' ? 'index.html' : pathname.slice(1);
    const contentType = contentTypes.get(name);
    const content = assets.get(name);
    if (request.method !== 'GET' || contentType === undefined || content === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' }).end(content);
  });
  server = listener;
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      listener.off('error', reject);
      resolve();
    });
  });
  const address = listener.address();
  assert.ok(address !== null && typeof address !== 'string');
  origin = `http://127.0.0.1:${address.port}`;
}, { timeout: 60_000 });

after(async () => {
  try {
    await browser?.close();
  } finally {
    if (server?.listening) {
      const current = server;
      await new Promise<void>((resolve, reject) => {
        current.close(error => error ? reject(error) : resolve());
        current.closeAllConnections();
      });
    }
  }
});

async function editorPage(t: TestContext, colorScheme: 'light' | 'dark' = 'light'): Promise<Page> {
  assert.ok(browser);
  const context = await browser.newContext({ viewport: { width: 1000, height: 650 }, colorScheme });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => {
    try {
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await page.addInitScript(() => {
    window.editorTestEvents = [];
    window.orcasqlHost = {
      postMessage(payload: string): void {
        window.editorTestEvents.push(JSON.parse(payload));
      }
    };
  });
  await page.goto(origin);
  await page.waitForFunction(() => window.editorTestEvents.some(event => event.event === 'ready'));
  return page;
}

async function command(page: Page, commandName: EditorCommand['command'], tabId: string,
  payload: Record<string, unknown> = {}, documentVersion = 0): Promise<EditorEvent> {
  requestSequence++;
  const message: EditorCommand = {
    version: BRIDGE_VERSION, requestId: `browser-${requestSequence}`,
    command: commandName, tabId, documentVersion, payload
  };
  await page.evaluate(value => window.OrcaSqlEditor.receive(value), message);
  const handle = await page.waitForFunction(requestId =>
    window.editorTestEvents.find(event => event.requestId === requestId &&
      ['commandComplete', 'snapshot', 'bridgeError'].includes(event.event)), message.requestId);
  try {
    const event = await handle.jsonValue();
    assert.ok(event);
    return event;
  } finally {
    await handle.dispose();
  }
}

async function activate(page: Page, tabId: string, text: string): Promise<void> {
  const event = await command(page, 'activateTab', tabId, {
    text, selectionAnchor: 0, selectionHead: 0, scrollLeft: 0, scrollTop: 0
  }, 4);
  assert.equal(event.event, 'commandComplete');
  await settleFrames(page);
}

async function snapshot(page: Page, tabId: string): Promise<EditorEvent> {
  const event = await command(page, 'getSnapshot', tabId);
  assert.equal(event.event, 'snapshot');
  return event;
}

async function settleFrames(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function searchFields(page: Page) {
  return page.locator('.cm-search input').evaluateAll(inputs => inputs.map(element => {
    if (!(element instanceof HTMLInputElement)) throw new Error('Expected search-panel input.');
    return {
      name: element.name, value: element.value, checked: element.checked,
      start: element.selectionStart, end: element.selectionEnd
    };
  }));
}

function contrast(foreground: string, background: string): number {
  const luminance = (color: string): number => {
    const components = color.match(/[\d.]+/g)?.slice(0, 3).map(Number);
    assert.equal(components?.length, 3, color);
    const channels = components!.map(value => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

test('dark cold start paints a readable editor before receiving native preferences',
  { timeout: 60_000 }, async t => {
    const page = await editorPage(t, 'dark');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    const colors = await page.locator('.cm-editor').evaluate(element => ({
      foreground: getComputedStyle(element).color,
      background: getComputedStyle(element).backgroundColor,
      scheme: getComputedStyle(document.documentElement).colorScheme
    }));
    assert.equal(colors.background, 'rgb(21, 29, 36)');
    assert.equal(colors.scheme, 'dark');
    assert.ok(contrast(colors.foreground, colors.background) >= 4.5);
    const syntax = await page.locator('.cm-line span').evaluateAll(elements =>
      elements.map(element => ({ text: element.textContent, color: getComputedStyle(element).color })));
    assert.ok(syntax.some(value => value.text === 'SELECT'));
    for (const value of syntax) {
      assert.ok(contrast(value.color, colors.background) >= 4.5,
        `${value.text}: ${value.color} against ${colors.background}`);
    }
    await activate(page, 'explicit-light', 'SELECT 1;');
    assert.equal((await command(page, 'setTheme', 'explicit-light', { theme: 'light' }, 4)).event,
      'commandComplete');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.emulateMedia({ colorScheme: 'dark' });
    await settleFrames(page);
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    assert.equal(await page.locator('.cm-editor').evaluate(element =>
      getComputedStyle(element).color), 'rgb(31, 45, 61)');
  });

test('theme changes preserve active and retained tabs, search, viewport, versions, and undo',
  { timeout: 60_000 }, async t => {
    const page = await editorPage(t);
    const editor = page.locator('.cm-content');
    const original = '-- needle\nSELECT 1;\n' +
      Array.from({ length: 120 }, (_, index) => `-- ${index} ${'x'.repeat(320)}`).join('\n');
    await activate(page, 'first', original);
    await activate(page, 'second', 'SELECT 200;');
    await activate(page, 'first', '');
    await editor.focus();
    await editor.press(`${modifier}+End`);
    await page.keyboard.insertText('\n-- unsaved edit');
    await editor.press(`${modifier}+f`);
    const search = page.locator('.cm-search input[name="search"]');
    await search.fill('needle');
    await search.press('ArrowLeft');
    await page.locator('.cm-scroller').evaluate(element => {
      element.scrollLeft = 120;
      element.scrollTop = 360;
    });
    await settleFrames(page);
    const before = await snapshot(page, 'first');
    const fields = await searchFields(page);
    for (const theme of ['dark', 'light', 'dark']) {
      assert.equal((await command(page, 'setTheme', 'second', { theme }, 0)).event,
        'commandComplete');
      await settleFrames(page);
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
      const current = await snapshot(page, 'first');
      assert.deepEqual(current.payload, before.payload);
      assert.equal(current.documentVersion, before.documentVersion);
      assert.deepEqual(await searchFields(page), fields);
      assert.equal(await search.evaluate(element => document.activeElement === element), true);
      assert.equal(await page.locator('.cm-editor').evaluate(element =>
        getComputedStyle(element).backgroundColor),
      theme === 'dark' ? 'rgb(21, 29, 36)' : 'rgb(251, 252, 254)');
    }
    await page.locator('.cm-search button[name="close"]').click();
    await editor.focus();
    await editor.press(`${modifier}+z`);
    assert.equal((await snapshot(page, 'first')).payload.text, original);
    await activate(page, 'second', '');
    assert.equal((await snapshot(page, 'second')).payload.text, 'SELECT 200;');
    assert.equal(await page.locator('.cm-editor').evaluate(element =>
      getComputedStyle(element).backgroundColor), 'rgb(21, 29, 36)');
    assert.equal(await page.locator('.cm-editor').evaluate(element =>
      getComputedStyle(element).color), 'rgb(232, 237, 242)');
    await activate(page, 'third', 'SELECT 300;');
    assert.equal(await page.locator('.cm-editor').evaluate(element =>
      getComputedStyle(element).backgroundColor), 'rgb(21, 29, 36)');
    assert.equal(await page.locator('.cm-editor').evaluate(element =>
      getComputedStyle(element).color), 'rgb(232, 237, 242)');
    assert.equal(await page.evaluate(() =>
      window.editorTestEvents.filter(event => event.event === 'bridgeError').length), 0);
  });

test('language switching preserves an open search panel and retained editor state',
  { timeout: 60_000 }, async t => {
    const page = await editorPage(t);
    const editor = page.locator('.cm-content');
    const original = '-- needle\n-- NEEDLE\n-- needleX\n-- needle\n' +
      Array.from({ length: 120 }, (_, index) => `-- ${index} ${'x'.repeat(320)}`).join('\n');
    await activate(page, 'first', original);
    await activate(page, 'second', 'SELECT 200;');
    await activate(page, 'first', '');
    await editor.focus();
    await editor.press(`${modifier}+End`);
    await page.keyboard.insertText('\n-- unsaved edit');
    const edited = await snapshot(page, 'first');
    assert.equal(edited.payload.text, original + '\n-- unsaved edit');
    assert.equal(edited.documentVersion, 5);
    assert.equal((await command(page, 'revealRange', 'first', { from: 0, to: 1 }, 5)).event,
      'commandComplete');
    await editor.press(`${modifier}+f`);

    const search = page.locator('.cm-search input[name="search"]');
    const replacement = page.locator('.cm-search input[name="replace"]');
    await search.fill('nee[d]le');
    await search.press('ArrowLeft');
    await replacement.fill('committed replacement');
    await replacement.press('ArrowLeft');
    for (const name of ['case', 're', 'word']) {
      await page.locator(`.cm-search input[name="${name}"]`).check();
    }
    await replacement.fill('staged replacement');
    await replacement.evaluate(element => {
      if (!(element instanceof HTMLInputElement)) throw new Error('Expected replacement input.');
      element.setSelectionRange(2, 8);
    });
    await page.locator('.cm-scroller').evaluate(element => {
      element.scrollLeft = 120;
      element.scrollTop = 360;
    });
    await settleFrames(page);
    const before = await snapshot(page, 'first');
    assert.equal(before.payload.scrollLeft, 120);
    assert.equal(before.payload.scrollTop, 360);
    const fields = await searchFields(page);
    assert.equal(fields.find(field => field.name === 'replace')?.value, 'staged replacement');
    assert.deepEqual(fields.filter(field => ['case', 're', 'word'].includes(field.name))
      .map(field => field.checked), [true, true, true]);

    for (const language of ['en', 'zh-Hans', 'en']) {
      const event = await command(page, 'setLanguage', 'second', { language }, 0);
      assert.equal(event.event, 'commandComplete');
      assert.equal(event.payload.language, language);
      assert.equal(event.documentVersion, 0);
      await settleFrames(page);
      assert.equal(await page.locator('html').getAttribute('lang'), language);
      assert.equal(await editor.getAttribute('aria-label'), language === 'en' ? 'SQL editor' : 'SQL 编辑器');
      assert.equal(await search.getAttribute('placeholder'), language === 'en' ? 'Find' : '查找');
      assert.equal(await replacement.getAttribute('placeholder'), language === 'en' ? 'Replace' : '替换');
      assert.equal(await page.locator('.cm-search button[name="replaceAll"]').textContent(),
        language === 'en' ? 'replace all' : '全部替换');
      assert.deepEqual(await searchFields(page), fields);
      assert.equal(await replacement.evaluate(element => document.activeElement === element), true);
      const current = await snapshot(page, 'first');
      assert.deepEqual(current.payload, before.payload);
      assert.equal(current.documentVersion, before.documentVersion);
    }

    await page.locator('.cm-search button[name="next"]').click();
    const matched = await snapshot(page, 'first');
    assert.equal(matched.payload.anchor, 3);
    assert.equal(matched.payload.head, 9);
    await page.locator('.cm-search button[name="next"]').click();
    const nextMatch = await snapshot(page, 'first');
    assert.equal(nextMatch.payload.anchor, 34);
    assert.equal(nextMatch.payload.head, 40);
    await page.locator('.cm-search button[name="close"]').click();
    await editor.focus();
    await editor.press(`${modifier}+z`);
    assert.equal((await snapshot(page, 'first')).payload.text, original);
    await activate(page, 'second', '');
    assert.equal((await snapshot(page, 'second')).payload.text, 'SELECT 200;');
    assert.equal(await editor.getAttribute('aria-label'), 'SQL editor');
    await activate(page, 'third', 'SELECT 300;');
    assert.equal(await editor.getAttribute('aria-label'), 'SQL editor');
    assert.deepEqual(await page.evaluate(() =>
      window.editorTestEvents.filter(event => event.event === 'bridgeError')), []);
  });

test('unchanged or invalid language requests preserve search fields and focus',
  { timeout: 60_000 }, async t => {
    const page = await editorPage(t);
    await activate(page, 'first', 'SELECT 1;');
    await page.locator('.cm-content').focus();
    await page.keyboard.press(`${modifier}+f`);
    await page.locator('.cm-search input[name="search"]').fill('SELECT');
    await page.locator('.cm-search input[name="replace"]').fill('select');
    for (const name of ['search', 'replace', 'case', 're', 'word', 'next']) {
      const tag = name === 'next' ? 'button' : 'input';
      const focused = page.locator(`.cm-search ${tag}[name="${name}"]`);
      await focused.focus();
      const fields = await searchFields(page);
      const before = await snapshot(page, 'first');
      const unchanged = await command(page, 'setLanguage', 'removed-tab', { language: 'zh-Hans' });
      assert.equal(unchanged.event, 'commandComplete');
      const invalid = await command(page, 'setLanguage', 'removed-tab', { language: 'fr' });
      assert.equal(invalid.event, 'bridgeError');
      await settleFrames(page);
      assert.equal(await page.locator('html').getAttribute('lang'), 'zh-Hans');
      assert.equal(await page.locator('.cm-search input[name="search"]').getAttribute('placeholder'), '查找');
      assert.deepEqual(await searchFields(page), fields);
      assert.equal(await focused.evaluate(element => document.activeElement === element), true);
      const current = await snapshot(page, 'first');
      assert.deepEqual(current.payload, before.payload);
      assert.equal(current.documentVersion, before.documentVersion);
    }
  });

test('language switching preserves focus on search actions with shared field names',
  { timeout: 60_000 }, async t => {
    const page = await editorPage(t);
    await activate(page, 'first', 'SELECT 1;');
    await page.locator('.cm-content').focus();
    await page.keyboard.press(`${modifier}+f`);
    let language = 'zh-Hans';
    for (const selector of [
      'input[name="replace"]', 'button[name="replace"]', 'button[name="replaceAll"]',
      'button[name="next"]', 'button[name="prev"]', 'button[name="select"]', 'button[name="close"]'
    ]) {
      const focused = page.locator(`.cm-search ${selector}`);
      await focused.focus();
      const before = await snapshot(page, 'first');
      language = language === 'zh-Hans' ? 'en' : 'zh-Hans';
      const event = await command(page, 'setLanguage', 'first', { language });
      assert.equal(event.event, 'commandComplete');
      await settleFrames(page);
      assert.equal(await focused.evaluate(element => document.activeElement === element), true, selector);
      assert.deepEqual((await snapshot(page, 'first')).payload, before.payload);
    }
  });

test('search and replacement actions use pending field edits after a language switch',
  { timeout: 60_000 }, async t => {
    const scenarios = [
      {
        field: 'search', text: 'SELECT needle, target;', pending: 'target',
        result: 'SELECT needle, committed;'
      },
      {
        field: 'replace', text: 'SELECT needle;', pending: 'pending',
        result: 'SELECT pending;'
      }
    ];
    for (const scenario of scenarios) {
      for (const changeLanguage of [false, true]) {
        const page = await editorPage(t);
        await activate(page, 'first', scenario.text);
        await page.locator('.cm-content').focus();
        await page.keyboard.press(`${modifier}+f`);
        const search = page.locator('.cm-search input[name="search"]');
        const replacement = page.locator('.cm-search input[name="replace"]');
        await search.fill('needle');
        await search.press('ArrowLeft');
        await replacement.fill('committed');
        await replacement.press('ArrowLeft');
        const pending = page.locator(`.cm-search input[name="${scenario.field}"]`);
        await pending.fill(scenario.pending);
        if (changeLanguage) {
          assert.equal((await command(page, 'setLanguage', 'first', { language: 'en' })).event,
            'commandComplete');
          await settleFrames(page);
        }
        const beforeAction = await snapshot(page, 'first');
        assert.equal(beforeAction.payload.text, scenario.text);
        assert.equal(beforeAction.documentVersion, 4);
        assert.equal(await pending.inputValue(), scenario.pending);
        await page.locator('.cm-search button[name="next"]').click();
        await page.locator('.cm-search button[name="replace"]').click();
        assert.equal((await snapshot(page, 'first')).payload.text, scenario.result,
          scenario.field + (changeLanguage ? ' after language switch' : ' without language switch'));
      }
    }
  });

test('a language-switch viewport restore cannot overwrite a newly activated tab',
  { timeout: 60_000 }, async t => {
    const page = await editorPage(t);
    const text = Array.from({ length: 120 }, (_, index) => `-- ${index} ${'x'.repeat(320)}`).join('\n');
    await activate(page, 'second', text);
    await page.locator('.cm-scroller').evaluate(element => {
      element.scrollLeft = 60;
      element.scrollTop = 120;
    });
    await settleFrames(page);
    const second = await snapshot(page, 'second');
    assert.equal(second.payload.scrollLeft, 60);
    assert.equal(second.payload.scrollTop, 120);
    await activate(page, 'first', text + '\nSELECT 1;');
    await page.locator('.cm-content').focus();
    await page.keyboard.press(`${modifier}+f`);
    await page.locator('.cm-scroller').evaluate(element => {
      element.scrollLeft = 120;
      element.scrollTop = 360;
    });
    await settleFrames(page);
    const requests: EditorCommand[] = [
      {
        version: BRIDGE_VERSION, requestId: 'language-before-tab-change', command: 'setLanguage',
        tabId: 'first', documentVersion: 0, payload: { language: 'en' }
      },
      {
        version: BRIDGE_VERSION, requestId: 'tab-change', command: 'activateTab',
        tabId: 'second', documentVersion: 4, payload: {
          text: '', selectionAnchor: 0, selectionHead: 0, scrollLeft: 0, scrollTop: 0
        }
      }
    ];
    await page.evaluate(values => {
      for (const value of values) window.OrcaSqlEditor.receive(value);
    }, requests);
    await settleFrames(page);
    const active = await page.evaluate(() => window.OrcaSqlEditor.inspect());
    assert.equal(active.activeTabId, 'second');
    assert.equal(active.language, 'en');
    assert.deepEqual(active.viewport, { scrollLeft: 60, scrollTop: 120 });
    assert.deepEqual((await snapshot(page, 'second')).payload, second.payload);
    assert.equal(await page.locator('.cm-search').count(), 0);
  });

test('replaceDocument preserves PostgreSQL dialect highlighting and completion on active and inactive tabs',
  { timeout: 60_000 }, async t => {
    const page = await editorPage(t);
    await activate(page, 'pg-tab', 'SELECT 1;');
    const metadataJson = JSON.stringify({
      v: 1,
      generation: 1,
      schema: 'public',
      objects: [{ name: 'pg_orders', kind: 'table', columns: ['order_total'], columnsLoaded: true }]
    });
    const dialectEvent = await command(page, 'setDialectContext', 'pg-tab', {
      dialect: 'postgresql',
      formatterLanguage: 'postgresql',
      keywordCase: 'upper',
      defaultSchema: 'public',
      defaultDelimiter: ';',
      supportsDelimiterCommand: false,
      metadataJson
    }, 4);
    assert.equal(dialectEvent.event, 'commandComplete');
    await settleFrames(page);

    // Replace active PostgreSQL tab and verify both dollar-quoted highlighting and completion survive.
    const activeReplace = await command(page, 'replaceDocument', 'pg-tab', {
      text: 'SELECT $tag$hello$tag$;\nSELECT pg_orders.'
    }, 5);
    assert.equal(activeReplace.event, 'commandComplete');
    await settleFrames(page);
    const activeSpans = await page.locator('.cm-line').first().locator('span').allTextContents();
    assert.ok(activeSpans.includes('$tag$hello$tag$'),
      `Expected PostgreSQL dollar-quoted string token, got: ${JSON.stringify(activeSpans)}`);
    const editor = page.locator('.cm-content');
    await editor.focus();
    await editor.press(`${modifier}+End`);
    await page.keyboard.press('Control+Space');
    await page.locator('.cm-tooltip-autocomplete').waitFor({ state: 'visible', timeout: 5000 });
    const activeCompletions = await page.locator('.cm-tooltip-autocomplete .cm-completionLabel').allTextContents();
    assert.ok(activeCompletions.includes('order_total'),
      `Expected order_total completion after active replaceDocument, got: ${JSON.stringify(activeCompletions)}`);
    await page.keyboard.press('Escape');

    // Switch to another tab, replace the inactive PostgreSQL tab, switch back, and verify dialect survives.
    await activate(page, 'my-tab', 'SELECT 1;');
    const inactiveReplace = await command(page, 'replaceDocument', 'pg-tab', {
      text: 'SELECT $q$world$q$;\nSELECT pg_orders.'
    }, 6);
    assert.equal(inactiveReplace.event, 'commandComplete');
    await activate(page, 'pg-tab', '');
    await settleFrames(page);
    const inactiveSpans = await page.locator('.cm-line').first().locator('span').allTextContents();
    assert.ok(inactiveSpans.includes('$q$world$q$'),
      `Expected PostgreSQL dollar-quoted string token after inactive replaceDocument, got: ${JSON.stringify(inactiveSpans)}`);
    await editor.focus();
    await editor.press(`${modifier}+End`);
    await page.keyboard.press('Control+Space');
    await page.locator('.cm-tooltip-autocomplete').waitFor({ state: 'visible', timeout: 5000 });
    const inactiveCompletions = await page.locator('.cm-tooltip-autocomplete .cm-completionLabel').allTextContents();
    assert.ok(inactiveCompletions.includes('order_total'),
      `Expected order_total completion after inactive replaceDocument, got: ${JSON.stringify(inactiveCompletions)}`);
    assert.deepEqual(await page.evaluate(() =>
      window.editorTestEvents.filter(event => event.event === 'bridgeError')), []);
  });
