import ElapsedTime from './elapsed-time';
import { formatFileSize } from '../client/file-input';

const ACTIVE_STATUSES = ['accepted', 'running'];
const STATUS_LABELS = {
  accepted: '접수 완료',
  running: '처리 중',
  succeeded: '전사 완료',
  failed: '전사 실패',
  cancelled: '취소 완료',
};

function queueLabel(job) {
  if (job.cleanupRequired) {
    return '정리 확인 필요';
  }
  if (job.queuePosition !== null) {
    return `대기 ${job.queuePosition}번째`;
  }
  if (job.status === 'accepted' && job.stage === 'preparing') {
    return '올리는 중';
  }
  return STATUS_LABELS[job.status] ?? job.status;
}

function QueueItem({ job, selected, select }) {
  const active = ACTIVE_STATUSES.includes(job.status);
  return (
    <li className={`queue-item${selected ? ' is-selected' : ''}`}>
      <button
        className="queue-item-select"
        type="button"
        onClick={() => select(job.id)}
        aria-current={selected ? 'true' : undefined}
      >
        <span className="filename">{job.name}</span>
        <span className={`status-badge status-${job.status}`}>{queueLabel(job)}</span>
      </button>
      <div className="queue-item-details">
        <span>{formatFileSize(job.size)}</span>
        <span>경과 <ElapsedTime startedAt={job.createdAt} finishedAt={active ? null : job.updatedAt} /></span>
      </div>
    </li>
  );
}

export default function QueuePanel({ jobs, concurrency, active, queued, halted, notice, selectedId, select }) {
  return (
    <section className="panel" aria-labelledby="queue-heading">
      <div className="panel-heading">
        <span className="step-number" aria-hidden="true">2</span>
        <h2 id="queue-heading">전사 대기열</h2>
      </div>
      <p className="queue-summary" role="status">
        전체 {jobs.length}건 · 처리 중 {active}건 · 대기 {queued}건 · 동시 처리 {concurrency}건
      </p>
      {halted && (
        <p className="notice error" role="alert">
          자원 정리를 확인하지 못해 새 전사를 시작하지 않습니다. 접수는 계속 받으며, 운영자가 서버의 프로세스와 파일 상태를 확인한 뒤 서버를 다시 실행해야 남은 작업을 처리합니다.
        </p>
      )}
      {notice && <p className="notice" role="status">{notice}</p>}
      {jobs.length === 0 ? (
        <p className="queue-empty">아직 접수한 작업이 없습니다. 위에서 파일을 선택해 전사를 시작하세요.</p>
      ) : (
        <ul className="queue-list">
          {jobs.map((job) => (
            <QueueItem key={job.id} job={job} selected={job.id === selectedId} select={select} />
          ))}
        </ul>
      )}
      <p className="queue-help">
        다른 브라우저 탭에서 올린 작업도 같은 대기열에 함께 표시되며, 접수한 순서대로 처리합니다.
      </p>
    </section>
  );
}
