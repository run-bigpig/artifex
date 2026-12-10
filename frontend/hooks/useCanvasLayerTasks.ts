import { useEffect, useRef, useState } from 'react';
import { v4 as uuid } from 'uuid';
import type { CanvasLayerResult, ChatMessage, Point } from '../types';
import type { types } from '../wailsjs/go/models';
import { decomposeImageCancellable } from '../services/aiService';
import { storeImage } from '../services/imageService';
import { composeLayerImage } from '../utils/layerImages';
import { ensureDataUrl, isDataUrl, isImageRef, toImageRef } from '../utils/imageSource';
import { errorMessage } from '../utils/errorMessage';

interface ActiveTask {
  id: string;
  abort?: () => void;
}

async function prepareImage(source: string) {
  const ref = toImageRef(source);
  if (isImageRef(ref)) return ref;
  return storeImage(isDataUrl(ref) ? ref : await ensureDataUrl(ref));
}

export function useCanvasLayerTasks(onMessage: (id: string, update: Pick<ChatMessage, 'type' | 'text' | 'images' | 'layerResult'>) => void) {
  const [results, setResults] = useState<CanvasLayerResult[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const active = useRef<ActiveTask | null>(null);
  useEffect(() => () => {
    active.current?.abort?.();
    active.current = null;
  }, []);

  const run = async (job: ActiveTask, input: types.LayerDecompositionRequest, position: Point) => {
    try {
      const source = await prepareImage(input.image);
      if (active.current !== job) return;
      const request = decomposeImageCancellable({ ...input, image: source });
      job.abort = request.abort;
      const layers = await request.promise;
      if (active.current !== job) return;
      job.abort = undefined;
      const preview = await composeLayerImage(layers.map(layer => layer.src)).then(storeImage).catch(() => undefined);
      if (active.current !== job) return;
      const layerResult = { source, layers };
      setResults(prev => [...prev, { id: job.id, ...position, ...layerResult }]);
      onMessage(job.id, {
        type: 'text', layerResult, images: preview ? [preview] : undefined,
        text: preview ? '分层成功' : '分层成功，合成图生成失败。可在画布查看图层。',
      });
    } catch (error) {
      if (active.current === job) {
        onMessage(job.id, { type: 'error', text: `分层失败：${errorMessage(error)}` });
      }
    } finally {
      if (active.current === job) {
        active.current = null;
        setIsRunning(false);
      }
    }
  };

  const start = (input: types.LayerDecompositionRequest, position: Point) => {
    if (active.current) return null;
    const job = { id: uuid() };
    active.current = job;
    setIsRunning(true);
    void run(job, input, position);
    return job.id;
  };
  const cancel = () => {
    const job = active.current;
    if (!job) return;
    active.current = null;
    job.abort?.();
    setIsRunning(false);
    onMessage(job.id, { type: 'text', text: '分层已取消' });
  };

  return {
    results, setResults, isRunning, start, cancel,
    remove: (id: string) => setResults(prev => prev.filter(item => item.id !== id)),
    move: (id: string, position: Point) => setResults(prev => prev.map(item => item.id === id ? { ...item, ...position } : item)),
  };
}
