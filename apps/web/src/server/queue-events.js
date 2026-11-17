function closeSubscriber(subscribers, key, reason) {
  const subscriber = subscribers.get(key);
  subscribers.delete(key);
  try {
    subscriber?.onClose(reason);
  } catch {
    // 브라우저의 전송·종료 오류는 큐 운영에 전달하지 않습니다.
  }
}

function deliver(subscribers, key, event) {
  try {
    subscribers.get(key)?.onEvent(event);
  } catch {
    closeSubscriber(subscribers, key, 'error');
  }
}

export function createQueueEvents({ getSnapshot }) {
  const subscribers = new Map();
  let sequence = 0;
  const publish = (type) => {
    sequence += 1;
    const event = { type, data: { ...getSnapshot(), seq: sequence } };
    [...subscribers.keys()].forEach((key) => deliver(subscribers, key, event));
    return event;
  };
  return {
    // 큐는 되돌아볼 과거 상태가 없으므로 현재 상태만 모든 구독자에게 보냅니다.
    changed: () => { publish('queue'); },
    close: (reason = 'shutdown') => {
      [...subscribers.keys()].forEach((key) => closeSubscriber(subscribers, key, reason));
    },
    subscribe: ({ onEvent, onClose = () => {} }) => {
      const key = Symbol('queue-subscription');
      sequence += 1;
      // 등록과 초기 전송 사이에 비동기 대기를 두지 않아 연결 직후의 큐 상태를 그대로 전달합니다.
      subscribers.set(key, { onEvent, onClose });
      deliver(subscribers, key, { type: 'snapshot', data: { ...getSnapshot(), seq: sequence } });
      return () => { subscribers.delete(key); };
    },
  };
}
