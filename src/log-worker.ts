import { processChunk, type LogRequest } from './log-reader';

self.onmessage = ({ data }: MessageEvent<LogRequest>) => {
  try { self.postMessage(processChunk(data)); }
  catch { self.postMessage({ id: data.id, error: 'decode' }); }
};
