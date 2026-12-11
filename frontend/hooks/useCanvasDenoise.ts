import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { DenoiseImage } from '../wailsjs/go/core/App';
import type { CanvasImage } from '../types';
import { toImageRef } from '../utils/imageSource';

interface Options {
  images: CanvasImage[];
  setImages: Dispatch<SetStateAction<CanvasImage[]>>;
  paused: boolean;
  onCommit: (images: CanvasImage[]) => void;
}

interface Replacement {
  id: string;
  original: string;
  cleaned: string;
}

const feedbackDuration = 4000;

export default function useCanvasDenoise({ images, setImages, paused, onCommit }: Options) {
  const inFlight = useRef(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [replacement, setReplacement] = useState<Replacement | null>(null);
  const [feedback, setFeedback] = useState('');

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(''), feedbackDuration);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  useLayoutEffect(() => {
    if (!replacement || paused) return;
    const matches = (image: CanvasImage) => image.id === replacement.id && image.src === replacement.original;
    if (images.some(matches)) {
      const next = images.map(image => matches(image) ? { ...image, src: replacement.cleaned } : image);
      onCommit(next);
      setImages(next);
      setFeedback('透明去噪完成');
    }
    setReplacement(null);
    setBusyId(null);
    inFlight.current = false;
  }, [images, onCommit, paused, replacement, setImages]);

  const denoise = async (image: CanvasImage) => {
    if (inFlight.current || paused) return;
    inFlight.current = true;
    setBusyId(image.id);
    setFeedback('');
    try {
      const cleaned = await DenoiseImage(toImageRef(image.src));
      if (cleaned) {
        setReplacement({ id: image.id, original: image.src, cleaned });
        return;
      }
      setFeedback('没有可清理的透明噪点');
    } catch (error) {
      const detail = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
      setFeedback(detail || '透明去噪失败');
    }
    setBusyId(null);
    inFlight.current = false;
  };

  return { busyId, feedback, denoise };
}
