import type { types } from './wailsjs/go/models';

export interface CanvasImage {
  id: string;
  src: string; // data URL or image ref URL
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  prompt: string;
}

export type MessageType = 'text' | 'system' | 'error';

export interface ChatMessage {
  operationOptions?: ImageOperationOptions;
  id: string;
  role: 'user' | 'model';
  type?: MessageType;
  text: string;
  images?: string[]; // data URLs or image ref URLs
  mode?: 'layers';
  layerNames?: string[]; // images 首张为源图，其余图层按从底到顶排列
  layerResult?: LayerResult;
  timestamp: number;
}

export type ComposerMode = 'normal' | 'layers';
export type CanvasActionType = 'edit' | 'delete' | 'extract_object' | 'decompose' | 'enhance' | 'expand' | 'generate_expanded';

export interface Point {
  x: number;
  y: number;
}

export interface ObjectRegion extends Point {
  width: number;
  height: number;
}

export interface LayerResult {
  source: string;
  layers: types.ImageLayer[];
}

export interface CanvasLayerResult extends LayerResult, Point {
  id: string;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface ImageOperationOptions {
 provider?: string;
 model?: string;
 imageToolModel?: string;
 operation?: 'edit' | 'reference' | 'extract_object' | 'enhance' | 'expand';
 objectRegion?: ObjectRegion;
 maskImage?: string;
 outputSize?: string;
}

export interface Attachment extends ImageOperationOptions {
  id: string;
  type: 'canvas' | 'local' | 'url';
  content: string; // canvas: imageId, local: data URL, url: image ref URL
}

export type AspectRatio = "1:1" | "16:9" | "9:16" | "4:3" | "3:4";
export type ImageSize = "1K" | "2K" | "4K";
export type ThinkingLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface IntentOption {
  title: string;
  prompt: string;
  description: string;
}

export interface ModelSettings {
 provider?: string;
 model?: string;
 imageToolModel?: string;
 intentModel?: string;
  temperature: number;
  topP: number;
  topK: number;
  aspectRatio: AspectRatio | "";
  imageSize: ImageSize | "";
}

// 扩图偏移量（相对于原图的扩展范围）
export interface ExpandOffsets {
  top: number;    // 顶部扩展像素
  right: number;  // 右侧扩展像素
  bottom: number; // 底部扩展像素
  left: number;   // 左侧扩展像素
}

export interface ExpandedImage {
 image: string;
 mask: string;
 size: string;
}
