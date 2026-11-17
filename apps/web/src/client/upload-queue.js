import { uploadFile } from './upload-file';

// 선택 순서가 그대로 대기열 순서가 되도록 파일을 한 건씩 차례로 올립니다.
export function uploadFiles({ files, signal, onProgress, onUploaded, onFailure }) {
  return files.reduce(async (previous, file, index) => {
    const uploaded = await previous;
    if (signal.aborted) {
      return uploaded;
    }
    try {
      const job = await uploadFile(file, signal, (progress) => onProgress({
        ...progress,
        name: file.name,
        order: index + 1,
        count: files.length,
      }));
      onUploaded(file, job);
      return [...uploaded, job];
    } catch (error) {
      // 한 파일의 실패가 남은 파일의 접수를 막지 않습니다.
      onFailure(file, error);
      return uploaded;
    }
  }, Promise.resolve([]));
}
