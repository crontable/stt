'use client';

import { useEffect, useState } from 'react';

import { subscribeQueue } from './queue-stream';

const EMPTY_QUEUE = { jobs: [], concurrency: 1, halted: false, queued: 0, active: 0 };
const CONNECTION_MESSAGES = {
  reconnecting: '대기열 연결이 끊겨 다시 연결하고 있습니다. 이미 접수한 작업은 그대로 처리됩니다.',
  closed: '대기열 연결이 닫혔습니다. 화면을 새로 고치면 현재 대기열을 다시 불러옵니다.',
};

export function useQueue() {
  const [snapshot, setSnapshot] = useState(EMPTY_QUEUE);
  const [connection, setConnection] = useState('connecting');
  const [readError, setReadError] = useState(null);

  useEffect(() => subscribeQueue({
    onSnapshot: (value) => {
      setSnapshot(value);
      setReadError(null);
    },
    onConnection: setConnection,
    onError: setReadError,
  }), []);

  return {
    ...snapshot,
    connection,
    notice: readError ?? CONNECTION_MESSAGES[connection] ?? null,
  };
}
