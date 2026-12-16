import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { decodePng, encodeRgbPng, exportAppGalleryIcon, flattenIcon, STORE_ICON_PATH } from './export-appgallery-icon.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const background = [0x10, 0x3a, 0x5c];

function png(pixels, { channels = 4, filter = 0, width = 3, height = 2, depth = 8,
  colorType = channels === 4 ? 6 : 2, interlace = 0, transparency = false } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = depth;
  header[9] = colorType;
  header[12] = interlace;
  const stride = width * channels;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    rows[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x += 1) {
      const index = y * stride + x;
      const a = x >= channels ? pixels[index - channels] : 0;
      const b = y > 0 ? pixels[index - stride] : 0;
      const c = y > 0 && x >= channels ? pixels[index - stride - channels] : 0;
      const distances = [a, b, c].map(value => Math.abs(a + b - c - value));
      const predictors = [0, a, b, Math.floor((a + b) / 2),
        [a, b, c][distances.indexOf(Math.min(...distances))]];
      rows[y * (stride + 1) + 1 + x] = (pixels[index] - (predictors[filter] ?? 0)) & 255;
    }
  }
  const makeChunk = (type, data) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    const payload = Buffer.concat([Buffer.from(type), data]);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(payload));
    return Buffer.concat([size, payload, checksum]);
  };
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk('IHDR', header),
    ...(transparency ? [makeChunk('tRNS', Buffer.alloc(6))] : []),
    makeChunk('IDAT', deflateSync(rows)), makeChunk('IEND', Buffer.alloc(0))]);
}

test('RGB and RGBA decoding reconstruct every PNG row filter without changing pixels', () => {
  for (const channels of [3, 4]) {
    const pixels = Buffer.from(Array.from({ length: 6 * channels }, (_, index) => (index * 73 + 19) & 255));
    for (let filter = 0; filter <= 4; filter += 1) {
      const image = decodePng(png(pixels, { channels, filter }));
      assert.equal(image.width, 3);
      assert.equal(image.height, 2);
      assert.equal(image.channels, channels);
      assert.deepEqual(image.pixels, pixels, `channels=${channels}, filter=${filter}`);
    }
  }
});

test('flattening preserves opaque artwork and composites transparent and antialiased pixels', () => {
  const foreground = { width: 3, height: 1, channels: 4,
    pixels: Buffer.from([200, 100, 50, 0, 200, 100, 50, 128, 200, 100, 50, 255]) };
  const backdrop = { width: 3, height: 1, channels: 3, pixels: Buffer.from([...background, ...background, ...background]) };
  const original = Buffer.from(foreground.pixels);
  const flat = flattenIcon(foreground, backdrop);
  assert.deepEqual(flat.pixels, Buffer.from([...background, 108, 79, 71, 200, 100, 50]));
  assert.deepEqual(foreground.pixels, original);
  const encoded = encodeRgbPng(flat);
  assert.equal(encoded[25], 2);
  assert.deepEqual(decodePng(encoded), flat);
});

test('flattening refuses mismatched layers, non-solid backgrounds and transparent backgrounds', () => {
  const foreground = { width: 1, height: 1, channels: 4, pixels: Buffer.from([200, 100, 50, 255]) };
  assert.throws(() => flattenIcon(foreground, { width: 2, height: 1, channels: 3 }), /widths differ/);
  assert.throws(() => flattenIcon(foreground, { width: 1, height: 1, channels: 3,
    pixels: Buffer.from([16, 58, 91]) }), /solid #103A5C/);
  assert.throws(() => flattenIcon(foreground, { width: 1, height: 1, channels: 4,
    pixels: Buffer.from([...background, 254]) }), /transparent pixels/);
});

test('decoding refuses corrupt, truncated, oversized and unsupported PNGs rather than hiding transparency', () => {
  const pixels = Buffer.alloc(24);
  const bytes = png(pixels);
  const corrupt = Buffer.from(bytes);
  corrupt[16] ^= 1;
  assert.throws(() => decodePng(corrupt), /checksum/);
  assert.throws(() => decodePng(bytes.subarray(0, bytes.length - 1)), /Truncated/);
  assert.throws(() => decodePng(Buffer.alloc(8)), /signature/);
  assert.throws(() => decodePng(png(pixels, { width: 0 })), /dimensions/);
  assert.throws(() => decodePng(png(pixels, { width: 1025 })), /dimensions/);
  for (const options of [{ depth: 16 }, { colorType: 3 }, { interlace: 1 }]) {
    assert.throws(() => decodePng(png(pixels, options)), /8-bit RGB\/RGBA/);
  }
  assert.throws(() => decodePng(png(pixels, { filter: 5 })), /row filter/);
  assert.throws(() => decodePng(png(pixels, { transparency: true })), /color-key transparency/);
});

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'orcasql-appgallery-icon-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const files = [
    join('AppScope', 'app.json5'),
    join('entry', 'src', 'main', 'module.json5'),
    join('entry', 'src', 'main', 'ets', 'app', 'shell', 'TitleBar.ets'),
    join('entry', 'src', 'main', 'resources', 'base', 'media', 'startIcon.png'),
    ...['foreground.png', 'background.png', 'layered_image.json'].flatMap(name => [
      join('AppScope', 'resources', 'base', 'media', name),
      join('entry', 'src', 'main', 'resources', 'base', 'media', name)
    ])
  ];
  for (const file of files) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    copyFileSync(join(root, file), join(directory, file));
  }
  return directory;
}

test('export is reproducible, check-only does not write, and a stale store icon fails', t => {
  const directory = fixture(t);
  const output = exportAppGalleryIcon(directory);
  assert.equal(output, join(directory, STORE_ICON_PATH));
  const bytes = readFileSync(output);
  exportAppGalleryIcon(directory);
  assert.deepEqual(readFileSync(output), bytes);
  exportAppGalleryIcon(directory, true);
  assert.deepEqual(readFileSync(output), bytes);
  const stale = decodePng(bytes);
  stale.pixels[0] ^= 1;
  writeFileSync(output, encodeRgbPng(stale));
  const changed = readFileSync(output);
  assert.throws(() => exportAppGalleryIcon(directory, true), /Store icon is stale/);
  assert.deepEqual(readFileSync(output), changed);
});

test('export refuses unsynchronized resource copies before writing an upload icon', t => {
  const directory = fixture(t);
  const entryBackground = join(directory, 'entry', 'src', 'main', 'resources', 'base', 'media', 'background.png');
  writeFileSync(entryBackground, Buffer.alloc(0));
  assert.throws(() => exportAppGalleryIcon(directory), /background.png must be identical/);
  assert.throws(() => readFileSync(join(directory, STORE_ICON_PATH)), { code: 'ENOENT' });
});

test('committed store icon has no alpha channel and exactly matches the composed application icon', () => {
  exportAppGalleryIcon(root, true);
  const image = decodePng(readFileSync(join(root, STORE_ICON_PATH)));
  assert.equal(image.channels, 3);
  for (const [x, y] of [[0, 0], [1023, 0], [0, 1023], [1023, 1023]]) {
    const offset = (y * image.width + x) * 3;
    assert.deepEqual([...image.pixels.subarray(offset, offset + 3)], background);
  }
});
