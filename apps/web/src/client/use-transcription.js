'use client';

import { useEffect, useReducer, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';

import { fileError, mergeFiles } from './file-input';
import { getJobId, getServerJobId, setJobId, subscribeJobUrl } from './job-url';
import { connectionError, requestJob, requestResult } from './transcription-api';
import { subscribeTranscription } from './transcription-stream';
import { uploadFiles } from './upload-queue';

const ACTIVE_STATUSES = ['accepted', 'running'];
const INITIAL_JOB_VIEW = {
  job: null,
  result: null,
  partialText: '',
  connection: 'idle',
  notice: null,
  lookupError: null,
  cancelling: false,
  cancelRequested: false,
};
const INITIAL_STATE = {
  ...INITIAL_JOB_VIEW,
  files: [],
  picking: false,
  uploadController: null,
  uploadProgress: null,
  uploadFailures: [],
  retryVersion: 0,
};

function jobUpdate(state, job) {
  const sameJob = state.job?.id === job.id;
  return {
    job,
    lookupError: null,
    notice: sameJob ? state.notice : null,
    result: sameJob ? state.result : null,
    partialText: sameJob ? state.partialText : '',
    cancelling: sameJob && state.cancelling,
    cancelRequested: sameJob && ACTIVE_STATUSES.includes(job.status) && state.cancelRequested,
  };
}

function progressUpdate(state, action) {
  if (state.uploadController !== action.controller) {
    return {};
  }
  // 다음 파일로 넘어가면 경과 시간을 그 파일 기준으로 다시 잽니다.
  const moved = state.uploadProgress?.order !== action.progress.order;
  const startedAt = moved ? new Date().toISOString() : state.uploadProgress.startedAt;
  return { uploadProgress: { ...state.uploadProgress, ...action.progress, startedAt } };
}

function reducer(state, action) {
  const updates = {
    picking: () => ({ picking: action.value }),
    addFiles: () => ({ files: mergeFiles(state.files, action.files), picking: false, notice: null, uploadFailures: [] }),
    removeFile: () => ({ files: state.files.filter((file) => file !== action.file) }),
    uploadStart: () => ({
      uploadController: action.controller,
      uploadProgress: action.progress,
      uploadFailures: [],
      notice: null,
      lookupError: null,
    }),
    uploadProgress: () => progressUpdate(state, action),
    uploaded: () => ({ files: state.files.filter((file) => file !== action.file) }),
    uploadFailure: () => ({ uploadFailures: [...state.uploadFailures, action.failure] }),
    uploadDone: () => (state.uploadController === action.controller
      ? { uploadController: null, uploadProgress: null, notice: action.notice }
      : {}),
    job: () => jobUpdate(state, action.job),
    stream: () => ({ ...jobUpdate(state, action.transcript.job), partialText: action.transcript.text }),
    result: () => (state.job?.id === action.id ? { result: action.result } : {}),
    resultLoading: () => ({ result: null }),
    connection: () => ({
      connection: action.value,
      lookupError: action.value === 'reconnecting'
        ? '전사 연결이 끊겨 다시 연결하고 있습니다. 이미 받은 텍스트는 유지됩니다.' : null,
    }),
    notice: () => ({ notice: action.message }),
    lookupError: () => ({ lookupError: action.message }),
    cancelling: () => ({ cancelling: action.value }),
    cancelRequested: () => ({ cancelRequested: action.value }),
    retry: () => ({ lookupError: null, retryVersion: state.retryVersion + 1 }),
    closeJob: () => ({ ...INITIAL_JOB_VIEW }),
  };
  return { ...state, ...updates[action.type]() };
}

function uploadNotice({ ready, uploaded, aborted }) {
  if (aborted) {
    return `업로드를 취소했습니다. ${uploaded.length}개를 접수했고 서버가 남은 부분 파일을 정리합니다.`;
  }
  if (uploaded.length < ready.length) {
    return `${ready.length}개 중 ${uploaded.length}개를 접수했습니다. 접수하지 못한 파일은 아래 안내를 확인해 주세요.`;
  }
  return null;
}

async function runUpload(state, dispatch) {
  const ready = state.files.filter((file) => !fileError(file));
  if (!ready.length || state.picking || state.uploadController) {
    return;
  }
  const controller = new AbortController();
  // 파일 전송이 시작되기 전에 업로드 상태와 취소 버튼을 DOM에 반영합니다.
  flushSync(() => dispatch({
    type: 'uploadStart',
    controller,
    progress: {
      loaded: 0,
      total: ready[0].size,
      sent: false,
      startedAt: new Date().toISOString(),
      name: ready[0].name,
      order: 1,
      count: ready.length,
    },
  }));
  const uploaded = await uploadFiles({
    files: ready,
    signal: controller.signal,
    onProgress: (progress) => dispatch({ type: 'uploadProgress', controller, progress }),
    onUploaded: (file) => dispatch({ type: 'uploaded', file }),
    onFailure: (file, error) => dispatch({
      type: 'uploadFailure',
      failure: {
        name: file.name,
        message: connectionError(error, '파일을 올리지 못했습니다. 서버 연결을 확인하고 다시 시작해 주세요.'),
      },
    }),
  });
  // 보고 있는 작업이 없을 때만 새로 접수한 첫 작업으로 화면을 옮깁니다.
  if (uploaded.length && !getJobId()) {
    setJobId(uploaded[0].id);
  }
  dispatch({
    type: 'uploadDone',
    controller,
    notice: uploadNotice({ ready, uploaded, aborted: controller.signal.aborted }),
  });
}

async function runCancel(state, dispatch, jobId) {
  dispatch({ type: 'cancelling', value: true });
  dispatch({ type: 'notice', message: null });
  try {
    const job = await requestJob(`/api/transcriptions/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
    if (getJobId() === jobId) {
      dispatch({ type: 'job', job });
      dispatch({ type: 'cancelRequested', value: ACTIVE_STATUSES.includes(job.status) });
      if (!['connected', 'connecting', 'reconnecting'].includes(state.connection)) {
        dispatch({ type: 'retry' });
      }
    }
  } catch (error) {
    if (getJobId() === jobId) {
      dispatch({ type: 'notice', message: connectionError(error, '취소를 요청하지 못했습니다. 서버 연결을 확인한 뒤 다시 요청해 주세요.') });
    }
  } finally {
    if (getJobId() === jobId) {
      dispatch({ type: 'cancelling', value: false });
    }
  }
}

export function useTranscription() {
  const [state, dispatch] = useReducer(reducer, INITIAL_STATE);
  const jobId = useSyncExternalStore(subscribeJobUrl, getJobId, getServerJobId);
  const eventsUrl = state.job?.id === jobId && state.job.eventsUrl
    ? state.job.eventsUrl : `/api/transcriptions/${encodeURIComponent(jobId)}/events`;

  useEffect(() => {
    if (!jobId) {
      return undefined;
    }
    return subscribeTranscription(jobId, {
      onUpdate: (transcript) => dispatch({ type: 'stream', transcript }),
      onJob: (job) => dispatch({ type: 'job', job }),
      onResult: (id, result) => dispatch({ type: 'result', id, result }),
      onResultLoading: () => dispatch({ type: 'resultLoading' }),
      onConnection: (value) => dispatch({ type: 'connection', value }),
      onError: (message) => dispatch({ type: 'lookupError', message }),
    }, {
      isCurrent: () => getJobId() === jobId,
      eventsUrl,
      loadJob: requestJob,
      loadResult: requestResult,
      formatError: connectionError,
    });
  }, [eventsUrl, jobId, state.retryVersion]);

  function cancel() {
    if (state.uploadController) {
      state.uploadController.abort();
      return;
    }
    if (jobId && !state.cancelling) {
      runCancel(state, dispatch, jobId);
    }
  }

  function closeJob() {
    setJobId('');
    dispatch({ type: 'closeJob' });
  }

  function beginPicking() {
    // 기본 파일 선택 창이 열리기 전에 선택 대기 안내를 DOM에 반영합니다.
    flushSync(() => dispatch({ type: 'picking', value: true }));
  }

  return {
    ...state,
    jobId,
    addFiles: (files) => dispatch({ type: 'addFiles', files }),
    removeFile: (file) => dispatch({ type: 'removeFile', file }),
    beginPicking,
    cancelPicking: () => dispatch({ type: 'picking', value: false }),
    retry: () => dispatch({ type: 'retry' }),
    view: (id) => setJobId(id),
    upload: () => runUpload(state, dispatch),
    cancel,
    closeJob,
  };
}
