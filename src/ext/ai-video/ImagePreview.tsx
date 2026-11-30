import { useLayoutEffect, useRef, useState } from 'react';
import axios from 'axios';

function clipboardPng(url: string, image: HTMLImageElement): Promise<Blob> {
  if (url.endsWith('.png')) return axios.get<Blob>(url, { responseType: 'blob' }).then(response => response.data);
  // PNG can be pasted into applications that don't accept JPEG or WebP on the clipboard.
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext('2d')!.drawImage(image, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG encoding failed')), 'image/png'));
}

export function ImagePreview({ path, name, onClose, onImageError }: {
  path: string; name: string; onClose: () => void; onImageError: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState('');
  const url = '/api/ext/ai-video/' + path;
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);

  async function copy() {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': clipboardPng(url, image.current!) })]);
      setMessage('已复制图像');
    } catch {
      setMessage('复制失败，可在原图上使用右键菜单复制');
    }
  }
  async function reveal() {
    try {
      await axios.post(url + '/reveal');
      setMessage('已打开所在目录');
    } catch (error) {
      setMessage(axios.isAxiosError(error) && error.response?.data?.message || '无法打开所在目录');
    }
  }

  return <dialog ref={dialog} className="video-lightbox" aria-label="图片预览" onClose={onClose}
    onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}>
    <div className="video-preview-actions">
      <button disabled={!loaded} onClick={() => void copy()}>复制图像</button>
      <a href={url} download={name || path.split('/').pop()}>下载原图</a>
      <button onClick={() => void reveal()}>打开所在目录</button>
      <button aria-label="关闭图片预览" onClick={() => dialog.current?.close()}>关闭</button>
    </div>
    <img ref={image} src={url} alt={name} onLoad={() => setLoaded(true)} onError={onImageError}
      onContextMenu={event => event.stopPropagation()} />
    <output aria-live="polite">{message}</output>
  </dialog>;
}
