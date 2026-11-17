import assert from 'node:assert/strict';
import test from 'node:test';

import { createJobQueue, readConcurrency } from '../src/server/job-queue.js';

function deferred() {
  let resolve;
  const promise = new Promise((settle) => { resolve = settle; });
  return { promise, resolve };
}

function createHarness(options = {}) {
  const started = [];
  const gates = new Map();
  let changes = 0;
  const queue = createJobQueue({
    run: async (id) => {
      started.push(id);
      const gate = deferred();
      gates.set(id, gate);
      await gate.promise;
    },
    onChange: () => { changes += 1; },
    ...options,
  });
  return {
    queue,
    started,
    changes: () => changes,
    finish: async (id) => {
      gates.get(id).resolve();
      // 완료 처리와 다음 작업 투입이 끝나도록 대기 중인 일감을 모두 비웁니다.
      await new Promise((resolve) => { setTimeout(resolve, 0); });
    },
  };
}

test('넣은 순서를 지키며 상한 수만큼만 동시에 실행한다', async () => {
  const harness = createHarness({ concurrency: 2 });
  const finished = ['a', 'b', 'c', 'd'].map((id) => harness.queue.enqueue(id));
  assert.deepEqual(harness.started, ['a', 'b']);
  assert.equal(harness.queue.position('a'), null);
  assert.equal(harness.queue.position('c'), 1);
  assert.equal(harness.queue.position('d'), 2);
  assert.equal(harness.queue.pending(), 4);

  await harness.finish('a');
  assert.deepEqual(harness.started, ['a', 'b', 'c']);
  assert.equal(harness.queue.position('d'), 1);
  assert.equal(harness.queue.isRunning('c'), true);

  await harness.finish('b');
  await harness.finish('c');
  await harness.finish('d');
  await Promise.all(finished);
  assert.deepEqual(harness.started, ['a', 'b', 'c', 'd']);
  assert.equal(harness.queue.pending(), 0);
});

test('기본 상한은 한 건이므로 앞 작업이 끝나야 다음 작업을 시작한다', async () => {
  const harness = createHarness();
  harness.queue.enqueue('첫째');
  harness.queue.enqueue('둘째');
  assert.equal(harness.queue.concurrency, 1);
  assert.deepEqual(harness.started, ['첫째']);
  await harness.finish('첫째');
  assert.deepEqual(harness.started, ['첫째', '둘째']);
});

test('대기 중인 작업의 취소는 앞 순번을 기다리지 않고 바로 종료 처리를 시작한다', async () => {
  const harness = createHarness({ concurrency: 1 });
  harness.queue.enqueue('a');
  harness.queue.enqueue('b');
  const cancelled = harness.queue.enqueue('c');
  assert.deepEqual(harness.started, ['a']);

  assert.equal(harness.queue.cancelWaiting('c'), true);
  assert.deepEqual(harness.started, ['a', 'c']);
  assert.equal(harness.queue.position('b'), 1);
  // 이미 실행 중이거나 큐에 없는 작업은 대기 취소 대상이 아닙니다.
  assert.equal(harness.queue.cancelWaiting('a'), false);
  assert.equal(harness.queue.cancelWaiting('없는작업'), false);

  await harness.finish('c');
  await cancelled;
  assert.deepEqual(harness.started, ['a', 'c']);
});

test('정지한 큐는 접수를 계속 받되 새 실행을 시작하지 않는다', async () => {
  const harness = createHarness({ concurrency: 1 });
  harness.queue.enqueue('a');
  await harness.finish('a');
  assert.equal(harness.queue.halted(), false);

  harness.queue.halt();
  harness.queue.enqueue('b');
  assert.equal(harness.queue.halted(), true);
  assert.deepEqual(harness.started, ['a']);
  assert.equal(harness.queue.position('b'), 1);
  assert.equal(harness.queue.pending(), 1);
});

test('같은 작업을 다시 넣어도 순서를 늘리지 않고 같은 완료 신호를 돌려준다', async () => {
  const harness = createHarness({ concurrency: 1 });
  harness.queue.enqueue('a');
  const first = harness.queue.enqueue('b');
  const again = harness.queue.enqueue('b');
  assert.equal(first, again);
  assert.equal(harness.queue.pending(), 2);
  assert.equal(harness.queue.position('b'), 1);
  await harness.finish('a');
  await harness.finish('b');
  await first;
});

test('실행이 실패해도 오류를 기록하고 완료 신호와 다음 작업 실행을 이어 간다', async () => {
  const started = [];
  const failures = [];
  const queue = createJobQueue({
    concurrency: 1,
    run: async (id) => {
      started.push(id);
      throw new Error(`${id} 실행 실패`);
    },
    onError: (id, error) => failures.push(`${id}: ${error.message}`),
  });
  await queue.enqueue('a');
  await queue.enqueue('b');
  assert.deepEqual(started, ['a', 'b']);
  assert.deepEqual(failures, ['a: a 실행 실패', 'b: b 실행 실패']);
  assert.equal(queue.pending(), 0);
});

test('동시 실행 수 설정은 1 이상의 정수만 받아들인다', () => {
  assert.equal(readConcurrency('3'), 3);
  assert.equal(readConcurrency(2), 2);
  assert.equal(readConcurrency(undefined), 1);
  assert.equal(readConcurrency(''), 1);
  assert.equal(readConcurrency('0'), 1);
  assert.equal(readConcurrency('-2'), 1);
  assert.equal(readConcurrency('2.5'), 1);
  assert.equal(readConcurrency('두 개'), 1);
  assert.equal(readConcurrency('잘못된 값', 4), 4);
});

test('실행 순서를 조회하면 실행 중인 작업이 대기 중인 작업보다 앞에 온다', () => {
  const harness = createHarness({ concurrency: 2 });
  ['a', 'b', 'c'].forEach((id) => harness.queue.enqueue(id));
  assert.deepEqual(harness.queue.order(), ['a', 'b', 'c']);
  assert.equal(harness.changes() > 0, true);
});
