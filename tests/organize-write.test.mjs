import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

function load(name, extra = {}) {
  const code = ts.transpileModule(readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = vm.createContext({
    exports: {}, module: { exports: {} }, require: () => ({}), setTimeout, clearTimeout, console, encodeURIComponent,
    ...extra,
  });
  context.exports = context.module.exports;
  vm.runInContext(code, context);
  return context.module.exports;
}

const organize = load('organize');

test('absolute organize target is converted to a path relative to music_path', () => {
  assert.equal(organize.normalizeOrganizeTarget('/app/music/陈小春/算你狠/献世.flac', '/app/music'), '陈小春/算你狠/献世.flac');
  assert.equal(organize.normalizeOrganizeTarget('/app/music/陈小春/献世.flac', '/app/music/'), '陈小春/献世.flac');
});

test('relative target is passed through untouched', () => {
  assert.equal(organize.normalizeOrganizeTarget('陈小春/算你狠/献世.flac', '/app/music'), '陈小春/算你狠/献世.flac');
});

test('paths outside music_path are left absolute so the host can reject them', () => {
  assert.equal(organize.normalizeOrganizeTarget('/data/other/x.flac', '/app/music'), '/data/other/x.flac');
  // 前缀边界：/app/music2 不能被当成 /app/music 的子路径
  assert.equal(organize.normalizeOrganizeTarget('/app/music2/x.flac', '/app/music'), '/app/music2/x.flac');
  // 指向音乐根目录本身 → 空，调用方应报错
  assert.equal(organize.normalizeOrganizeTarget('/app/music', '/app/music'), '');
});

test('unknown music_path leaves absolute paths unchanged (legacy hosts)', () => {
  assert.equal(organize.normalizeOrganizeTarget('/app/music/a.flac', ''), '/app/music/a.flac');
});

test('normalizeOrganizeItems reports ids that cannot be placed inside the library', () => {
  const { items, invalid } = organize.normalizeOrganizeItems([
    { id: 1, target_path: '/app/music/A/1.flac' },
    { id: 2, target_path: '/tmp/2.flac' },
    { id: 3, target_path: 'A/3.flac' },
  ], '/app/music');
  assert.deepEqual(Array.from(invalid), [2]);
  assert.equal(items[0].target_path, 'A/1.flac');
  assert.equal(items[2].target_path, 'A/3.flac');
});

test('buildTagsBody skips cover and lyrics when the write options are off', () => {
  const scraper = load('scraper');
  const result = {
    songId: 1, artist: 'A', title: 'T', album: 'AL', genre: 'G', year: '2020', track: '3',
    lyrics: 'LRC', cover_url: 'https://img/x.jpg', source: 'netease', score: 1,
  };

  const full = scraper.buildTagsBody(result);
  assert.equal(full.lyrics, 'LRC');
  assert.equal(full.cover_url, 'https://img/x.jpg');
  assert.equal(full.year, 2020);

  const off = scraper.buildTagsBody(result, { cover: false, lyrics: false });
  assert.equal(off.lyrics, '', '关闭歌词时传空串，宿主保留原值');
  assert.equal(off.cover_url, '', '关闭封面时传空串，宿主保留原值');
  assert.equal(off.title, 'T', '其余元数据仍然写入');
});
