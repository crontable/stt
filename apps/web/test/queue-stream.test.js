import assert from 'node:assert/strict';
import test from 'node:test';

import { QUEUE_EVENTS_URL, readQueueEvent, subscribeQueue } from '../src/client/queue-stream.js';

function queueSnapshot(seq, jobs = []) {
  return { jobs, concurrency: 1, halted: false, queued: 0, active: 0, seq };
}

function waitingJob(id, queuePosition) {
  return { id, name: `${id}.wav`, status: 'accepted', stage: 'queued', size: 3, queuePosition };
}

function fakeSource() {
  const target = new EventTarget();
  let readyState = 0;
  let closeCount = 0;
  Object.defineProperty(target, 'readyState', { get: () => readyState });
  return Object.assign(target, {
    close() { readyState = 2; closeCount += 1; },
    closeCount: () => closeCount,
    open() { readyState = 1; target.dispatchEvent(new Event('open')); },
    reconnect() { readyState = 0; target.dispatchEvent(new Event('error')); },
    disconnect() { readyState = 2; target.dispatchEvent(new Event('error')); },
    emit(type, value) { target.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(value) })); },
    emitRaw(type, data) { target.dispatchEvent(new MessageEvent(type, { data })); },
  });
}

function fixture() {
  const source = fakeSource();
  let urls = [];
  let entries = [];
  const record = (type, value) => { entries = [...entries, { type, value }]; };
  const cleanup = subscribeQueue({
    onSnapshot: (value) => record('snapshot', value),
    onConnection: (value) => record('connection', value),
    onError: (value) => record('error', value),
  }, {
    createSource: (url) => { urls = [...urls, url]; return source; },
  });
  return { source, cleanup, urls: () => urls, entries: () => entries };
}

test('큐 구독은 전용 경로에 연결하고 받은 상태를 그대로 전달한다', () => {
  const context = fixture();
  assert.deepEqual(context.urls(), [QUEUE_EVENTS_URL]);
  context.source.open();
  context.source.emit('snapshot', queueSnapshot(1, [waitingJob('a', 1), waitingJob('b', 2)]));
  assert.deepEqual(context.entries().map(({ type }) => type), ['connection', 'snapshot']);
  assert.deepEqual(context.entries()[1].value.jobs.map((job) => job.queuePosition), [1, 2]);
  context.cleanup();
  assert.equal(context.source.closeCount(), 1);
});

test('큐 변화 이벤트를 이어서 전달하고 늦게 온 과거 상태는 버린다', () => {
  const context = fixture();
  context.source.emit('snapshot', queueSnapshot(1, [waitingJob('a', 1)]));
  context.source.emit('queue', queueSnapshot(3, [waitingJob('a', null)]));
  // 순번이 뒤처진 이벤트는 이미 받은 상태를 되돌리므로 반영하지 않습니다.
  context.source.emit('queue', queueSnapshot(2, [waitingJob('a', 1)]));
  const snapshots = context.entries().filter(({ type }) => type === 'snapshot');
  assert.deepEqual(snapshots.map(({ value }) => value.seq), [1, 3]);
});

test('재연결하면 순번 기준을 되돌려 새 연결의 첫 상태를 받는다', () => {
  const context = fixture();
  context.source.emit('snapshot', queueSnapshot(9, [waitingJob('a', 1)]));
  context.source.reconnect();
  context.source.open();
  // 서버가 다시 시작해 순번이 작아져도 새 연결의 상태를 반영합니다.
  context.source.emit('snapshot', queueSnapshot(1, []));
  const snapshots = context.entries().filter(({ type }) => type === 'snapshot');
  assert.deepEqual(snapshots.map(({ value }) => value.seq), [9, 1]);
  assert.deepEqual(context.entries().filter(({ type }) => type === 'connection').map(({ value }) => value), ['reconnecting', 'connected']);
});

test('연결이 닫히면 닫힘 상태를 알린다', () => {
  const context = fixture();
  context.source.disconnect();
  assert.deepEqual(context.entries(), [{ type: 'connection', value: 'closed' }]);
});

test('읽을 수 없는 큐 상태는 오류 안내로 바꾼다', () => {
  assert.throws(() => readQueueEvent(JSON.stringify({ jobs: 'a', seq: 1 })), { message: /대기열 상태/u });
  assert.throws(() => readQueueEvent(JSON.stringify({ jobs: [{ id: 1 }], seq: 1 })), { message: /대기열 상태/u });
  assert.throws(() => readQueueEvent(JSON.stringify({ jobs: [], seq: 1.5 })), { message: /대기열 상태/u });
  const context = fixture();
  context.source.emitRaw('queue', '{올바르지 않은 형식');
  assert.equal(context.entries()[0].type, 'error');
  context.source.emit('queue', queueSnapshot(1, [waitingJob('a', 1)]));
  // 오류 뒤에도 구독을 유지하므로 다음 정상 상태를 계속 받습니다.
  assert.equal(context.entries()[1].type, 'snapshot');
});
