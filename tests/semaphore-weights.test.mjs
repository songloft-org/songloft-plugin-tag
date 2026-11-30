import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

function load(name) {
  const code = ts.transpileModule(readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = vm.createContext({ exports: {}, module: { exports: {} }, require: () => ({}), setTimeout, clearTimeout, console });
  context.exports = context.module.exports;
  vm.runInContext(code, context);
  return context.module.exports;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('semaphore never exceeds its limit after handing a slot to a waiter', async () => {
  const { createSemaphore } = load('semaphore');
  const sem = createSemaphore(1);
  await sem.acquire();

  let waiterAcquired = false;
  const waiter = sem.acquire().then(() => { waiterAcquired = true; });
  await sleep(5);
  assert.equal(waiterAcquired, false, '第二个 acquire 应排队');

  sem.release();
  await waiter;

  let lateAcquired = false;
  const late = sem.acquire().then(() => { lateAcquired = true; });
  await sleep(5);
  assert.equal(lateAcquired, false, '名额已移交给等待者时，新的 acquire 不能再插队');

  sem.release();
  await late;
});

test('title-only scoring accepts artist weight 0 instead of falling back to defaults', () => {
  const { setScoreWeights, scoreMatch } = load('scoring');
  setScoreWeights(1, 0);
  const score = scoreMatch(
    { artist: '完全错误的艺术家', title: '晴天' },
    { artist: '周杰伦', title: '晴天', source: 'netease' },
  );
  assert.equal(score, 1, '标题完全一致且艺术家权重为 0 时应得满分');

  setScoreWeights(0, 0);
  const fallback = scoreMatch(
    { artist: '完全错误的艺术家', title: '晴天' },
    { artist: '周杰伦', title: '晴天', source: 'netease' },
  );
  assert.ok(Math.abs(fallback - 0.6) < 1e-9, '双零权重应回退默认 0.6/0.4');
});
