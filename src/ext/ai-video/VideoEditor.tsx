import { useCallback, useEffect, useMemo } from 'react';
import type { Editor } from '../../view/editor-store.js';
import type { Autosave } from '../../runtime/client/autosave.js';
import { ReactFlowProvider } from '@xyflow/react';
import { DefaultEditor } from '../../view/default-editor.js';
import { createVideoNode, connectVideo } from './actions.js';
import { namespace, videoData, type VideoData } from './model.js';
import { VideoNode, VideoDetails } from './components.js';
import { useVideoImages, VideoImages } from './images.js';
import { VideoInputs } from './input-view.js';
import './styles.css';

type Props = { editor: Editor; saver: Autosave; initialNodeId?: string };

export function VideoEditor(props: Props) {
  return <VideoImages session={props.editor.session}><VideoInputs session={props.editor.session}><VideoCanvas {...props} /></VideoInputs></VideoImages>;
}

function VideoCanvas({ editor, saver, initialNodeId }: Props) {
  const { active, replaceImage } = useVideoImages();
  useEffect(() => {
    async function paste(event: ClipboardEvent) {
      if (event.defaultPrevented || (event.target instanceof Element
        && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), dialog, [role="dialog"]'))) return;
      const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'));
      if (!files.length) return;
      const state = editor.getState();
      if (!state.loaded || state.loading) return;
      const targets = state.selectedNodes.filter(id => videoData(state, id)?.kind === 'image');
      if (!targets.length) return;
      event.preventDefault();
      if (targets.length > 1 || files.length > 1) {
        editor.session.setState({ editMessage: targets.length > 1 ? '请选择一个图片节点后再粘贴' : '请一次粘贴一张图片' });
        return;
      }
      editor.session.setState({ editMessage: null });
      const message = await replaceImage(targets[0], files[0]);
      if (message) editor.session.setState({ editMessage: message });
    }
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, [editor, replaceImage]);
  const renderNode = useCallback(({ id }: { id: string }) => <VideoNode nodeId={id} session={editor.session} />, [editor]);
  const renderDetails = useCallback(({ nodes, edges }: { nodes: string[]; edges: string[] }) =>
    nodes.length === 1 && !edges.length ? <VideoDetails nodeId={nodes[0]} session={editor.session} /> : null, [editor]);
  const nodeActions = useMemo(() => (['image', 'prompt', 'output'] as VideoData['kind'][]).map(kind => ({
    label: { image: '新增图片', prompt: '新增提示词', output: '新增配置' }[kind],
    create(position: { x: number; y: number }) {
      const id = createVideoNode(editor.session, kind, position);
      if (id) editor.getState().select([id], []);
    },
  })), [editor]);
  return <ReactFlowProvider>
    <DefaultEditor editor={editor} saver={saver} initialNodeId={initialNodeId} namespace={namespace} activity={active ? '图片处理中' : undefined}
      renderNode={renderNode} renderDetails={renderDetails} nodeActions={nodeActions}
      onConnect={(source, target) => connectVideo(editor.session, source, target)} />
  </ReactFlowProvider>;
}
