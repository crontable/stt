import ElapsedTime from './elapsed-time';
import { FILE_ACCEPT, fileError, formatFileSize, SUPPORTED_EXTENSIONS } from '../client/file-input';

function UploadProgress({ progress, cancel }) {
  const percent = Math.floor((progress.loaded / progress.total) * 100);
  const order = progress.count > 1 ? `${progress.count}개 중 ${progress.order}번째 · ` : '';
  return (
    <div className="upload-progress">
      <div className="upload-status-row">
        <p role="status">
          <span className="activity-dot" aria-hidden="true" />
          {order}
          {progress.sent ? '파일 전송이 끝났습니다. 서버의 저장·접수를 기다리고 있습니다.' : '파일을 서버로 올리고 있습니다.'}
        </p>
        <button className="button secondary" type="button" onClick={cancel}>업로드 취소</button>
      </div>
      <progress aria-label="파일 업로드 진행률" max={progress.total} value={progress.loaded} />
      <p className="upload-detail">
        {progress.name} · {formatFileSize(progress.loaded)} / {formatFileSize(progress.total)} · {percent}% · 경과 <ElapsedTime startedAt={progress.startedAt} />
      </p>
      <p className="upload-help">대용량 파일은 업로드 준비와 전송에 시간이 걸릴 수 있습니다. 올린 파일부터 차례로 대기열에 들어갑니다.</p>
    </div>
  );
}

function SelectedFiles({ files, removeFile, uploading }) {
  return (
    <ul className="selected-files">
      {files.map((file) => {
        const invalid = fileError(file);
        return (
          <li key={`${file.name}\u0000${file.size}\u0000${file.lastModified}`} className={invalid ? 'selected-file invalid' : 'selected-file'}>
            <span className="filename">{file.name}</span>
            <span className="file-size">{formatFileSize(file.size)}</span>
            {invalid && <span className="validation-message" role="alert">{invalid}</span>}
            <button className="text-button" type="button" onClick={() => removeFile(file)} disabled={uploading}>
              목록에서 빼기
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export default function FilePanel({
  files,
  picking,
  uploading,
  uploadProgress,
  uploadFailures,
  notice,
  addFiles,
  removeFile,
  beginPicking,
  cancelPicking,
  upload,
  cancel,
}) {
  const ready = files.filter((file) => !fileError(file));

  function attachCancelListener(input) {
    if (!input) {
      return undefined;
    }
    // React는 파일 입력의 cancel을 직접 듣지 않으므로 실제 입력 요소에 연결합니다.
    input.addEventListener('cancel', cancelPicking);
    return () => input.removeEventListener('cancel', cancelPicking);
  }

  return (
    <section className="panel" aria-labelledby="file-heading">
      <div className="panel-heading">
        <span className="step-number" aria-hidden="true">1</span>
        <h2 id="file-heading">음성 파일 선택</h2>
      </div>
      <label className={`file-picker${uploading ? ' is-disabled' : ''}`} htmlFor="audio-file">
        <span className="file-picker-icon" aria-hidden="true">↑</span>
        <span className="file-picker-text">
          <strong>{files.length ? '파일 더 선택' : '파일 선택'}</strong>
          <span>이 기기에 있는 음성 또는 영상 파일을 한 개 이상</span>
        </span>
        <input
          // 목록에서 뺀 파일을 곧바로 다시 고를 수 있도록 선택 개수가 바뀌면 입력을 새로 만듭니다.
          key={files.length}
          id="audio-file"
          ref={attachCancelListener}
          type="file"
          multiple
          accept={FILE_ACCEPT}
          disabled={uploading}
          aria-busy={picking}
          aria-describedby="file-formats file-limit file-picking"
          onClick={beginPicking}
          onChange={(event) => addFiles([...event.target.files])}
        />
      </label>
      <div className="file-help">
        <p id="file-formats">{SUPPORTED_EXTENSIONS.map((extension) => extension.toUpperCase()).join(' · ')}</p>
        <p id="file-limit">한 파일 최대 512 MiB · large-v3 모델 · 선택한 순서대로 전사</p>
      </div>
      {picking && <p id="file-picking" className="notice" role="status">파일 선택 반영을 기다리고 있습니다. 대용량 파일은 브라우저에 반영될 때까지 시간이 걸릴 수 있습니다.</p>}
      {files.length > 0 && <SelectedFiles files={files} removeFile={removeFile} uploading={uploading} />}
      {uploadFailures.map((failure) => (
        <p key={failure.name} className="notice error" role="alert">{failure.name}: {failure.message}</p>
      ))}
      {notice && <p className="notice" role="status">{notice}</p>}
      {uploading ? (
        <UploadProgress progress={uploadProgress} cancel={cancel} />
      ) : (
        <button className="button primary full-width" type="button" disabled={picking || !ready.length} onClick={upload}>
          {ready.length > 1 ? `${ready.length}개 전사 시작` : '전사 시작'}
        </button>
      )}
    </section>
  );
}
