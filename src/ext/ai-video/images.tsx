import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import axios from 'axios';
import type { SessionStore } from '../../runtime/client/session.js';
import { chooseImage, videoData } from './model.js';
import { updateVideoNode } from './actions.js';
import type { ReadImageStatus } from './inputs.js';

type ImageOperation = 'uploading' | 'generating';
type Transfer = ImageOperation | { message: string };
type Replacement = File | { useReference: boolean };
type Asset = { path: string; name: string };
type ImageRead = { path: string; readable: boolean };
const ImageContext = createContext<{
  active: boolean;
  transfers: ReadonlyMap<string, Transfer>;
  imageStatus: ReadImageStatus;
  report: (nodeId: string, read: ImageRead | null) => void;
  replaceImage: (nodeId: string, input: Replacement) => Promise<string | undefined>;
  cancel: (nodeId: string) => void;
} | null>(null);

export function VideoImages({ session, children }: { session: SessionStore; children: ReactNode }) {
  const [transfers, setTransfers] = useState(() => new Map<string, Transfer>());
  const mark = useCallback((nodeId: string, operation: Transfer | null) => {
    setTransfers(previous => {
      if ((previous.get(nodeId) ?? null) === operation) return previous;
      const next = new Map(previous);
      if (operation) next.set(nodeId, operation);
      else next.delete(nodeId);
      return next;
    });
  }, []);
  const requests = useRef(new Map<string, AbortController>());
  const cancel = useCallback((nodeId: string) => {
    requests.current.get(nodeId)?.abort();
    mark(nodeId, null);
  }, [mark]);
  const replaceImage = useCallback(async (nodeId: string, input: Replacement) => {
    const state = session.getState();
    const data = videoData(state, nodeId);
    if (!state.loaded || state.loading || data?.kind !== 'image') return;
    if (requests.current.has(nodeId)) return '图片处理中，请稍后再试';
    const upload = input instanceof File;
    if (upload && input.size > 20 * 1024 * 1024) {
      mark(nodeId, { message: '图片不能超过 20 MB' });
      return;
    }
    const controller = new AbortController();
    requests.current.set(nodeId, controller);
    mark(nodeId, upload ? 'uploading' : 'generating');
    let error: string | undefined;
    try {
      let asset: Asset;
      if (upload) {
        const bitmap = await createImageBitmap(input);
        bitmap.close();
        const response = await axios.post<Asset>('/api/ext/ai-video/images', input, {
          params: { name: input.name || 'clipboard.png' }, headers: { 'Content-Type': 'application/octet-stream' }, signal: controller.signal, timeout: 60000,
        });
        asset = response.data;
      } else {
        const response = await axios.post<Asset>('/api/ext/ai-video/images/generate', {
          prompt: data.prompt.trim(), options: data.options, reference: input.useReference ? data.path : undefined,
        }, { signal: controller.signal });
        asset = response.data;
      }
      if (controller.signal.aborted) return;
      const current = videoData(session.getState(), nodeId);
      if (current?.kind !== 'image' || current.path !== data.path) error = '当前图片已更换，本次结果未应用';
      else updateVideoNode(session, nodeId, chooseImage(current, { ...asset, source: upload ? 'upload' : 'generated' }));
    } catch (cause) {
      if (controller.signal.aborted) return;
      const fallback = upload ? '上传失败，请检查图片后重试' : '生成失败，请重试';
      error = axios.isAxiosError<{ message?: string }>(cause) ? cause.response?.data?.message || fallback : fallback;
    } finally {
      requests.current.delete(nodeId);
      mark(nodeId, error ? { message: error } : null);
    }
  }, [session, mark]);

  const [reads, setReads] = useState(() => new Map<string, ImageRead>());
  const report = useCallback((nodeId: string, read: ImageRead | null) => {
    setReads(previous => {
      const last = previous.get(nodeId);
      if (last?.path === read?.path && last?.readable === read?.readable) return previous;
      const next = new Map(previous);
      if (read) next.set(nodeId, read);
      else next.delete(nodeId);
      return next;
    });
  }, []);
  const imageStatus = useCallback<ReadImageStatus>((nodeId, path) => {
    const transfer = transfers.get(nodeId);
    if (typeof transfer === 'string') return transfer;
    const read = reads.get(nodeId);
    if (!read || read.path !== path) return 'loading';
    return read.readable ? 'ready' : 'unavailable';
  }, [transfers, reads]);
  const active = Array.from(transfers.values()).some(transfer => typeof transfer === 'string');
  useEffect(() => {
    if (!active) return;
    function beforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [active]);
  return <ImageContext.Provider value={{ active, transfers, replaceImage, cancel, imageStatus, report }}>{children}</ImageContext.Provider>;
}

export function useVideoImages() {
  const images = useContext(ImageContext);
  if (!images) throw new Error('VideoImages provider required');
  return images;
}
