import React, { useEffect, useRef, useState } from 'react';
import { Layers, Loader2, Paperclip, Sparkles, Square, X } from 'lucide-react';
import type { CanvasImage } from '../types';
import type { AISettings } from '../types/settings';
import type { types } from '../wailsjs/go/models';
import { rewriteLayerInstructionsCancellable } from '../services/aiService';
import { ensureDataUrl, isDataUrl, isImageRef, normalizeImageSrc, toImageRef } from '../utils/imageSource';
import { resolveLayerModelChoice, type LayerModelChoice } from '../utils/layerModels';
import OperationModels from './OperationModels';
import './LayerDecomposition.css';

type Dimensions = Pick<types.LayerDecompositionRequest, 'width' | 'height'>;
type LayerRecognitionTarget = Required<Pick<types.LayerDecompositionRequest, 'intentProvider' | 'intentModel'>>;
type LayerOutput = Pick<types.LayerDecompositionRequest, 'imageSize' | 'layerCount'>;

interface LayerComposerProps {
  ai: AISettings | null;
  source: string | null;
  onSourceChange: (source: string | null) => void;
  instructions: string;
  onInstructionsChange: (text: string) => void;
  images: CanvasImage[];
  onSubmit: (input: types.LayerDecompositionRequest) => boolean;
  isRunning: boolean;
  blocked: boolean;
  onCancel: () => void;
}

function startLayerRewrite(input: types.LayerDecompositionRequest) {
  let cancelled = false;
  let abort: (() => void) | undefined;
  const run = async () => {
    const ref = toImageRef(input.image);
    const image = isDataUrl(ref) || isImageRef(ref) ? ref : await ensureDataUrl(ref);
    if (cancelled) return null;
    const request = rewriteLayerInstructionsCancellable({ ...input, image });
    abort = request.abort;
    return request.promise;
  };
  return {
    promise: run(),
    cancel: () => { cancelled = true; abort?.(); },
  };
}

function useLayerRequest({ source, instructions }: LayerComposerProps, target: LayerRecognitionTarget | null) {
  const [busy, setBusy] = useState(false);
  const [suggestion, setSuggestion] = useState('');
  const [error, setError] = useState('');
  const job = useRef<ReturnType<typeof startLayerRewrite> | null>(null);
  const abortActive = () => {
    const active = job.current;
    job.current = null;
    active?.cancel();
  };
  useEffect(() => {
    setBusy(false);
    setSuggestion('');
    setError('');
    return abortActive;
  }, [source, instructions, target?.intentProvider, target?.intentModel]);

  const rewrite = async (dimensions: Dimensions | null) => {
    if (!source || !dimensions || !target || job.current) return;
    const active = startLayerRewrite({ image: source, instructions: instructions.trim(), ...dimensions, ...target });
    job.current = active;
    setBusy(true);
    setSuggestion('');
    setError('');
    try {
      const response = await active.promise;
      if (job.current !== active || !response) return;
      setSuggestion(response);
    } catch (err) {
      if (job.current === active) setError(String(err));
    } finally {
      if (job.current === active) {
        job.current = null;
        setBusy(false);
      }
    }
  };
  return {
    busy, suggestion, setSuggestion, error, setError, rewrite,
    cancel: () => { abortActive(); setBusy(false); },
  };
}

function useLayerSource({ source, onSourceChange, images }: LayerComposerProps) {
  const [imageSize, setImageSize] = useState<(Dimensions & { src: string }) | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileReader = useRef<FileReader | null>(null);
  useEffect(() => () => fileReader.current?.abort(), [source]);

  const readFile = (file: File | undefined, onError: (error: string) => void) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      onError('请选择图片文件。');
      return;
    }
    fileReader.current?.abort();
    const reader = new FileReader();
    fileReader.current = reader;
    reader.onload = () => onSourceChange(reader.result as string);
    reader.onerror = () => onError('无法读取这张图片。');
    reader.readAsDataURL(file);
  };
  const dropImage = (transfer: DataTransfer, onError: (error: string) => void) => {
    const canvasId = transfer.getData('application/canvas-image');
    const image = images.find(item => item.id === canvasId);
    if (image) {
      fileReader.current?.abort();
      onSourceChange(image.src);
    } else {
      readFile(transfer.files[0], onError);
    }
  };
  return {
    dimensions: imageSize?.src === source ? { width: imageSize.width, height: imageSize.height } : null,
    dragging, setDragging, readFile, dropImage,
    setDimensions: (img: HTMLImageElement) => {
      if (source) setImageSize({ src: source, width: img.naturalWidth, height: img.naturalHeight });
    },
    clearDimensions: () => setImageSize(null),
    remove: () => { fileReader.current?.abort(); onSourceChange(null); },
  };
}

function LayerSourceThumbnail({ source, image, request, locked }: {
  source: string;
  image: ReturnType<typeof useLayerSource>;
  request: ReturnType<typeof useLayerRequest>;
  locked: boolean;
}) {
  return <div className="layer-source">
    <img key={source} src={normalizeImageSrc(source)} alt="分层源图"
      onLoad={e => image.setDimensions(e.currentTarget)}
      onError={() => { image.clearDimensions(); request.setError('无法加载分层源图。'); }} />
    <span>源图 {image.dimensions && `· ${image.dimensions.width} × ${image.dimensions.height}`}</span>
    <button type="button" aria-label="移除分层源图" title="移除分层源图" disabled={locked}
      onClick={image.remove}><X size={16} /></button>
  </div>;
}

function LayerToolbar({ image, request, picker, modelReady, canRewrite, locked, isRunning, onCancel }: {
  image: ReturnType<typeof useLayerSource>;
  request: ReturnType<typeof useLayerRequest>;
  picker: React.ReactNode;
  modelReady: boolean;
  canRewrite: boolean;
  locked: boolean;
  isRunning: boolean;
  onCancel: () => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const canRun = modelReady && !!image.dimensions;
  return <div className="layer-toolbar">
    <input type="file" ref={fileInput} hidden accept="image/*" onChange={e => {
      image.readFile(e.target.files?.[0], request.setError);
      e.target.value = '';
    }} />
    <button type="button" aria-label="选择分层源图" title="选择分层源图" disabled={locked}
      onClick={() => fileInput.current?.click()}><Paperclip size={18} /></button>
    {picker}
    {request.busy ? <>
      <span role="status"><Loader2 className="animate-spin" size={15} />正在改写…</span>
      <button type="button" onClick={e => { e.preventDefault(); request.cancel(); }}>取消请求</button>
    </> : <>
      <button type="button" disabled={locked || !image.dimensions || !canRewrite} onClick={() => void request.rewrite(image.dimensions)}>
        <Sparkles size={15} />智能改写
      </button>
      <button type="submit" className="layer-primary" disabled={locked || !canRun} aria-busy={isRunning}>
        {isRunning ? <><Loader2 size={16} className="animate-spin" />正在分层…</> : <><Layers size={16} />开始分层</>}
      </button>
      {isRunning && <button type="button" aria-label="取消分层" title="取消分层" onClick={onCancel}>
        <Square size={15} />
      </button>}
    </>}
  </div>;
}

function LayerOutputSettings({ output, onChange }: {
  output: LayerOutput;
  onChange: React.Dispatch<React.SetStateAction<LayerOutput>>;
}) {
  return <>
    <fieldset className="composer-config__field">
      <legend>分辨率</legend>
      <div className="composer-config__choices" role="group" aria-label="分层分辨率">
        {['1K', '2K'].map(size => <button type="button" key={size} aria-pressed={size === output.imageSize}
          onClick={() => onChange(prev => ({ ...prev, imageSize: size }))}>{size}</button>)}
      </div>
    </fieldset>
    <fieldset className="composer-config__field">
      <legend>目标层数（含背景）</legend>
      <div className="composer-config__choices" role="group" aria-label="目标层数">
        {[0, 3, 4, 5, 6].map(count => <button type="button" key={count} aria-pressed={count === output.layerCount}
          onClick={() => onChange(prev => ({ ...prev, layerCount: count }))}>{count || '自动'}</button>)}
      </div>
    </fieldset>
  </>;
}

export default function LayerComposer(props: LayerComposerProps) {
  const { ai, source, instructions, onInstructionsChange, onSubmit, isRunning, blocked, onCancel } = props;
  const [choice, setChoice] = useState<LayerModelChoice>({});
  const [output, setOutput] = useState<LayerOutput>({ imageSize: '2K', layerCount: 0 });
  const { connection, model, intentConnection, intentModel } = resolveLayerModelChoice(ai, choice);
  const target = connection?.enabled && model?.enabled
    ? { provider: connection.id, model: model.modelId }
    : null;
  const recognitionTarget = intentConnection?.enabled && intentModel?.enabled
    ? { intentProvider: intentConnection.id, intentModel: intentModel.modelId }
    : null;
  const image = useLayerSource(props);
  const request = useLayerRequest(props, recognitionTarget);
  const locked = blocked || isRunning || request.busy;
  const submit = () => {
    if (!source || !image.dimensions || !target || locked) return;
    const accepted = onSubmit({ image: source, instructions: instructions.trim(), ...image.dimensions, ...target, ...output });
    if (accepted) {
      request.setSuggestion('');
      request.setError('');
    } else {
      request.setError('另一个请求正在进行。');
    }
  };
  return (
    <form data-prompt-composer aria-label="分层" className={`layer-composer ${image.dragging ? 'layer-composer-dragging' : ''}`}
      onSubmit={e => { e.preventDefault(); submit(); }}
      onDragOver={e => { e.preventDefault(); if (!locked) image.setDragging(true); }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) image.setDragging(false); }}
      onDrop={e => {
        e.preventDefault();
        image.setDragging(false);
        if (!locked) image.dropImage(e.dataTransfer, request.setError);
      }}
      onPaste={(e: React.ClipboardEvent) => {
        const file = Array.from(e.clipboardData.files as FileList).find(item => item.type.startsWith('image/'));
        if (file) { e.preventDefault(); if (!locked) image.readFile(file, request.setError); }
      }}>
      {source && <LayerSourceThumbnail source={source} image={image} request={request} locked={locked} />}
      <textarea aria-label="分层要求" value={instructions} disabled={locked}
        placeholder={source ? '分层要求（可选），如分开角色、武器和烟雾' : '添加或拖入一张图片进行分层'}
        rows={source ? 2 : 3} onChange={e => onInstructionsChange(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
        }} />
      {request.suggestion && <div className="layer-suggestion">
        <p aria-live="polite">{request.suggestion}</p>
        <div className="layer-suggestion-actions">
          <button type="button" disabled={locked} onClick={() => request.setSuggestion('')}>保留原文</button>
          <button type="button" disabled={locked} onClick={() => {
            onInstructionsChange(request.suggestion);
            request.setSuggestion('');
          }}>应用改写</button>
        </div>
      </div>}
      {request.error && <p className="layer-feedback" role="alert">{request.error}</p>}
      <LayerToolbar image={image} request={request} modelReady={!!target} canRewrite={!!recognitionTarget}
        locked={locked} isRunning={isRunning} onCancel={onCancel}
        picker={ai && <OperationModels ai={ai} value={choice} onChange={setChoice} modality="layer" disabled={locked}
          configuration={<LayerOutputSettings output={output} onChange={setOutput} />} />} />
    </form>
  );
}
