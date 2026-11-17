'use client';

import { useQueue } from '../client/use-queue';
import { useTranscription } from '../client/use-transcription';
import FilePanel from '../components/file-panel';
import JobPanel from '../components/job-panel';
import QueuePanel from '../components/queue-panel';
import ResultPanel from '../components/result-panel';

export default function Page() {
  const transcription = useTranscription();
  const queue = useQueue();
  const job = transcription.job?.id === transcription.jobId ? transcription.job : null;
  return (
    <main className="workspace">
      <header className="page-header">
        <p className="eyebrow">STT <span aria-hidden="true">/</span> LARGE-V3</p>
        <h1>음성 파일을 텍스트로</h1>
        <p className="page-description">파일을 여러 개 올리면 올린 순서대로 전사합니다.</p>
      </header>
      <FilePanel
        files={transcription.files}
        picking={transcription.picking}
        uploading={Boolean(transcription.uploadController)}
        uploadProgress={transcription.uploadProgress}
        uploadFailures={transcription.uploadFailures}
        notice={transcription.jobId ? null : transcription.notice}
        addFiles={transcription.addFiles}
        removeFile={transcription.removeFile}
        beginPicking={transcription.beginPicking}
        cancelPicking={transcription.cancelPicking}
        upload={transcription.upload}
        cancel={transcription.cancel}
      />
      <QueuePanel
        jobs={queue.jobs}
        concurrency={queue.concurrency}
        active={queue.active}
        queued={queue.queued}
        halted={queue.halted}
        notice={queue.notice}
        selectedId={transcription.jobId}
        select={transcription.view}
      />
      {transcription.jobId && (
        <JobPanel
          job={job}
          jobId={transcription.jobId}
          lookupError={transcription.lookupError}
          notice={transcription.notice}
          cancelling={transcription.cancelling}
          cancelRequested={transcription.cancelRequested}
          cancel={transcription.cancel}
          retry={transcription.retry}
          reset={transcription.closeJob}
        />
      )}
      {job && (
        <ResultPanel
          key={job.id}
          job={job}
          text={transcription.result ?? transcription.partialText}
          finalReady={transcription.result !== null}
          resultError={job.status === 'succeeded' && transcription.lookupError}
          reset={transcription.closeJob}
        />
      )}
      <footer className="page-footer">
        <p>접수한 작업은 전역 대기열에서 순서대로 처리하며, 브라우저 탭을 여러 개 띄워도 같은 순서를 유지합니다.</p>
        <p>서버를 재시작하면 대기열과 이전 작업 기록은 사라집니다. 완료한 텍스트 파일은 서버에 보관됩니다.</p>
      </footer>
    </main>
  );
}
