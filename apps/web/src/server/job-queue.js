export const DEFAULT_CONCURRENCY = 1;
export const MAX_QUEUED_JOBS = 100;
export const MAX_COMPLETED_JOBS = 50;

const WAITING = 'waiting';
const RUNNING = 'running';
const HALTED = 'halted';

export function readConcurrency(value, fallback = DEFAULT_CONCURRENCY) {
  const parsed = Number(value);
  // 설정하지 않거나 1 미만·정수가 아닌 값은 기본값으로 되돌립니다.
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : fallback;
}

function createSettler() {
  let settle;
  const promise = new Promise((resolve) => { settle = resolve; });
  return { promise, settle };
}

function takeStartable(context) {
  const waiting = context.state.get(WAITING);
  const running = context.state.get(RUNNING);
  const available = Math.max(context.options.concurrency - running.length, 0);
  const starting = waiting.slice(0, available);
  context.state.set(WAITING, waiting.slice(starting.length));
  context.state.set(RUNNING, [...running, ...starting]);
  return starting;
}

function releaseJob(context, id) {
  const settler = context.settlers.get(id);
  context.settlers.delete(id);
  context.state.set(RUNNING, context.state.get(RUNNING).filter((value) => value !== id));
  settler?.settle();
}

async function startJob(context, id) {
  try {
    await context.options.run(id);
  } catch (error) {
    // 실행기가 자체 보고하지 못한 오류를 큐가 삼켜 다음 작업의 실행을 막지 않습니다.
    context.options.onError(id, error);
  } finally {
    releaseJob(context, id);
    context.options.onChange();
    // eslint-disable-next-line no-use-before-define -- 실행이 끝난 자리에 대기 중인 다음 작업을 넣기 위해 아래 투입 함수와 서로 연결됩니다.
    pumpQueue(context);
  }
}

function pumpQueue(context) {
  if (context.state.get(HALTED)) {
    return;
  }
  const starting = takeStartable(context);
  if (!starting.length) {
    return;
  }
  context.options.onChange();
  starting.forEach((id) => startJob(context, id));
}

function enqueueJob(context, id) {
  if (context.settlers.has(id)) {
    return context.settlers.get(id).promise;
  }
  const settler = createSettler();
  context.settlers.set(id, settler);
  context.state.set(WAITING, [...context.state.get(WAITING), id]);
  context.options.onChange();
  pumpQueue(context);
  return settler.promise;
}

function cancelWaitingJob(context, id) {
  const waiting = context.state.get(WAITING);
  if (!waiting.includes(id)) {
    return false;
  }
  // 중단 신호가 켜진 작업을 실행 집합으로 올려 앞 순번을 기다리지 않고 종료 처리를 시작합니다.
  context.state.set(WAITING, waiting.filter((value) => value !== id));
  context.state.set(RUNNING, [...context.state.get(RUNNING), id]);
  context.options.onChange();
  startJob(context, id);
  return true;
}

// 접수 가능 여부는 업로드 중인 작업까지 아는 작업 관리자가 판단하고, 큐는 순서와 실행 수만 맡습니다.
export function createJobQueue({
  run,
  concurrency = DEFAULT_CONCURRENCY,
  onChange = () => {},
  onError = () => {},
}) {
  const context = {
    state: new Map([[WAITING, []], [RUNNING, []], [HALTED, false]]),
    settlers: new Map(),
    options: { run, concurrency: readConcurrency(concurrency), onChange, onError },
  };
  return {
    concurrency: context.options.concurrency,
    pending: () => context.state.get(WAITING).length + context.state.get(RUNNING).length,
    enqueue: (id) => enqueueJob(context, id),
    cancelWaiting: (id) => cancelWaitingJob(context, id),
    position: (id) => {
      const index = context.state.get(WAITING).indexOf(id);
      return index === -1 ? null : index + 1;
    },
    isRunning: (id) => context.state.get(RUNNING).includes(id),
    order: () => [...context.state.get(RUNNING), ...context.state.get(WAITING)],
    halted: () => context.state.get(HALTED),
    // 하위 프로세스 종료를 확인하지 못하면 접수는 계속 받되 새 전사 실행만 멈춥니다.
    halt: () => {
      context.state.set(HALTED, true);
      onChange();
    },
  };
}
