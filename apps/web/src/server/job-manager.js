import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';

import { createJobEvents } from './job-events.js';
import { createJobQueue, DEFAULT_CONCURRENCY, MAX_COMPLETED_JOBS, MAX_QUEUED_JOBS } from './job-queue.js';
import { createQueueEvents } from './queue-events.js';
import { createWebError, publicError, validateJobId } from './responses.js';
import { MAX_UPLOAD_BYTES, saveUpload, uploadDetails } from './upload.js';

const TERMINAL_STATUSES = ['succeeded', 'failed', 'cancelled'];

function createUploadGate() {
  let settle;
  const promise = new Promise((resolve) => { settle = resolve; });
  return { promise, settle };
}

function findJob(context, id) {
  validateJobId(id);
  const job = context.jobs.get(id);
  if (!job) {
    throw createWebError('STT_JOB_NOT_FOUND', 404);
  }
  return job;
}

function updateRecord(context, id, values) {
  const job = context.jobs.get(id);
  if (!Object.entries(values).some(([key, value]) => job.record[key] !== value)) {
    return job.record;
  }
  const record = { ...job.record, ...values, updatedAt: new Date().toISOString() };
  context.jobs.set(id, { ...job, record });
  if (TERMINAL_STATUSES.includes(record.status)) {
    job.events.terminal(record);
  } else {
    job.events.state(record);
  }
  // 작업 하나의 상태 변화는 큐 목록의 변화이기도 하므로 큐 구독자에게도 알립니다.
  context.queueEvents.changed();
  return record;
}

function listJobs(context) {
  // 작업 보관소의 삽입 순서가 접수 순서이므로 별도 정렬 없이 그대로 사용합니다.
  const jobs = [...context.jobs.values()].map((job) => ({
    ...job.record,
    queuePosition: context.queue.position(job.record.id),
  }));
  return {
    jobs,
    concurrency: context.queue.concurrency,
    halted: context.queue.halted(),
    queued: jobs.filter((record) => record.queuePosition !== null).length,
    active: jobs.filter((record) => record.status === 'running').length,
  };
}

function pruneCompleted(context) {
  const completed = [...context.jobs.entries()]
    // 운영자 확인이 필요한 작업은 보관 한도와 무관하게 남깁니다.
    .filter(([, job]) => TERMINAL_STATUSES.includes(job.record.status) && !job.record.cleanupRequired);
  const excess = Math.max(completed.length - context.options.maximumCompleted, 0);
  completed.slice(0, excess).forEach(([id, job]) => {
    job.events.close('pruned');
    context.jobs.delete(id);
  });
}

function reserveJob(context, details) {
  if (context.control.get('stopping')) {
    throw createWebError('STT_WEB_SHUTTING_DOWN', 503);
  }
  // 업로드 중이라 아직 큐에 들어가지 않은 작업까지 세어야 상한이 실제로 동작합니다.
  const pending = [...context.jobs.values()]
    .filter((job) => !TERMINAL_STATUSES.includes(job.record.status)).length;
  if (pending >= context.options.maximumQueued) {
    throw createWebError('STT_QUEUE_FULL', 503);
  }
  const id = randomUUID();
  const now = new Date().toISOString();
  const uploadDir = path.join(context.options.assetsDir, id);
  const outputDir = path.join(context.options.outputDir, id);
  const record = {
    id,
    name: details.name,
    size: 0,
    model: 'large-v3',
    status: 'accepted',
    stage: 'preparing',
    createdAt: now,
    updatedAt: now,
    statusUrl: `/api/transcriptions/${id}`,
    cancelUrl: `/api/transcriptions/${id}/cancel`,
    eventsUrl: `/api/transcriptions/${id}/events`,
    resultUrl: null,
    error: null,
    cleanupRequired: false,
    streamNotice: null,
  };
  const job = {
    record,
    uploadDir,
    outputDir,
    inputPath: path.join(uploadDir, `input${details.extension}`),
    controller: new AbortController(),
    executionPromise: null,
    uploadGate: createUploadGate(),
    events: createJobEvents({
      getJob: () => context.jobs.get(id).record,
      onLimit: (streamNotice) => updateRecord(context, id, { streamNotice }),
    }),
  };
  context.jobs.set(id, job);
  return job;
}

async function removeJobFiles(job, preserveOutput) {
  await rm(job.uploadDir, { recursive: true, force: true });
  if (!preserveOutput) {
    await rm(job.outputDir, { recursive: true, force: true });
  }
}

function reportFailure(context, id, error) {
  context.options.logger.error('웹 전사 작업에서 오류가 발생했습니다.', { id, error });
}

async function finishJob(context, id, outcome) {
  const job = context.jobs.get(id);
  updateRecord(context, id, { stage: 'cleaning' });
  let failure = outcome.error;
  if (failure?.code !== 'STT_PROCESS_CLEANUP_FAILED') {
    try {
      await removeJobFiles(job, outcome.status === 'succeeded');
    } catch (error) {
      failure = createWebError('STT_UPLOAD_CLEANUP_FAILED', 500, error);
      reportFailure(context, id, failure);
    }
  }
  const cleanupRequired = ['STT_PROCESS_CLEANUP_FAILED', 'STT_UPLOAD_CLEANUP_FAILED'].includes(failure?.code);
  if (cleanupRequired) {
    // 남은 자원을 운영자가 확인할 때까지 대기 중인 작업의 실행을 멈춥니다. 접수는 계속 받습니다.
    context.queue.halt();
  }
  const record = updateRecord(context, id, {
    status: cleanupRequired ? 'failed' : outcome.status,
    stage: 'complete',
    cleanupRequired,
    error: failure ? publicError(failure, 'STT_TRANSCRIPTION_FAILED') : null,
    resultUrl: outcome.status === 'succeeded' && !failure ? `${job.record.statusUrl}/result` : null,
  });
  pruneCompleted(context);
  return record;
}

function receiveProgress(context, id, event) {
  const job = context.jobs.get(id);
  const stage = [
    { matches: job.controller.signal.aborted, value: 'cleaning' },
    { matches: ['file-completed', 'file-failed', 'cleanup-failed'].includes(event.type), value: 'cleaning' },
    { matches: event.type === 'file-started', value: 'transcribing' },
  ].find(({ matches }) => matches)?.value;
  if (stage) {
    updateRecord(context, id, { stage });
  }
}

async function transcribe(context, id) {
  const job = context.jobs.get(id);
  if (job.controller.signal.aborted) {
    throw createWebError('STT_ABORTED');
  }
  const results = await context.options.runner({
    assetsDir: job.uploadDir,
    outputDir: job.outputDir,
    inputPath: job.inputPath,
    modelName: job.record.model,
    signal: job.controller.signal,
    onProgress: (event) => receiveProgress(context, id, event),
    onLog: (event) => job.events.log(event),
  });
  updateRecord(context, id, { stage: 'cleaning' });
  if (job.controller.signal.aborted) {
    throw createWebError('STT_ABORTED');
  }
  if (!Array.isArray(results) || results.length !== 1 || results[0]?.success !== true) {
    throw createWebError('STT_TRANSCRIPTION_FAILED', 500, results);
  }
  let text;
  try {
    text = await readFile(path.join(job.outputDir, 'input.txt'), 'utf8');
  } catch (error) {
    throw createWebError('STT_RESULT_UNAVAILABLE', 500, error);
  }
  if (!text.trim()) {
    throw createWebError('STT_TRANSCRIPTION_FAILED');
  }
}

async function performJob(context, id) {
  // 대기 중에 표시한 단계를 실행 시작 시점의 준비 단계로 되돌립니다.
  updateRecord(context, id, { status: 'running', stage: 'preparing' });
  let outcome;
  try {
    await transcribe(context, id);
    outcome = { status: 'succeeded' };
  } catch (error) {
    reportFailure(context, id, error);
    outcome = { status: error.code === 'STT_ABORTED' ? 'cancelled' : 'failed', error };
  }
  context.jobs.get(id).events.flush();
  return finishJob(context, id, outcome);
}

function executeJob(context, id) {
  const job = findJob(context, id);
  if (job.executionPromise) {
    return job.executionPromise;
  }
  if (TERMINAL_STATUSES.includes(job.record.status)) {
    return Promise.resolve(job.record);
  }
  const executionPromise = performJob(context, id);
  context.jobs.set(id, { ...context.jobs.get(id), executionPromise });
  return executionPromise;
}

async function acceptUpload(context, request, schedule) {
  const details = uploadDetails(request, context.options.maximumBytes);
  // 첫 비동기 처리 전에 슬롯을 확보하므로 동시에 들어온 요청도 서로 겹치지 않습니다.
  const job = reserveJob(context, details);
  const id = job.record.id;
  let admitted = false;
  const onDisconnect = () => job.controller.abort();
  request.signal.addEventListener('abort', onDisconnect, { once: true });
  if (request.signal.aborted) {
    job.controller.abort();
  }
  try {
    // 업로드 중 서버가 종료되어도 Next가 부분 파일 정리까지 기다리도록 먼저 등록합니다.
    schedule(async () => {
      try {
        // 응답 전 연결 중단을 작업에 전달한 뒤 HTTP 리스너를 분리합니다.
        request.signal.removeEventListener('abort', onDisconnect);
        if (request.signal.aborted) {
          job.controller.abort();
        }
        const uploaded = await job.uploadGate.promise;
        if (uploaded) {
          // 전역 큐가 순서를 정하므로 접수한 작업은 자기 차례가 되어 끝날 때까지 기다립니다.
          // after는 HTTP 응답 종료 뒤 실행하므로 대기와 전사, 정리까지 Next가 기다립니다.
          await context.queue.enqueue(id);
        }
      } finally {
        request.signal.removeEventListener('abort', onDisconnect);
      }
    });
    await mkdir(job.uploadDir, { recursive: true });
    await mkdir(job.outputDir, { recursive: true });
    const size = await saveUpload({
      request,
      inputPath: job.inputPath,
      signal: job.controller.signal,
      maximumBytes: context.options.maximumBytes,
    });
    admitted = true;
    // 업로드를 마친 작업은 전역 큐에서 자기 차례를 기다리는 상태로 접수를 끝냅니다.
    return updateRecord(context, id, { size, stage: 'queued' });
  } catch (error) {
    const failure = error.status ? error : createWebError('STT_UPLOAD_FAILED', 500, error);
    reportFailure(context, id, failure);
    const record = await finishJob(context, id, { status: 'failed', error: failure });
    if (!record.cleanupRequired) {
      context.jobs.delete(id);
    }
    throw record.cleanupRequired ? createWebError('STT_UPLOAD_CLEANUP_FAILED') : failure;
  } finally {
    if (!admitted) {
      request.signal.removeEventListener('abort', onDisconnect);
    }
    job.uploadGate.settle(admitted);
  }
}

function cancelJob(context, id) {
  const job = findJob(context, id);
  if (TERMINAL_STATUSES.includes(job.record.status)) {
    return { record: job.record, status: 200 };
  }
  job.controller.abort();
  const record = updateRecord(context, id, { stage: 'cleaning' });
  // 대기 중이던 작업은 앞 순번이 끝나기를 기다리지 않고 바로 중단 처리를 시작합니다.
  context.queue.cancelWaiting(id);
  return { record, status: 202 };
}

async function readResult(context, id) {
  const job = findJob(context, id);
  if (job.record.status !== 'succeeded') {
    throw createWebError('STT_RESULT_NOT_READY', 409);
  }
  try {
    const text = await readFile(path.join(job.outputDir, 'input.txt'), 'utf8');
    if (!text.trim()) {
      throw createWebError('STT_RESULT_UNAVAILABLE');
    }
    const name = `${path.parse(job.record.name).name}.txt`;
    return { text, name };
  } catch (error) {
    reportFailure(context, id, error);
    throw createWebError('STT_RESULT_UNAVAILABLE', 500, error);
  }
}

function subscribeJob(context, id, options) {
  const job = findJob(context, id);
  if (context.control.get('stopping')) {
    throw createWebError('STT_WEB_SHUTTING_DOWN', 503);
  }
  return job.events.subscribe(options);
}

function subscribeQueue(context, options) {
  if (context.control.get('stopping')) {
    throw createWebError('STT_WEB_SHUTTING_DOWN', 503);
  }
  return context.queueEvents.subscribe(options);
}

function stopJobs(context) {
  // 업로드 중인 작업은 아직 큐에 들어가지 않으므로 큐가 아니라 작업 보관소를 기준으로 찾습니다.
  const pending = [...context.jobs.entries()]
    .filter(([, job]) => !TERMINAL_STATUSES.includes(job.record.status));
  pending.forEach(([id, job]) => {
    job.controller.abort();
    updateRecord(context, id, { stage: 'cleaning' });
  });
  // 대기 중이던 작업도 업로드 자료를 정리하도록 중단 처리를 시작합니다.
  pending.forEach(([id]) => context.queue.cancelWaiting(id));
}

export function createJobManager({
  assetsDir,
  outputDir,
  runner,
  maximumBytes = MAX_UPLOAD_BYTES,
  logger = console,
  concurrency = DEFAULT_CONCURRENCY,
  maximumQueued = MAX_QUEUED_JOBS,
  maximumCompleted = MAX_COMPLETED_JOBS,
}) {
  const context = {
    jobs: new Map(),
    control: new Map([['stopping', false]]),
    options: { assetsDir, outputDir, runner, maximumBytes, logger, maximumCompleted, maximumQueued },
  };
  const queueEvents = createQueueEvents({ getSnapshot: () => listJobs(context) });
  const queue = createJobQueue({
    run: (id) => executeJob(context, id),
    concurrency,
    onChange: queueEvents.changed,
    onError: (id, error) => reportFailure(context, id, error),
  });
  // 큐와 큐 구독은 작업 상태 변화를 함께 알리므로 실행 맥락에 함께 보관합니다.
  Object.assign(context, { queue, queueEvents });
  return {
    accept: (request, schedule = () => {}) => acceptUpload(context, request, schedule),
    get: (id) => findJob(context, id).record,
    list: () => listJobs(context),
    execute: (id) => executeJob(context, id),
    cancel: (id) => cancelJob(context, id),
    result: (id) => readResult(context, id),
    subscribe: (id, options) => subscribeJob(context, id, options),
    subscribeQueue: (options) => subscribeQueue(context, options),
    shutdown: () => {
      context.control.set('stopping', true);
      queueEvents.close();
      [...context.jobs.values()].forEach((job) => job.events.close());
      stopJobs(context);
    },
  };
}
