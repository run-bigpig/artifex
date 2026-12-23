import React, { useId, useRef, useState } from 'react';
import { Check, ChevronDown, Download, Edit, Eye, EyeOff, Layers, Plus, X } from 'lucide-react';
import type { CanvasLayerResult, Point, Viewport } from '../types';
import type { types } from '../wailsjs/go/models';
import { ExportImageLayers } from '../wailsjs/go/core/App';
import { copyImageToClipboard, worldToScreen } from '../utils/canvasUtils';
import { normalizeImageSrc } from '../utils/imageSource';
import { layerDragType } from '../utils/layerImages';
import './LayerDecomposition.css';

export const layerCardWidth = 344;
type PreviewMode = 'original' | 'composite' | 'solo';
type ImageLayer = types.ImageLayer;

function LayerRows({ layers, selected, hidden, onSelect, onToggle, onAdd, onEdit, onDecompose, imageTasksBlocked }: {
  layers: ImageLayer[];
  selected: number;
  hidden: Set<number>;
  onSelect: (index: number) => void;
  onToggle: (index: number) => void;
  onAdd: (layer: ImageLayer) => Promise<boolean>;
  onEdit: (layer: ImageLayer) => void;
  onDecompose: (layer: ImageLayer) => void;
  imageTasksBlocked: boolean;
}) {
  const [added, setAdded] = useState<Set<number>>(new Set());
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const add = async (index: number) => {
    setFeedback(null);
    setAdded(prev => new Set(prev).add(index));
    if (await onAdd(layers[index])) return;
    setAdded(prev => new Set([...prev].filter(item => item !== index)));
    setFeedback({ text: '加入画布失败，请重试。', error: true });
  };
  const copy = async (layer: ImageLayer) => {
    try {
      await copyImageToClipboard(layer.src);
      setFeedback({ text: `已复制「${layer.name}」` });
    } catch {
      setFeedback({ text: '复制图层失败，请重试。', error: true });
    }
  };
  return <div className="canvas-layer-list" onKeyDown={e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'c') return;
    e.preventDefault();
    if (!e.repeat) void copy(layers[selected]);
  }}>
    {layers.map((layer, index) => (
      <div className="layer-row" key={index}>
        <button type="button" className="layer-row-name" aria-pressed={selected === index}
          aria-keyshortcuts="Control+C Meta+C" title="拖到画布，或按 Ctrl+C 复制" draggable
          onFocus={() => onSelect(index)} onClick={e => e.currentTarget.focus({ preventScroll: true })}
          onDragStart={e => {
            e.dataTransfer.setData(layerDragType, JSON.stringify(layer));
            e.dataTransfer.effectAllowed = 'copy';
            const thumbnail = e.currentTarget.querySelector('img');
            if (thumbnail?.naturalWidth) {
              e.dataTransfer.setDragImage(thumbnail, thumbnail.width / 2, thumbnail.height / 2);
            }
          }}>
          <img src={normalizeImageSrc(layer.src)} alt="" loading="lazy" draggable={false} />
          <span>{layer.name}</span>
        </button>
        <button type="button" onClick={() => onToggle(index)} aria-label={`显示${layer.name}`}
          title={hidden.has(index) ? '显示图层' : '隐藏图层'} aria-pressed={!hidden.has(index)}>
          {hidden.has(index) ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
        <button type="button" onClick={() => void add(index)} aria-label={`将${layer.name}加入画布`}
          title="加入画布" disabled={added.has(index)}>
          {added.has(index) ? <Check size={15} /> : <Plus size={15} />}
        </button>
        <button type="button" onClick={() => onEdit(layer)} aria-label={`编辑「${layer.name}」`}
          title="编辑图层" disabled={imageTasksBlocked}>
          <Edit size={15} />
        </button>
        <button type="button" onClick={() => onDecompose(layer)} aria-label={`对「${layer.name}」分层`}
          title="智能分层" disabled={imageTasksBlocked}>
          <Layers size={15} />
        </button>
      </div>
    )).reverse()}
    {feedback && <p className="layer-feedback" role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
  </div>;
}

function LayerPreview({ item, hidden, selected, mode, onModeChange }: {
  item: CanvasLayerResult;
  hidden: Set<number>;
  selected: number;
  mode: PreviewMode;
  onModeChange: (mode: PreviewMode) => void;
}) {
  const [offset, setOffset] = useState(false);
  const showOffset = offset && mode === 'composite';
  return <section aria-label="分层预览">
    <div className="canvas-layer-preview">
      {mode === 'original' ? <img alt="分层原图" src={normalizeImageSrc(item.source)} loading="lazy" decoding="async" /> :
        item.layers.map((layer, index) => (mode === 'solo' ? index === selected : !hidden.has(index)) && (
          <img key={index} alt={layer.name} src={normalizeImageSrc(layer.src)} loading="lazy" decoding="async"
            style={showOffset ? { transform: `translateX(${index * 3}%)` } : undefined} />
        ))}
    </div>
    <div className="canvas-layer-options" role="group" aria-label="预览方式">
      <button type="button" aria-pressed={mode === 'composite'} onClick={() => onModeChange('composite')}>合成</button>
      <button type="button" aria-pressed={mode === 'original'} onClick={() => onModeChange('original')}>原图</button>
      <button type="button" aria-pressed={mode === 'solo'} onClick={() => onModeChange('solo')}>只看此层</button>
      <button type="button" aria-pressed={showOffset} disabled={mode !== 'composite'} onClick={() => setOffset(!offset)}>错位</button>
    </div>
  </section>;
}

function useCardDrag(zoom: number, onMove: (offset: Point) => void) {
  const anchor = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const [delta, setDelta] = useState({ x: 0, y: 0 });
  const reset = () => { anchor.current = null; setDelta({ x: 0, y: 0 }); };
  return {
    delta,
    drag: {
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        if (e.button !== 0 || anchor.current) return;
        if (!(e.target instanceof Element) || !e.target.closest('.canvas-layer-handle')) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        anchor.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
      },
      onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
        const start = anchor.current;
        if (start?.pointerId === e.pointerId) setDelta({ x: e.clientX - start.x, y: e.clientY - start.y });
      },
      onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
        const start = anchor.current;
        if (start?.pointerId !== e.pointerId) return;
        const x = (e.clientX - start.x) / zoom;
        const y = (e.clientY - start.y) / zoom;
        if (x || y) onMove({ x, y });
        reset();
      },
      onLostPointerCapture: reset,
      onPointerCancel: reset,
    },
  };
}

function useLayerPreview(layers: ImageLayer[]) {
  const [selected, setSelected] = useState(layers.length - 1);
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [mode, setMode] = useState<PreviewMode>('composite');
  const [feedback, setFeedback] = useState('');
  const [exporting, setExporting] = useState(false);
  const toggle = (index: number) => {
    setMode('composite');
    setHidden(prev => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };
  const save = async () => {
    setExporting(true);
    setFeedback('');
    try {
      if (await ExportImageLayers(layers)) setFeedback('全部图层已导出。');
    } catch (err) {
      setFeedback(String(err));
    } finally {
      setExporting(false);
    }
  };
  return { selected, setSelected, hidden, mode, setMode, feedback, exporting, toggle, save };
}

function stopCanvasEvent(e: React.SyntheticEvent) {
  e.stopPropagation();
}

export function CanvasLayerCard({ item, viewport, onMove, onRemove, onAdd, onEdit, onDecompose, imageTasksBlocked }: {
  item: CanvasLayerResult;
  viewport: Viewport;
  onMove: (position: Point) => void;
  onRemove: () => void;
  onAdd: (layer: ImageLayer) => Promise<boolean>;
  onEdit: (layer: ImageLayer) => void;
  onDecompose: (layer: ImageLayer) => void;
  imageTasksBlocked: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  const contentId = useId();
  const preview = useLayerPreview(item.layers);
  const { delta, drag } = useCardDrag(viewport.zoom, d => onMove({ x: item.x + d.x, y: item.y + d.y }));
  const { x, y } = worldToScreen(item.x, item.y, viewport);
  const title = `分层 · ${item.layers.length} 层`;
  const collapsedPreview = item.source || item.layers.at(-1)?.src || '';

  return <article className="canvas-layer-card" data-layer-card data-collapsed={!expanded || undefined}
    aria-label="画布分层结果" style={{
      width: expanded ? layerCardWidth : 192,
      transform: `translate3d(${x + delta.x}px,${y + delta.y}px,0) scale(${viewport.zoom})`,
    }} onMouseDown={stopCanvasEvent} onKeyDown={stopCanvasEvent} {...drag}>
    <header>
      <div className="canvas-layer-handle"><Layers size={16} aria-hidden="true" /><strong>{title}</strong></div>
      <button type="button" className="canvas-layer-toggle" aria-expanded={expanded} aria-controls={contentId}
        aria-label={expanded ? '折叠分层组件' : '展开分层组件'} title={expanded ? '折叠分层组件' : '展开分层组件'}
        onClick={() => setExpanded(open => !open)}>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {expanded && <>
        <button type="button" onClick={() => void preview.save()} disabled={preview.exporting}
          aria-label="导出全部图层" title="导出全部图层"><Download size={16} /></button>
        <button type="button" onClick={onRemove} aria-label="移除分层组件" title="移除分层组件"><X size={16} /></button>
      </>}
    </header>
    {!expanded && <div className="canvas-layer-collapsed-preview">
      {collapsedPreview && <img src={normalizeImageSrc(collapsedPreview)} alt="分层缩略图" loading="lazy" decoding="async" draggable={false} />}
    </div>}
    <div id={contentId} hidden={!expanded}>
      <LayerPreview item={item} hidden={preview.hidden} selected={preview.selected} mode={preview.mode} onModeChange={preview.setMode} />
      <LayerRows layers={item.layers} selected={preview.selected} hidden={preview.hidden} onSelect={preview.setSelected}
        onToggle={preview.toggle} onAdd={onAdd} onEdit={onEdit} onDecompose={onDecompose} imageTasksBlocked={imageTasksBlocked} />
      {preview.feedback && <p className="layer-feedback" role="status">{preview.feedback}</p>}
    </div>
  </article>;
}
