export const QUEUE_EVENTS_URL = '/api/transcriptions/events';
const QUEUE_EVENT_TYPES = ['snapshot', 'queue'];

export function readQueueEvent(data) {
  const value = JSON.parse(data);
  // 앞 조건이 뒤 조건의 전제이므로 단락 평가로 묶어 형식 오류가 그대로 노출되지 않게 합니다.
  const valid = Array.isArray(value.jobs)
    && value.jobs.every((job) => typeof job?.id === 'string' && typeof job.status === 'string')
    && Number.isSafeInteger(value.seq);
  if (!valid) {
    throw new Error('대기열 상태를 읽지 못했습니다. 화면을 새로 고쳐 주세요.');
  }
  return value;
}

export function subscribeQueue(callbacks, { createSource = (url) => new EventSource(url) } = {}) {
  const source = createSource(QUEUE_EVENTS_URL);
  let seq = -1;
  const receive = (event) => {
    try {
      const value = readQueueEvent(event.data);
      // 큐 이벤트는 매번 전체 상태를 담으므로 늦게 도착한 과거 상태만 버립니다.
      if (value.seq > seq) {
        seq = value.seq;
        callbacks.onSnapshot(value);
      }
    } catch (error) {
      callbacks.onError(error.message);
    }
  };
  QUEUE_EVENT_TYPES.forEach((type) => source.addEventListener(type, receive));
  source.addEventListener('open', () => {
    // 재연결 뒤 도착할 새 상태를 받기 위해 순번 기준을 되돌립니다.
    seq = -1;
    callbacks.onConnection('connected');
  });
  source.addEventListener('error', () => {
    callbacks.onConnection(source.readyState === 2 ? 'closed' : 'reconnecting');
  });
  return () => source.close();
}
