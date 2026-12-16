#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { parseJson5Document } from '../release/check-release-readiness.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const BACKGROUND = [0x10, 0x3a, 0x5c];
export const STORE_ICON_PATH = join('docs', 'ui', 'assets', 'orcasql-workbench-appgallery.png');

// The committed icon sources are non-interlaced, 8-bit RGB/RGBA PNGs.
export function decodePng(bytes) {
  assert(bytes.subarray(0, 8).equals(SIGNATURE), 'Invalid PNG signature');
  let header;
  let ended = false;
  const compressed = [];
  for (let offset = 8; offset < bytes.length;) {
    assert(offset + 12 <= bytes.length, 'Truncated PNG chunk');
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    assert(end <= bytes.length, 'Truncated PNG chunk data');
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, end - 4);
    assert.equal(crc32(bytes.subarray(offset + 4, end - 4)),
      bytes.readUInt32BE(end - 4), `Invalid PNG ${type} checksum`);
    if (type === 'IHDR') {
      assert(offset === 8 && length === 13, 'Invalid PNG header');
      const width = data.readUInt32BE(0);
      const height = data.readUInt32BE(4);
      assert(width > 0 && width <= 1024 && height > 0 && height <= 1024,
        'PNG dimensions must be within 1..1024');
      assert(data[8] === 8 && [2, 6].includes(data[9]) &&
        data[10] === 0 && data[11] === 0 && data[12] === 0,
      'Expected a non-interlaced, 8-bit RGB/RGBA PNG');
      header = { width, height, channels: data[9] === 2 ? 3 : 4 };
    } else {
      assert(header !== undefined, 'PNG header must precede image data');
      if (type === 'IDAT') {
        compressed.push(data);
      } else if (type === 'IEND') {
        assert(length === 0 && end === bytes.length, 'Invalid PNG ending');
        ended = true;
      } else {
        assert(type !== 'tRNS', 'PNG color-key transparency is not supported');
        assert(!/^[A-Z]/.test(type), `Unsupported PNG chunk ${type}`);
      }
    }
    offset = end;
  }
  assert(header !== undefined && ended && compressed.length > 0, 'Incomplete PNG');
  const { width, height, channels } = header;
  const stride = width * channels;
  const scanlines = inflateSync(Buffer.concat(compressed), { maxOutputLength: (stride + 1) * height });
  assert.equal(scanlines.length, (stride + 1) * height, 'Invalid PNG pixel data length');
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = scanlines[y * (stride + 1)];
    assert(filter <= 4, 'Unsupported PNG row filter');
    for (let x = 0; x < stride; x += 1) {
      const index = y * stride + x;
      const left = x >= channels ? pixels[index - channels] : 0;
      const above = y > 0 ? pixels[index - stride] : 0;
      const upperLeft = y > 0 && x >= channels ? pixels[index - stride - channels] : 0;
      const prediction = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? above :
        filter === 3 ? Math.floor((left + above) / 2) : paeth(left, above, upperLeft);
      pixels[index] = (scanlines[y * (stride + 1) + 1 + x] + prediction) & 255;
    }
  }
  return { width, height, channels, pixels };
}

function paeth(left, above, upperLeft) {
  const prediction = left + above - upperLeft;
  const a = Math.abs(prediction - left);
  const b = Math.abs(prediction - above);
  const c = Math.abs(prediction - upperLeft);
  return a <= b && a <= c ? left : b <= c ? above : upperLeft;
}

export function flattenIcon(foreground, background) {
  assert.equal(foreground.channels, 4, 'The layered foreground must retain its alpha channel');
  assert.equal(foreground.width, background.width, 'Icon layer widths differ');
  assert.equal(foreground.height, background.height, 'Icon layer heights differ');
  const pixels = Buffer.alloc(foreground.width * foreground.height * 3);
  for (let index = 0; index < foreground.width * foreground.height; index += 1) {
    const backgroundOffset = index * background.channels;
    assert(background.channels === 3 || background.pixels[backgroundOffset + 3] === 255,
      'The icon background contains transparent pixels');
    const alpha = foreground.pixels[index * 4 + 3];
    for (let channel = 0; channel < 3; channel += 1) {
      assert.equal(background.pixels[backgroundOffset + channel], BACKGROUND[channel],
        'The icon background must be solid #103A5C');
      pixels[index * 3 + channel] = Math.round(
        (foreground.pixels[index * 4 + channel] * alpha + BACKGROUND[channel] * (255 - alpha)) / 255);
    }
  }
  return { width: foreground.width, height: foreground.height, channels: 3, pixels };
}

export function encodeRgbPng(image) {
  assert.equal(image.channels, 3, 'Store PNG must be RGB without an alpha channel');
  assert.equal(image.pixels.length, image.width * image.height * 3, 'Invalid RGB pixel length');
  const header = Buffer.alloc(13);
  header.writeUInt32BE(image.width, 0);
  header.writeUInt32BE(image.height, 4);
  header[8] = 8;
  header[9] = 2;
  const stride = image.width * 3;
  const scanlines = Buffer.alloc((stride + 1) * image.height);
  for (let y = 0; y < image.height; y += 1) {
    image.pixels.copy(scanlines, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([SIGNATURE, chunk('IHDR', header),
    chunk('IDAT', deflateSync(scanlines)), chunk('IEND', Buffer.alloc(0))]);
}

function chunk(type, data) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length, 0);
  bytes.write(type, 4, 'ascii');
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, bytes.length - 4)), bytes.length - 4);
  return bytes;
}

function readLayers(root) {
  const appMedia = join(root, 'AppScope', 'resources', 'base', 'media');
  const entryMedia = join(root, 'entry', 'src', 'main', 'resources', 'base', 'media');
  const layers = {};
  for (const name of ['foreground', 'background']) {
    const bytes = readFileSync(join(appMedia, `${name}.png`));
    assert(bytes.equals(readFileSync(join(entryMedia, `${name}.png`))),
      `AppScope and entry ${name}.png must be identical`);
    layers[name] = decodePng(bytes);
    assert(layers[name].width === 1024 && layers[name].height === 1024,
      `${name}.png must be 1024 x 1024`);
  }
  const alpha = layers.foreground.pixels.filter((_, index) => index % 4 === 3);
  assert(alpha.includes(0) && alpha.includes(255), 'The foreground must retain transparent space and artwork');
  for (const media of [appMedia, entryMedia]) {
    assert.deepEqual(JSON.parse(readFileSync(join(media, 'layered_image.json'), 'utf8')),
      { 'layered-image': { background: '$media:background', foreground: '$media:foreground' } },
      'Layered image references must retain both layers');
  }
  const app = parseJson5Document(readFileSync(join(root, 'AppScope', 'app.json5'), 'utf8')).app;
  const module = parseJson5Document(readFileSync(join(root, 'entry', 'src', 'main', 'module.json5'), 'utf8')).module;
  const ability = module.abilities.find(item => item.name === 'EntryAbility');
  assert.equal(app.icon, '$media:layered_image', 'Application icon must use the layered image');
  assert.equal(ability?.icon, '$media:layered_image', 'Launcher icon must use the layered image');
  assert.equal(ability?.startWindowIcon, '$media:startIcon', 'Startup icon reference changed');
  const startup = decodePng(readFileSync(join(entryMedia, 'startIcon.png')));
  assert(startup.width === 144 && startup.height === 144, 'Startup icon must be 144 x 144');
  assert(startup.channels === 3 || startup.pixels.every((value, index) => index % 4 !== 3 || value === 255),
    'The flattened startup icon contains transparent pixels');
  const titleBar = readFileSync(join(root, 'entry', 'src', 'main', 'ets', 'app', 'shell', 'TitleBar.ets'), 'utf8');
  assert(titleBar.includes("Image($r('app.media.foreground'))"),
    'The title-bar mark must retain the transparent foreground');
  return layers;
}

export function exportAppGalleryIcon(root = ROOT, checkOnly = false) {
  const { foreground, background } = readLayers(root);
  const expected = flattenIcon(foreground, background);
  const output = join(root, STORE_ICON_PATH);
  if (checkOnly) {
    const stored = decodePng(readFileSync(output));
    assert(stored.width === 1024 && stored.height === 1024 && stored.channels === 3,
      'Store icon must be a 1024 x 1024 RGB PNG without an alpha channel');
    assert(stored.pixels.equals(expected.pixels),
      'Store icon is stale; run npm run export:appgallery-icon');
  } else {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, encodeRgbPng(expected));
  }
  return output;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    assert(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === '--check'),
      'Usage: node tools/resources/export-appgallery-icon.mjs [--check]');
    const checkOnly = process.argv[2] === '--check';
    exportAppGalleryIcon(ROOT, checkOnly);
    console.log(`${checkOnly ? 'Verified' : 'Exported'} ${STORE_ICON_PATH}: ` +
      '1024 x 1024 RGB PNG, all 1048576 pixels opaque, solid #103A5C background.');
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
