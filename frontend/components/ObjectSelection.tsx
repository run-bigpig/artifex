import { useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { Check, X } from 'lucide-react';
import type { ObjectRegion, Point } from '../types';

interface Props {
  bounds: ObjectRegion;
  onConfirm: (region: ObjectRegion) => void;
  onCancel: () => void;
}

const minimumSelectionSide = 4;
const toolbarHalfWidth = 84;
const toolbarOffset = 44;

function relativePoint(event: PointerEvent<HTMLDivElement>): Point {
  const rect = event.currentTarget.getBoundingClientRect();
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  return {
    x: clamp((event.clientX - rect.left) / rect.width),
    y: clamp((event.clientY - rect.top) / rect.height),
  };
}

function regionBetween(start: Point, end: Point): ObjectRegion {
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  return { x, y, width: Math.max(start.x, end.x) - x, height: Math.max(start.y, end.y) - y };
}

export function ObjectRegionOutline({ region }: { region: ObjectRegion }) {
  return <div aria-hidden="true" className="absolute pointer-events-none border-2 border-red-400"
    style={{
      left: `${region.x * 100}%`, top: `${region.y * 100}%`,
      width: `${region.width * 100}%`, height: `${region.height * 100}%`,
    }} />;
}

export default function ObjectSelection({ bounds, onConfirm, onCancel }: Props) {
  const drag = useRef<{ id: number; start: Point } | null>(null);
  const [draft, setDraft] = useState<ObjectRegion | null>(null);
  const [selection, setSelection] = useState<ObjectRegion | null>(null);
  const outline = draft ?? selection;

  const finish = (event: PointerEvent<HTMLDivElement>, accept: boolean) => {
    if (drag.current?.id !== event.pointerId) return;
    const region = regionBetween(drag.current.start, relativePoint(event));
    if (accept && region.width * bounds.width >= minimumSelectionSide && region.height * bounds.height >= minimumSelectionSide) {
      setSelection(region);
    }
    drag.current = null;
    setDraft(null);
  };

  return (
    <div onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
      <div aria-label="对象选区" className="absolute z-[55] cursor-crosshair touch-none outline outline-1 outline-blue-400"
        style={{ left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height }}
        onPointerDown={event => {
          if (event.button !== 0 || drag.current) return;
          event.preventDefault();
          const start = relativePoint(event);
          drag.current = { id: event.pointerId, start };
          event.currentTarget.setPointerCapture(event.pointerId);
          setDraft(regionBetween(start, start));
        }}
        onPointerMove={event => {
          if (drag.current?.id === event.pointerId) {
            setDraft(regionBetween(drag.current.start, relativePoint(event)));
          }
        }}
        onPointerUp={event => finish(event, true)}
        onPointerCancel={event => finish(event, false)}
        onLostPointerCapture={event => finish(event, false)}>
        {outline && <ObjectRegionOutline region={outline} />}
      </div>
      <SelectionToolbar bounds={bounds} onCancel={onCancel}
        onConfirm={selection && !draft ? () => onConfirm(selection) : undefined} />
    </div>
  );
}

function SelectionToolbar({ bounds, onConfirm, onCancel }: {
  bounds: ObjectRegion;
  onConfirm?: () => void;
  onCancel: () => void;
}) {
  const center = bounds.x + bounds.width / 2;
  const edge = `${toolbarHalfWidth}px`;
  return <div className="absolute z-[56] inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-800/95 p-1.5 text-xs text-slate-200 shadow-xl"
    style={{
      left: `clamp(min(50%, ${edge}), ${center}px, max(50%, calc(100% - ${edge})))`,
      top: `clamp(8px, ${bounds.y - toolbarOffset}px, calc(100% - ${toolbarOffset}px))`,
      transform: 'translateX(-50%)',
    }}>
    <span className="px-1">拖动框选对象</span>
    <button type="button" title="取消 (Esc)" aria-label="取消对象定位" onClick={onCancel}
      className="rounded p-1.5 hover:bg-slate-600">
      <X size={14} />
    </button>
    <button type="button" title="确认选区" aria-label="确认选区" onClick={onConfirm} disabled={!onConfirm}
      className="rounded bg-blue-600 p-1.5 text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400">
      <Check size={14} />
    </button>
  </div>;
}
