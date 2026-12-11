import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { ChatMessage, CanvasImage, Attachment, ModelSettings, AspectRatio, ImageSize, IntentOption, MessageType, ThinkingLevel, ImageOperationOptions, ComposerMode } from '../types';
import { Send, Bot, Layers, X, Paperclip, Edit2, Loader2, Trash2, Square as StopIcon } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import type { types } from '../wailsjs/go/models';
import {
  recognizeIntentCancellable,
  CancellableRequest,
  generateImageCancellable,
  editMultiImagesCancellable
} from '../services/aiService';
import { loadChatHistory, saveChatHistory, clearChatHistory, flushChatHistory } from '../services/historyService';
import { storeImage } from '../services/imageService';
import ConfirmDialog from './ConfirmDialog';
import IntentOptionsPanel from './IntentOptionsPanel';
import OperationModels from './OperationModels';
import { ObjectRegionOutline } from './ObjectSelection';
import LayerComposer from './LayerComposer';
import { SIDEBAR_WIDTH } from '../utils/layout';
import { errorMessage } from '../utils/errorMessage';
import { loadSettings } from '../services/settingsService';
import { AISettings } from '../types/settings';
import { ensureDataUrl, isDataUrl, isImageRef, normalizeImageSrc, toImageRef } from '../utils/imageSource';

interface SidebarProps {
  // Application Actions
  onGenerate: (prompt: string) => Promise<string>;
  // onEdit takes image data URLs for AI requests
  onEdit: (prompt: string, base64Sources: string[]) => Promise<string>;
  onAddToCanvas: (imageSrc: string) => void;
  onStartLayer: (input: types.LayerDecompositionRequest) => string | null;
  onRestoreLayer: (message: ChatMessage) => void;
  onCancelLayer: () => void;
  isLayerRunning: boolean;
  composerMode: ComposerMode;
  setComposerMode: (mode: ComposerMode) => void;
  layerSource: string | null;
  setLayerSource: (source: string | null) => void;
  
  // State from App
  isProcessing: boolean;
  
  // Input Control
  inputValue: string;
  setInputValue: (val: string) => void;
  
  // Attachment
  attachments: Attachment[];
  setAttachments: React.Dispatch<React.SetStateAction<Attachment[]>>;
  
  // Data (needed to resolve canvas attachments)
  images: CanvasImage[];
  
  // Settings
  modelSettings: ModelSettings;
  setModelSettings: (settings: ModelSettings) => void;

  // Loading callback
  onChatHistoryLoaded?: () => void;
  
  messages: ChatMessage[];
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  messagesRef: React.RefObject<ChatMessage[] | null>;
}

const Sidebar: React.FC<SidebarProps> = ({
  onGenerate,
  onEdit,
  onAddToCanvas,
  onStartLayer,
  onRestoreLayer,
  onCancelLayer,
  isLayerRunning,
  composerMode,
  setComposerMode,
  layerSource,
  setLayerSource,
  isProcessing,
  inputValue,
  setInputValue,
  attachments,
  setAttachments,
  images,
  modelSettings,
  setModelSettings,
  onChatHistoryLoaded,
  messages,
  setMessages,
  messagesRef
}) => {
  const [aiSettings, setAISettings] = useState<AISettings | null>(null);
  const previousProvider = useRef('');
  const activeProvider = modelSettings.provider || aiSettings?.defaultProviderId;
  useEffect(() => {
    let alive = true;
    const refresh = () => loadSettings().then(s => { if (alive) setAISettings(s.ai); });
    refresh(); window.addEventListener('ai-settings-changed', refresh);
    return () => { alive = false; window.removeEventListener('ai-settings-changed', refresh); };
  }, []);
  useEffect(() => {
    if (!aiSettings) return;
    if (previousProvider.current && previousProvider.current !== aiSettings.defaultProviderId && !modelSettings.provider) setModelSettings({ ...modelSettings, model: '', intentModel: '', imageToolModel: '' });
    previousProvider.current = aiSettings.defaultProviderId;
  }, [aiSettings?.defaultProviderId]);
  const connection = aiSettings?.providers?.find(p => p.id === activeProvider);
  const isOpenAI = connection?.type === 'openai';
  const selectedModel = connection?.models?.find(m => m.modality === "image" && m.modelId === (modelSettings.model || connection.imageModel));
  const supportsThinking = selectedModel && !isOpenAI && /gemini-3\.1-flash.*image/.test(selectedModel.modelId);
  const thinkingLevels: ThinkingLevel[] = ['low', 'high'];
  const operation = attachments[0]?.operation;
  const isObjectExtraction = operation === 'extract_object';
  const objectRegion = isObjectExtraction ? attachments[0]?.objectRegion : undefined;
  const supportsObjectExtraction = connection?.type === 'gemini' && connection.enabled &&
    selectedModel?.enabled && selectedModel.modelId === 'gemini-nano-banana-3';
  const operationNames = { edit: '编辑', reference: '参考图', extract_object: '提取指定对象', enhance: '画质修复', expand: '蒙版扩图' };
  const [layerInstructions, setLayerInstructions] = useState('');
  
  // 图片加载状态管理（用于骨架屏）
  const [loadedImages, setLoadedImages] = useState<Set<string>>(new Set());
  
  const [isDragging, setIsDragging] = useState(false);
  const [isRecognizingIntent, setIsRecognizingIntent] = useState(false);
  const [intentOptions, setIntentOptions] = useState<IntentOption[]>([]);
  const [intentError, setIntentError] = useState('');
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>('medium');
  
  // 请求状态管理
  const [currentRequest, setCurrentRequest] = useState<CancellableRequest<string> | null>(null);
  const currentIntentRequestRef = useRef<CancellableRequest<IntentOption[]> | null>(null);
  const intentRequestVersionRef = useRef(0);
  const [isRequestActive, setIsRequestActive] = useState(false);
  const [isPreparingRequest, setIsPreparingRequest] = useState(false);
  const currentLoadingIdRef = useRef<string | null>(null); // 当前加载消息的 ID
  
  const chatEndRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isInitialLoadRef = useRef(true);
  const prevAttachmentsLengthRef = useRef<number>(0);
  const prevMessagesRef = useRef<ChatMessage[] | null>(null);
  const prevMessagesLengthForScrollRef = useRef<number>(0);
  
  // ✅ 添加加载标志，防止重复加载
  const isLoadingHistoryRef = useRef(false);
  const hasLoadedHistoryRef = useRef(false);
  
  // 防抖处理：防止快速多次点击
  const submitDebounceRef = useRef<NodeJS.Timeout | null>(null);
  
  // 确认对话框状态
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    type: 'confirm' | 'alert' | 'warning';
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    onConfirm: () => void;
  }>({
    isOpen: false,
    type: 'confirm',
    title: '',
    message: '',
    onConfirm: () => {}
  });

  // ✅ 修复：使用 useRef 存储回调，避免依赖变化导致重复加载
  // 使用 ref 存储回调函数，确保只在组件挂载时执行一次
  const onChatHistoryLoadedRef = useRef(onChatHistoryLoaded);
  useEffect(() => {
    onChatHistoryLoadedRef.current = onChatHistoryLoaded;
  }, [onChatHistoryLoaded]);

  const sanitizeInterruptedMessages = (items: ChatMessage[]): { sanitized: ChatMessage[]; hasInterrupted: boolean } => {
    let hasInterrupted = false;
    const sanitized: ChatMessage[] = items.map((msg) => {
      const layerRunning = msg.mode === 'layers';
      if (msg.type === 'system' && (layerRunning || msg.id.startsWith('loading-'))) {
        hasInterrupted = true;
        return {
          ...msg,
          type: 'error' as MessageType,
          text: layerRunning ? '分层中断，请重试' : '生成中断，请重试',
        };
      }
      return msg;
    });
    return { sanitized, hasInterrupted };
  };

  // ✅ 应用启动时加载聊天历史记录（只执行一次）
  useEffect(() => {
    // 防止重复加载
    if (hasLoadedHistoryRef.current || isLoadingHistoryRef.current) {
      return;
    }
    
    isLoadingHistoryRef.current = true;
    hasLoadedHistoryRef.current = true;
    
    const loadHistory = async () => {
      try {
        const savedMessages = await loadChatHistory();
        let finalMessages: ChatMessage[];
        if (savedMessages.length > 0) {
          const { sanitized, hasInterrupted } = sanitizeInterruptedMessages(savedMessages);
          finalMessages = sanitized;
          setMessages(sanitized);
          if (hasInterrupted) {
            flushChatHistory(sanitized);
          }
        } else {
          // 如果没有历史记录，显示欢迎消息
          finalMessages = [
            { 
              id: '1', 
              role: 'model', 
              type: 'text',
              text: '欢迎使用ArtifexBot。输入提示词即可生成和编辑图片。', 
              timestamp: Date.now() 
            }
          ];
          setMessages(finalMessages);
        }
        // 更新消息快照（深拷贝）
        prevMessagesRef.current = finalMessages.map(msg => ({
          ...msg,
          images: msg.images ? [...msg.images] : undefined
        }));
      } catch (error) {
        console.error('Failed to load chat history:', error);
        // 加载失败时显示欢迎消息
        const welcomeMessage: ChatMessage[] = [
          { 
            id: '1', 
            role: 'model', 
            type: 'text',
            text: '欢迎使用ArtifexBot。输入提示词即可生成和编辑图片。', 
            timestamp: Date.now() 
          }
        ];
        setMessages(welcomeMessage);
        // 初始化快照
        prevMessagesRef.current = welcomeMessage.map(msg => ({
          ...msg,
          images: msg.images ? [...msg.images] : undefined
        }));
      } finally {
        isInitialLoadRef.current = false;
        isLoadingHistoryRef.current = false;
        // 通知父组件聊天历史加载完成（使用 ref 确保调用最新的回调）
        setTimeout(() => {
          onChatHistoryLoadedRef.current?.();
        }, 0);
      }
    };
    loadHistory();
    // ✅ 修复：移除 onChatHistoryLoaded 依赖，只在组件挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // 空依赖数组，确保只在组件挂载时执行一次

  // 自动保存聊天历史记录（仅在数据实际变化时触发）
  useEffect(() => {
    // 初始加载时不保存
    if (isInitialLoadRef.current) {
      return;
    }

    // 获取上一次的消息快照
    const prevMessages = prevMessagesRef.current;

    // 检查消息是否真正发生变化
    if (prevMessages) {
      // 比较消息数组长度
      if (prevMessages.length !== messages.length) {
        // 长度变化，数据已变化
      } else {
        // 长度相同，比较每条消息的内容
        const messagesChanged = messages.some((msg, index) => {
          const prevMsg = prevMessages[index];
          if (!prevMsg) return true;
          
          // 比较基本字段
          if (
            msg.id !== prevMsg.id ||
            msg.role !== prevMsg.role ||
            msg.type !== prevMsg.type ||
            msg.mode !== prevMsg.mode ||
            msg.layerNames !== prevMsg.layerNames ||
            msg.layerResult !== prevMsg.layerResult ||
            msg.operationOptions !== prevMsg.operationOptions ||
            msg.text !== prevMsg.text ||
            msg.timestamp !== prevMsg.timestamp
          ) {
            return true;
          }
          
          // 比较 images 数组（避免 JSON.stringify，直接比较数组）
          const msgImages = msg.images || [];
          const prevImages = prevMsg.images || [];
          if (msgImages.length !== prevImages.length) {
            return true;
          }
          // 比较每个图片的引用（如果引用相同，内容也相同）
          return msgImages.some((img, imgIndex) => img !== prevImages[imgIndex]);
        });

        // 如果消息内容没有变化，不保存
        if (!messagesChanged) {
          return;
        }
      }
    }

    // 数据发生变化，立即保存（使用事件系统，完全非阻塞）
    saveChatHistory(messages);

    // 更新消息快照（深拷贝）
    prevMessagesRef.current = messages.map(msg => ({
      ...msg,
      images: msg.images ? [...msg.images] : undefined
    }));
  }, [messages]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const node = chatEndRef.current;
    if (!node) {
      return;
    }
    node.scrollIntoView({ behavior, block: 'end' });
  }, []);

  const scheduleScrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
    }
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      scrollToBottom(behavior);
    });
  }, [scrollToBottom]);

  const handleMessageMediaLoad = useCallback(() => {
    scheduleScrollToBottom('auto');
  }, [scheduleScrollToBottom]);

  // Auto-scroll: 只在有新消息写入时触发（包括初始加载）
  useEffect(() => {
    // 初始加载时，直接滚动到底部
    if (isInitialLoadRef.current) {
      if (messages.length > 0) {
        scrollToBottom('auto');
        prevMessagesLengthForScrollRef.current = messages.length;
      }
      return;
    }
    
    // 检查是否有新消息（通过比较消息数量）
    const prevLength = prevMessagesLengthForScrollRef.current;
    if (messages.length > prevLength) {
      // 有新消息，触发滚动
      scrollToBottom('smooth');
      prevMessagesLengthForScrollRef.current = messages.length;
    }
  }, [messages, scrollToBottom]);

  // 清理过期的图片加载状态（避免内存泄漏）
  useEffect(() => {
    // 收集当前消息中所有有效的图片 key
    const validKeys = new Set<string>();
    messages.forEach(msg => {
      if (msg.images) {
        msg.images.forEach((_, idx) => {
          validKeys.add(`${msg.id}-${idx}`);
        });
      }
    });

    // 清理不再存在的图片加载状态
    setLoadedImages(prev => {
      const newSet = new Set<string>();
      prev.forEach(key => {
        if (validKeys.has(key)) {
          newSet.add(key);
        }
      });
      // 只有在实际需要清理时才更新状态
      return newSet.size === prev.size ? prev : newSet;
    });
  }, [messages]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const handleBeforeUnload = () => {
      // 立即保存聊天历史，取消待执行的防抖保存
      const currentMessages = messagesRef.current;
      if (currentMessages) {
        flushChatHistory(currentMessages);
      }
    };

    // 监听页面卸载事件（应用关闭时）
    window.addEventListener('beforeunload', handleBeforeUnload);

    // 组件卸载时也保存（作为后备方案）
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      // 组件卸载时立即保存
      const currentMessages = messagesRef.current;
      if (currentMessages) {
        flushChatHistory(currentMessages);
      }
    };
  }, [messagesRef]);

  // Focus textarea when attached image changes (user clicked action)
  useEffect(() => {
    if (attachments.length > 0) {
      textareaRef.current?.focus();
    }
  }, [attachments.length, isObjectExtraction ? attachments[0]?.id : undefined]);

  // 当有参考图时，默认设置为保持原图（空字符串）
  // 当没有参考图时，如果 aspectRatio 或 imageSize 是空字符串，重置为默认值
  useEffect(() => {
    const prevLength = prevAttachmentsLengthRef.current;
    const currentLength = attachments.length;
    
    // 只在状态变化时自动设置（从无到有，或从有到无）
    if (prevLength === 0 && currentLength > 0) {
      // 从无参考图变为有参考图：自动设置为保持原图
      setModelSettings(prev => ({
        ...prev,
        aspectRatio: "",
        imageSize: ""
      }));
    } else if (prevLength > 0 && currentLength === 0) {
      // 从有参考图变为无参考图：重置为默认值
      setModelSettings(prev => ({
        ...prev,
        aspectRatio: '1:1',
        imageSize: '1K'
      }));
    }
    
    // 更新引用
    prevAttachmentsLengthRef.current = currentLength;
  }, [attachments.length]);
  


  const addMessage = (role: 'user' | 'model', text: string, type: 'text' | 'system' | 'error' = 'text', messageImages?: string[], operationOptions?: ImageOperationOptions) => {
    setMessages(prev => [...prev, {
      id: Date.now().toString(),
      role,
      type,
      text,
      images: messageImages,
      operationOptions,
      timestamp: Date.now()
    }]);
  };

  // ✅ 性能优化：使用索引加速查找
  const imageIndex = useMemo(() => {
    // 只在 images 变化时重建索引
    const index = new Map<string, CanvasImage>();
    images.forEach(img => index.set(img.id, img));
    return index;
  }, [images]);

  const normalizeAttachmentSrc = (src: string): string => {
    if (isDataUrl(src)) {
      return src;
    }
    const ref = toImageRef(src);
    if (isImageRef(ref)) {
      return normalizeImageSrc(ref);
    }
    return src;
  };

  // Helper to resolve attachments to viewable objects
  const resolveAttachment = (att: Attachment): { id: string, src: string } | null => {
    if (att.type === 'local') {
      return { id: att.id, src: normalizeAttachmentSrc(att.content) };
    }
    if (att.type === 'url') {
      return { id: att.id, src: normalizeAttachmentSrc(att.content) };
    }

    // Canvas type - use index for O(1) lookup
    const img = imageIndex.get(att.content);
    if (img) return { id: att.id, src: normalizeAttachmentSrc(img.src) };
    return null;
  };

  const resolvedAttachments = attachments
    .map(resolveAttachment)
    .filter((a): a is { id: string, src: string } => a !== null);
  let objectExtractionError = '';
  if (isObjectExtraction) {
    if (!objectRegion || !resolvedAttachments.some(image => image.id === attachments[0]?.id)) {
      objectExtractionError = '请在画布上重新框选对象';
    } else if (resolvedAttachments.length !== 1) {
      objectExtractionError = '提取指定对象只需保留一张原图';
    } else if (!supportsObjectExtraction) {
      objectExtractionError = '请在模型下拉中选择 Gemini 的 gemini-nano-banana-3';
    }
  }
  const hasDraft = !!inputValue.trim() || resolvedAttachments.length > 0;
  const canSubmitDraft = hasDraft && !objectExtractionError;

  const intentContextFingerprint = useMemo(
    () => `${inputValue}\u0000${attachments.map((att) => `${att.id}:${att.type}:${att.content}`).join('\u0000')}`,
    [inputValue, attachments]
  );
  const previousIntentContextFingerprintRef = useRef(intentContextFingerprint);

  useEffect(() => {
    if (previousIntentContextFingerprintRef.current === intentContextFingerprint) return;
    previousIntentContextFingerprintRef.current = intentContextFingerprint;
    intentRequestVersionRef.current += 1;
    currentIntentRequestRef.current?.abort();
    currentIntentRequestRef.current = null;
    setIsRecognizingIntent(false);
    setIntentOptions([]);
    setIntentError('');
  }, [intentContextFingerprint]);

  const resolveAttachmentDataUrls = async (): Promise<string[]> => {
    if (resolvedAttachments.length === 0) {
      return [];
    }
    return Promise.all(resolvedAttachments.map((att) => ensureDataUrl(att.src)));
  };

  const resolveAttachmentRefs = async (): Promise<string[]> => {
    const refs: string[] = [];

    for (const att of attachments) {
      if (att.type === 'canvas') {
        const img = imageIndex.get(att.content);
        if (!img?.src) {
          continue;
        }
        const ref = toImageRef(img.src);
        if (isImageRef(ref)) {
          refs.push(ref);
        } else if (isDataUrl(ref)) {
          refs.push(await storeImage(ref));
        } else if (ref) {
          refs.push(ref);
        }
        continue;
      }

      const ref = toImageRef(att.content);
      if (isImageRef(ref)) {
        refs.push(ref);
      } else if (isDataUrl(ref)) {
        refs.push(await storeImage(ref));
      } else if (ref) {
        refs.push(ref);
      }
    }

    return refs;
  };

  // --- File Handling Logic ---


  // 辅助函数：检查图片是否已存在于 attachments 中
  const isImageAlreadyAttached = (src: string): boolean => {
    const target = toImageRef(src);
    return attachments.some(att => {
      if (att.type === 'local' || att.type === 'url') {
        return toImageRef(att.content) === target;
      }
      if (att.type === 'canvas') {
        const img = imageIndex.get(att.content);
        return img ? toImageRef(img.src) === target : false;
      }
      return false;
    });
  };

  const processFile = (file: File) => {
    if (!file.type.startsWith('image/')) {
      addMessage('model', '请上传图片文件。', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = async (e) => {
      const base64 = e.target?.result as string;
      if (base64) {
        try {
          const imageRef = await storeImage(base64);
          // 检查图片是否已存在
          if (isImageAlreadyAttached(imageRef)) {
            // 图片已存在，不重复添加
            return;
          }
          // Add as attachment, do NOT put on canvas
          setAttachments(prev => [...prev, {
            id: Math.random().toString(36).substr(2, 9),
            type: 'url',
            content: imageRef
          }]);
        } catch (error) {
          console.error('Failed to store image:', error);
          addMessage('model', '图片存储失败，请重试。', 'error');
        }
      }
    };
    reader.readAsDataURL(file);
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      Array.from(e.target.files).forEach((file: File) => processFile(file));
    }
    // Reset input
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData.items;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.indexOf('image') !== -1) {
        e.preventDefault();
        const file = items[i].getAsFile();
        if (file) processFile(file);
        return;
      }
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    
    // 优先处理从画布拖拽的图片
    const canvasImageId = e.dataTransfer.getData('application/canvas-image');
    const canvasImageSrc = e.dataTransfer.getData('text/plain');
    
    if (canvasImageId || canvasImageSrc) {
      // 从画布拖拽的图片：查找对应的图片数据
      if (canvasImageId) {
        const canvasImage = images.find(img => img.id === canvasImageId);
        if (canvasImage) {
          void handleAddToReference(canvasImage.src);
          return;
        }
      }
      // 如果找不到 ID，尝试使用直接传递的数据
      if (canvasImageSrc && (isDataUrl(canvasImageSrc) || isImageRef(canvasImageSrc))) {
        void handleAddToReference(canvasImageSrc);
        return;
      }
    }
    
    // 处理文件拖拽（原有逻辑）
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      Array.from(e.dataTransfer.files).forEach((file: File) => processFile(file));
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();

    // 检查是否是从画布拖拽的图片或文件系统
    const isCanvasImage = e.dataTransfer.types.includes('application/canvas-image') ||
                          e.dataTransfer.types.includes('text/plain');
    const hasFiles = e.dataTransfer.types.includes('Files');

    if (isCanvasImage || hasFiles) {
      setIsDragging(true);
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    // 只有当真正离开输入区域时才取消拖拽状态
    const relatedTarget = e.relatedTarget as HTMLElement;
    const currentTarget = e.currentTarget as HTMLElement;
    if (!currentTarget.contains(relatedTarget)) {
    setIsDragging(false);
    }
  };

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    // 检查是否是从画布拖拽的图片或文件系统
    const isCanvasImage = e.dataTransfer.types.includes('application/canvas-image') ||
                          e.dataTransfer.types.includes('text/plain');
    const hasFiles = e.dataTransfer.types.includes('Files');

    if (isCanvasImage || hasFiles) {
      setIsDragging(true);
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleReusePrompt = ({ text, images: msgImages, mode, operationOptions }: ChatMessage) => {
    if (isLayerRunning) return;
    if (mode === 'layers') {
      setLayerSource(msgImages?.[0] ?? null);
      setComposerMode('layers');
      setLayerInstructions(text);
      return;
    }
    setComposerMode('normal');
    setInputValue(text);
    setIntentOptions([]);
    setIntentError('');
    const savedOperation = operationOptions?.operation;
    const editOptions = savedOperation && !Object.hasOwn(operationNames, savedOperation) ? undefined : operationOptions;
    if (msgImages && msgImages.length > 0) {
      const recoveredAttachments: Attachment[] = msgImages.map((src, index) => {
        const normalized = toImageRef(src);
        return {
          id: Math.random().toString(36).substr(2, 9),
          type: isDataUrl(normalized) ? 'local' : 'url',
          content: normalized,
          ...(index === 0 ? editOptions : {}),
        };
      });
      setAttachments(recoveredAttachments);
    } else { setAttachments([]); }
    if (operationOptions) setModelSettings({ ...modelSettings, provider: operationOptions.provider, model: operationOptions.model, imageToolModel: operationOptions.imageToolModel });
    textareaRef.current?.focus();
  };

  const submitLayer = (input: types.LayerDecompositionRequest) => {
    if (isRequestActive || isPreparingRequest || isRecognizingIntent || isLayerRunning) return false;
    const taskId = onStartLayer(input);
    if (!taskId) return false;
    const timestamp = Date.now();
    setMessages(prev => [...prev,
      { id: uuidv4(), role: 'user', type: 'text', text: input.instructions, mode: 'layers',
        images: [toImageRef(input.image)], timestamp },
      { id: taskId, role: 'model', type: 'system', text: '正在分层', mode: 'layers', timestamp },
    ]);
    return true;
  };

  const closeIntentOptions = () => {
    intentRequestVersionRef.current += 1;
    currentIntentRequestRef.current?.abort();
    currentIntentRequestRef.current = null;
    setIsRecognizingIntent(false);
    setIntentOptions([]);
    setIntentError('');
  };

  const handleRecognizeIntent = async () => {
    if (isObjectExtraction || (!inputValue.trim() && resolvedAttachments.length === 0) || isRecognizingIntent || isRequestActive || isLayerRunning) return;
    currentIntentRequestRef.current?.abort();
    const requestVersion = intentRequestVersionRef.current + 1;
    intentRequestVersionRef.current = requestVersion;
    setIntentOptions([]);
    setIntentError('');
    setIsRecognizingIntent(true);

    let request: CancellableRequest<IntentOption[]> | null = null;
    try {
      const referenceImages = await resolveAttachmentDataUrls();
      if (intentRequestVersionRef.current !== requestVersion) return;
      request = recognizeIntentCancellable(inputValue.trim(), referenceImages, modelSettings.intentModel, modelSettings.provider);
      currentIntentRequestRef.current = request;
      const options = await request.promise;
      if (!request.isAborted() && intentRequestVersionRef.current === requestVersion) {
        setIntentOptions(options);
      }
    } catch (error: any) {
      if (
        intentRequestVersionRef.current === requestVersion
        && !request?.isAborted()
        && error?.message !== 'Request was cancelled'
      ) {
        console.error('Intent recognition failed', error);
        setIntentError(String(error?.message || error));
      }
    } finally {
      if (intentRequestVersionRef.current === requestVersion) {
        setIsRecognizingIntent(false);
        if (currentIntentRequestRef.current === request) {
          currentIntentRequestRef.current = null;
        }
      }
    }
  };

  const handleSelectIntent = (option: IntentOption) => {
    setInputValue(option.prompt);
    setIntentOptions([]);
    setIntentError('');
    textareaRef.current?.focus();
  };

  const handleAddToReference = async (src: string) => {
    try {
      const normalized = toImageRef(src);
      const imageRef = isImageRef(normalized)
        ? normalized
        : isDataUrl(normalized)
        ? await storeImage(normalized)
        : normalized;

      if (isImageAlreadyAttached(imageRef)) {
        return;
      }

      setAttachments(prev => [...prev, {
        id: Math.random().toString(36).substr(2, 9),
        type: isDataUrl(imageRef) ? 'local' : 'url',
        content: imageRef
      }]);
    } catch (error) {
      console.error('Failed to add reference image:', error);
      addMessage('model', '参考图添加失败，请重试。', 'error');
    }
  };

  // --- Submission Logic ---

  /**
   * 取消当前请求
   */
  const handleCancelRequest = () => {
    // 取消主请求（生成/编辑）
    if (currentRequest) {
      // 先标记为已取消，防止重复取消
      const requestToCancel = currentRequest;
      setCurrentRequest(null);
      setIsRequestActive(false);
      
      // 精确移除当前加载指示器
      const loadingId = currentLoadingIdRef.current;
      if (loadingId) {
        setMessages(prev => prev.filter(msg => msg.id !== loadingId));
        currentLoadingIdRef.current = null;
      }
      
      // 取消请求
      requestToCancel.abort();
      
      addMessage('model', '请求已取消', 'error');
    } else if (isRequestActive) {
      // 如果没有 currentRequest 但 isRequestActive 为 true，直接重置状态
      setIsRequestActive(false);
      const loadingId = currentLoadingIdRef.current;
      if (loadingId) {
        setMessages(prev => prev.filter(msg => msg.id !== loadingId));
        currentLoadingIdRef.current = null;
      }
    }
    
    if (currentIntentRequestRef.current) {
      intentRequestVersionRef.current += 1;
      currentIntentRequestRef.current.abort();
      currentIntentRequestRef.current = null;
      setIsRecognizingIntent(false);
    }
  };

  /**
   * 处理提交（带防抖）
   */
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLayerRunning || isPreparingRequest) return;
    
    // 防抖处理：清除之前的定时器
    if (submitDebounceRef.current) {
      clearTimeout(submitDebounceRef.current);
    }
    
    // 如果请求正在进行中，点击按钮应该取消请求
    if (isRequestActive && currentRequest) {
      handleCancelRequest();
      return;
    }

    if (isRequestActive || !canSubmitDraft) return;
    setIsPreparingRequest(true);
    
    // 防抖：延迟 300ms 执行，防止快速多次点击
    submitDebounceRef.current = setTimeout(async () => {
      submitDebounceRef.current = null;
      const currentInput = inputValue;
      const requestOptions: ImageOperationOptions = {
        provider: activeProvider, model: selectedModel?.modelId,
        operation: attachments[0]?.operation, maskImage: attachments[0]?.maskImage, outputSize: attachments[0]?.outputSize,
        objectRegion,
      };
      let currentBase64s: string[] = [];
      let currentImageRefs: string[] = [];
      try {
        // Resolve current attachments to data URLs for the API
        currentBase64s = await resolveAttachmentDataUrls();
        currentImageRefs = await resolveAttachmentRefs();
        if (requestOptions.maskImage && isDataUrl(requestOptions.maskImage)) requestOptions.maskImage = await storeImage(requestOptions.maskImage);
      } catch (error) {
        console.error('Failed to resolve attachments:', error);
        addMessage('model', '附件读取失败，请重试', 'error');
        return;
      } finally {
        setIsPreparingRequest(false);
      }
      if (isOpenAI && currentBase64s.length > 16) {
        addMessage('model', '一次最多支持 16 张输入图片', 'error');
        return;
      }
      if (!connection?.enabled || !selectedModel || !selectedModel.enabled) {
        addMessage('model', '请选择已启用的图片任务模型', 'error');
        return;
      }
      setInputValue(''); setIntentOptions([]); setIntentError('');
      // 1. Add User Message
      addMessage('user', currentInput, 'text', currentImageRefs, requestOptions);
      setAttachments([]); // Clear attachments after use

      // 2. Add Loading Indicator
      const loadingId = 'loading-' + Date.now();
      currentLoadingIdRef.current = loadingId; // 保存当前加载消息 ID
      setMessages(prev => [...prev, {
        id: loadingId,
        role: 'model',
        type: 'system',
        text: isObjectExtraction ? '正在提取对象…' : '正在生成中...',
        timestamp: Date.now()
      }]);

      // 3. 创建可取消的请求（使用真正的可取消 AI 服务方法）
      setIsRequestActive(true);
      let request: CancellableRequest<string>;
      
      // 直接使用可取消的 AI 服务方法，支持真正的后端取消
      if (currentBase64s.length > 0) {
        // Edit/Ref Mode - 使用可取消的编辑方法
        request = editMultiImagesCancellable(
          currentBase64s,
          currentInput,
          modelSettings.imageSize || undefined,
          modelSettings.aspectRatio || undefined,
          thinkingLevels.includes(thinkingLevel) ? thinkingLevel : thinkingLevels[0],
          requestOptions
        );
      } else {
        // Generate Mode - 使用可取消的生成方法
        request = generateImageCancellable(
          currentInput,
          { ...modelSettings, provider: activeProvider, model: selectedModel.modelId, imageToolModel: undefined },
          undefined, // referenceImage
          undefined, // sketchImage
          thinkingLevels.includes(thinkingLevel) ? thinkingLevel : thinkingLevels[0]
        );
      }
      
      setCurrentRequest(request);
      
      try {
        // 等待请求完成
        const resultImageRef = await request.promise;
        
        // 检查请求是否已被取消
        if (request.isAborted()) {
          // 移除加载指示器（如果还存在）
          if (currentLoadingIdRef.current === loadingId) {
            setMessages(prev => prev.filter(msg => msg.id !== loadingId));
            currentLoadingIdRef.current = null;
          }
          return;
        }
        
        // 4. Success: Remove loading and add result message with image
        if (currentLoadingIdRef.current === loadingId) {
          setMessages(prev => prev.filter(msg => msg.id !== loadingId));
          currentLoadingIdRef.current = null;
        }
        
        // 添加结果到画布
        onAddToCanvas(resultImageRef);
        
        // 添加成功消息
        addMessage('model', isObjectExtraction ? '对象提取完成' : '生成完成', 'text', [resultImageRef]);

      } catch (err: any) {
        // 检查是否是取消错误
        if (request.isAborted() || err?.message === 'Request was cancelled' || currentRequest?.isAborted()) {
          // 移除加载指示器（如果还存在）
          if (currentLoadingIdRef.current === loadingId) {
            setMessages(prev => prev.filter(msg => msg.id !== loadingId));
            currentLoadingIdRef.current = null;
          }
          return;
        }
        
        // 5. Error: Remove loading and add error message
        if (currentLoadingIdRef.current === loadingId) {
          setMessages(prev => prev.filter(msg => msg.id !== loadingId));
          currentLoadingIdRef.current = null;
        }
        addMessage('model', `图片处理失败：${errorMessage(err)}`, 'error');
        console.error(err);
      } finally {
        // 清理请求状态
        setCurrentRequest(null);
        setIsRequestActive(false);
        // 确保清理 loadingId（防止内存泄漏）
        if (currentLoadingIdRef.current === loadingId) {
          currentLoadingIdRef.current = null;
        }
      }
    }, 300); // 300ms 防抖延迟
  };
  
  
  // 清理防抖定时器
  useEffect(() => {
    return () => {
      if (submitDebounceRef.current) {
        clearTimeout(submitDebounceRef.current);
      }
      intentRequestVersionRef.current += 1;
      currentIntentRequestRef.current?.abort();
      currentIntentRequestRef.current = null;
    };
  }, []);

  // 清除聊天历史记录
  const handleClearChatHistory = () => {
    setConfirmDialog({
      isOpen: true,
      type: 'warning',
      title: '清除聊天历史',
      message: '确定要清除所有聊天历史记录吗？此操作无法撤销。',
      confirmText: '确定清除',
      cancelText: '取消',
      onConfirm: async () => {
        setConfirmDialog(prev => ({ ...prev, isOpen: false }));
        try {
          await clearChatHistory();
          // 清除后重置为欢迎消息
          setMessages([
            { 
              id: '1', 
              role: 'model', 
              type: 'text',
              text: '欢迎使用ArtifexBot。输入提示词即可生成和编辑图片。', 
              timestamp: Date.now() 
            }
          ]);
          // 更新消息快照
          prevMessagesRef.current = [
            {
              id: '1',
              role: 'model',
              type: 'text',
              text: '欢迎使用ArtifexBot。输入提示词即可生成和编辑图片。',
              timestamp: Date.now(),
              images: undefined
            }
          ];
        } catch (error) {
          console.error('Failed to clear chat history:', error);
          // 显示错误提示
          setConfirmDialog({
            isOpen: true,
            type: 'alert',
            title: '清除失败',
            message: '清除历史记录失败，请重试。',
            confirmText: '确定',
            onConfirm: () => {
              setConfirmDialog(prev => ({ ...prev, isOpen: false }));
            }
          });
        }
      }
    });
  };

  const ratios: { label: string, value: AspectRatio }[] = [
    { label: '1:1', value: '1:1' },
    { label: '16:9', value: '16:9' },
    { label: '9:16', value: '9:16' },
    { label: '4:3', value: '4:3' },
    { label: '3:4', value: '3:4' },
  ];

  const sizes: ImageSize[] = ['1K', '2K', '4K'];

  return (
    <>
      {/* 确认对话框 */}
      <ConfirmDialog
        isOpen={confirmDialog.isOpen}
        type={confirmDialog.type}
        title={confirmDialog.title}
        message={confirmDialog.message}
        confirmText={confirmDialog.confirmText}
        cancelText={confirmDialog.cancelText}
        onConfirm={confirmDialog.onConfirm}
        onCancel={() => setConfirmDialog(prev => ({ ...prev, isOpen: false }))}
      />
      
      <div className="relative h-full bg-slate-950 flex flex-col overflow-hidden border-r border-slate-800" style={{ width: SIDEBAR_WIDTH }}>
      {/* Main Content Wrapper */}
      <div className="w-full h-full relative flex flex-col">

          {/* Chat History Header with Clear Button */}
          {messages.some(msg => msg.role === 'user') && (
            <div className="px-5 pt-4 pb-2 flex items-center justify-between border-b border-slate-800/50">
              <div className="text-xs text-slate-500 font-medium">
                聊天历史 ({messages.filter(msg => msg.role === 'user').length} 条对话)
              </div>
              <button
                onClick={handleClearChatHistory}
                disabled={isLayerRunning}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-slate-400 hover:text-red-400 hover:bg-red-500/10 rounded-lg transition-colors group"
                title="清除聊天历史"
              >
                <Trash2 size={14} className="group-hover:scale-110 transition-transform" />
                <span>清除</span>
              </button>
            </div>
          )}

          {/* Chat History */}
          <div
            className="flex-1 overflow-y-auto px-5 py-6 space-y-6 scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-transparent"
          >
            {messages.filter(msg => !msg.layerNames?.length).map((msg) => (
              <div 
                key={msg.id} 
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'} group/message`}
              >
                <div className={`relative max-w-[95%] ${msg.role === 'user' ? 'ml-auto' : 'mr-auto'}`}>
                  
                  {/* Model Label (Outside Bubble) */}
                  {msg.role === 'model' && msg.type === 'text' && (
                    <div className="flex items-center gap-2 mb-1.5 ml-1 text-blue-400 text-xs font-bold uppercase tracking-wider opacity-80">
                      <Bot size={12} /> ArtifexBot
                    </div>
                  )}

                  <div 
                    className={`rounded-2xl px-5 py-3.5 text-sm leading-relaxed shadow-sm transition-all ${
                      msg.type === 'system' ? 'bg-slate-800/30 text-slate-400 italic border border-slate-800/50 flex items-center gap-3 px-4 py-3' :
                      msg.type === 'error' ? 'bg-red-900/20 text-red-400 border border-red-900/30' :
                      msg.role === 'user' 
                        ? 'bg-blue-600 text-white rounded-br-sm shadow-blue-900/20' 
                        : 'bg-slate-800 text-slate-200 rounded-bl-sm border border-slate-700/50 shadow-slate-900/50'
                    }`}
                  >

                     {/* Loading State Spinner */}
                     {msg.type === 'system' && msg.text.includes('正在') && (
                       <Loader2 size={16} className="animate-spin text-blue-400" />
                     )}
                    
                    {/* Thumbnails in Chat */}
                    {msg.mode === 'layers' && msg.role === 'user' ? (
                      <div className="flex min-w-0 items-center gap-3">
                        {msg.images?.[0] && <img src={normalizeAttachmentSrc(msg.images[0])} alt="分层原图"
                          loading="lazy" className="h-10 w-10 shrink-0 rounded-md object-contain bg-slate-900/40" />}
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-blue-100">分层</p>
                          {msg.text && <p className="whitespace-pre-wrap break-words">{msg.text}</p>}
                        </div>
                      </div>
                    ) : msg.images && msg.images.length > 0 && (
                      <div className="flex flex-wrap gap-3 mb-3 mt-1">
                        {msg.images.map((src, idx) => {
                          // 生成唯一的图片标识符
                          const imageKey = `${msg.id}-${idx}`;
                          const isLoaded = loadedImages.has(imageKey);
                          
                          return (
                            <div 
                              key={idx} 
                              className="relative group/image w-full aspect-square max-w-[280px] rounded-xl overflow-hidden border border-white/10 bg-black/30 shadow-lg"
                              style={{ minHeight: '280px' }}
                            >
                              {/* 骨架屏加载指示器 */}
                              {!isLoaded && (
                                <div className="absolute inset-0 bg-gradient-to-br from-slate-800/80 to-slate-900/80 animate-pulse flex items-center justify-center z-10">
                                  <div className="flex flex-col items-center gap-2">
                                    <Loader2 size={32} className="animate-spin text-blue-400/60" />
                                    <span className="text-xs text-slate-400/60">加载中...</span>
                                  </div>
                                </div>
                              )}
                              
                              {/* 实际图片 */}
                              <img
                                src={normalizeAttachmentSrc(src)}
                                className={`w-full h-full object-contain transition-opacity duration-500 ${
                                  isLoaded ? 'opacity-100' : 'opacity-0'
                                }`}
                                alt={msg.mode === 'layers' ? '分层合成图' : 'result'}
                                onLoad={() => {
                                  setLoadedImages(prev => new Set(prev).add(imageKey));
                                  handleMessageMediaLoad();
                                }}
                                onError={() => {
                                  setLoadedImages(prev => new Set(prev).add(imageKey));
                                  handleMessageMediaLoad();
                                }}
                              />
                              
                              {/* Image Overlay Actions - 只在图片加载完成后显示 */}
                              {isLoaded && msg.mode !== 'layers' && (
                                <div className="absolute inset-0 bg-black/50 opacity-0 group-hover/image:opacity-100 transition-all duration-200 flex flex-col items-center justify-center gap-3 backdrop-blur-[2px]">
                                  <button 
                                    onClick={() => onAddToCanvas(src)}
                                    disabled={isLayerRunning}
                                    className="w-32 px-4 py-2 bg-blue-600/80 text-white rounded-lg hover:bg-blue-600 hover:text-white transition-all hover:scale-105 shadow-xl border border-blue-500/30 text-sm font-medium whitespace-nowrap"
                                    title="添加到画布"
                                  >
                                    添加到画布
                                  </button>
                                  <button 
                                    onClick={() => void handleAddToReference(src)}
                                    disabled={isLayerRunning}
                                    className="w-32 px-4 py-2 bg-purple-600/80 text-white rounded-lg hover:bg-purple-600 hover:text-white transition-all hover:scale-105 shadow-xl border border-purple-500/30 text-sm font-medium whitespace-nowrap"
                                    title="作为参考"
                                  >
                                    作为参考
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    
                    {(msg.mode !== 'layers' || msg.role !== 'user') && (msg.text || msg.operationOptions?.operation === 'extract_object') && (
                      <p className="whitespace-pre-wrap break-words" role={msg.type === 'system' ? 'status' : undefined}>{msg.text || '提取指定对象'}</p>
                    )}
                    {msg.mode === 'layers' && msg.role === 'model' && (msg.layerResult || !!msg.images?.length) && (
                      <button type="button" onClick={() => onRestoreLayer(msg)} disabled={isLayerRunning || !msg.layerResult}
                        title={msg.layerResult ? '将分层组件添加到画布' : '此记录缺少可恢复的图层'}
                        className="mt-3 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-white hover:bg-blue-500 disabled:opacity-50">
                        <Layers size={15} />添加到画布
                      </button>
                    )}
                  </div>

                  {/* Edit/Reuse Button */}
                  {msg.role === 'user' && (
                    <div className="flex justify-center mt-2">
                      <button
                        type="button"
                        onClick={() => handleReusePrompt(msg)}
                        disabled={isLayerRunning}
                        className="inline-flex min-h-10 min-w-[96px] items-center justify-center gap-2 rounded-full border border-blue-400/50 bg-blue-500/15 px-4 py-2 text-xs font-semibold text-blue-200 shadow-lg shadow-blue-950/30 transition-all hover:border-blue-300 hover:bg-blue-500 hover:text-white hover:shadow-blue-900/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 active:scale-95"
                        title="重新编辑这条消息"
                        aria-label="重新编辑这条消息"
                      >
                        <Edit2 size={15} aria-hidden="true" />
                        <span>重新编辑</span>
                      </button>
                    </div>
                  )}
                </div>
                
                <span className="text-[10px] text-slate-500 mt-1.5 px-2 opacity-60">
                  {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
            ))}
            <div ref={chatEndRef} />
          </div>

          {/* Input Area */}
          <div className="p-5 bg-slate-950 border-t border-slate-800 z-20">
            <div className="layer-mode-switch" role="group" aria-label="对话模式">
              {([{ mode: 'normal', label: '普通' }, { mode: 'layers', label: '分层' }] as const).map(({ mode, label }) => (
                <button key={mode} type="button" aria-pressed={composerMode === mode}
                  disabled={isLayerRunning || (mode === 'layers' && (isPreparingRequest || isRequestActive))}
                  onClick={() => {
                    if (mode === 'layers') closeIntentOptions();
                    setComposerMode(mode);
                  }}>{label}</button>
              ))}
            </div>
            <div hidden={composerMode !== 'layers'}>
              <LayerComposer ai={aiSettings} source={layerSource} onSourceChange={setLayerSource}
                instructions={layerInstructions} onInstructionsChange={setLayerInstructions}
                images={images} onSubmit={submitLayer} isRunning={isLayerRunning} onCancel={onCancelLayer}
                blocked={isRequestActive || isPreparingRequest || isRecognizingIntent} />
            </div>
            <form onSubmit={handleSubmit} className={`relative group/input ${composerMode === 'normal' ? '' : 'hidden'}`}
              hidden={composerMode !== 'normal'}>
          {operation && <div className="mb-2 rounded-md border border-blue-500/20 bg-blue-500/5 px-2 py-1 text-xs text-blue-300">
            <div className="flex items-center justify-between gap-2">
              <span>{operationNames[operation]}{isObjectExtraction ? (objectRegion ? ' · 已框选' : '') : ' · 专用约束已启用'}</span>
              <button type="button" onClick={() => setAttachments(items => items.map(({ operation, maskImage, outputSize, objectRegion, ...item }) => item))} aria-label="取消专用操作约束">×</button>
            </div>
            {objectExtractionError && <p role="status" className="mt-1 text-amber-300">{objectExtractionError}</p>}
          </div>}

              <IntentOptionsPanel
                options={intentOptions}
                isLoading={isRecognizingIntent}
                error={intentError}
                onSelect={handleSelectIntent}
                onClose={closeIntentOptions}
              />
              
              <div
                data-prompt-composer
                onDrop={handleDrop}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDragEnter={handleDragEnter}
                className={`relative rounded-2xl transition-all duration-200 flex flex-col ${
                  isDragging ? 'ring-2 ring-blue-500 bg-slate-800' : 'bg-slate-900 border border-slate-700 hover:border-slate-600 focus-within:border-slate-500 focus-within:ring-1 focus-within:ring-slate-500/50'
                }`}
              >
                {/* Internal Attachment Preview */}
                {resolvedAttachments.length > 0 && (
                  <div className="flex items-center gap-3 overflow-x-auto p-3 pr-24 border-b border-white/5 mx-1">
                    {resolvedAttachments.map((img) => (
                      <div key={img.id} className="relative group shrink-0">
                        <div className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-lg border border-slate-700 bg-slate-800 shadow-sm">
                          {objectRegion && img.id === attachments[0]?.id ? (
                            <div className="relative max-h-full max-w-full">
                              <img src={img.src} alt="抠图原图" className="block max-h-[54px] max-w-full" />
                              <ObjectRegionOutline region={objectRegion} />
                            </div>
                          ) : <img src={img.src} alt="Attachment" className="w-full h-full object-cover opacity-80 group-hover:opacity-100 transition-opacity" />}
                        </div>
                        <button 
                          type="button"
                          onClick={() => setAttachments(attachments.filter(a => a.id !== img.id))}
                          className="absolute -top-2 -right-2 bg-slate-700 text-slate-300 hover:bg-red-500 hover:text-white rounded-full p-1 transition-colors shadow-md border border-slate-600"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <textarea
                  id="ordinary-chat-prompt"
                  ref={textareaRef}
                  disabled={isLayerRunning}
                  value={inputValue}
                  onChange={(e) => {
                    setInputValue(e.target.value);
                    if (intentOptions.length > 0 || intentError) {
                      setIntentOptions([]);
                      setIntentError('');
                    }
                  }}
                  onPaste={handlePaste}
                  placeholder={
                    isObjectExtraction ? '可补充对象描述' : resolvedAttachments.length > 0
                      ? "输入提示词..." 
                      : "输入提示词，或拖拽图片到这里..."
                  }
                  className="w-full bg-transparent p-4 pr-24 text-base text-slate-200 placeholder:text-slate-500 focus:outline-none resize-none min-h-[50px] max-h-[200px] scrollbar-hide leading-normal"
                  rows={resolvedAttachments.length > 0 ? 2 : 3}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      handleSubmit(e);
                    }
                  }}
                />
                
                <input type="file" ref={fileInputRef} className="hidden" accept="image/*" multiple onChange={handleFileSelect} />
                <div className="composer-footer">
                  {aiSettings && <OperationModels
                    ai={aiSettings} value={modelSettings} onChange={setModelSettings} disabled={isRequestActive || isLayerRunning || isPreparingRequest}
                    onUpload={() => fileInputRef.current?.click()}
                    onRecognize={handleRecognizeIntent}
                    canRecognize={!isObjectExtraction && hasDraft}
                    recognizing={isRecognizingIntent}
                    configuration={<>
                      <fieldset className="composer-config__field">
                        <legend>宽高比</legend>
                        <div className="composer-config__choices" role="group" aria-label="宽高比">
                          {resolvedAttachments.length > 0 && <button type="button" aria-pressed={modelSettings.aspectRatio === ""} onClick={() => setModelSettings({ ...modelSettings, aspectRatio: "" })}>原图</button>}
                          {ratios.map(r => <button key={r.value} type="button" aria-pressed={(modelSettings.aspectRatio || (resolvedAttachments.length ? "" : "1:1")) === r.value} onClick={() => setModelSettings({ ...modelSettings, aspectRatio: r.value })}>{r.label}</button>)}
                        </div>
                      </fieldset>
                      <fieldset className="composer-config__field">
                        <legend>分辨率</legend>
                        <div className="composer-config__choices" role="group" aria-label="分辨率">
                          {resolvedAttachments.length > 0 && <button type="button" aria-pressed={modelSettings.imageSize === ""} onClick={() => setModelSettings({ ...modelSettings, imageSize: "" })}>自动</button>}
                          {sizes.map(size => <button key={size} type="button" aria-pressed={(modelSettings.imageSize || (resolvedAttachments.length ? "" : "1K")) === size} onClick={() => setModelSettings({ ...modelSettings, imageSize: size })}>{size}</button>)}
                        </div>
                        <p>实际输出尺寸受模型限制。</p>
                      </fieldset>
                      {supportsThinking && <fieldset className="composer-config__field">
                        <legend>思考强度</legend>
                        <div className="composer-config__choices" role="group" aria-label="思考强度">
                          {thinkingLevels.map(level => <button key={level} type="button" aria-pressed={(thinkingLevels.includes(thinkingLevel) ? thinkingLevel : thinkingLevels[0]) === level} onClick={() => setThinkingLevel(level)}>{{ low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高' }[level]}</button>)}
                        </div>
                      </fieldset>}
                    </>}
                  />}
                    <button
                      type="submit"
                      disabled={isLayerRunning || isPreparingRequest || (!isRequestActive && !canSubmitDraft)}
                      onClick={(e) => {
                        // 如果请求正在进行中，点击应该取消请求
                        if (isRequestActive) {
                          e.preventDefault();
                          handleCancelRequest();
                          return;
                        }
                        // 否则正常提交
                        handleSubmit(e);
                      }}
                      className={`p-2.5 rounded-xl transition-all duration-200 flex items-center justify-center
                        ${!isRequestActive && !canSubmitDraft
                          ? 'bg-slate-800 text-slate-600 cursor-not-allowed' 
                          : isRequestActive
                          ? 'bg-red-600 text-white hover:bg-red-500 shadow-lg shadow-red-600/20 transform hover:scale-105 active:scale-95'
                          : 'bg-blue-600 text-white hover:bg-blue-500 shadow-lg shadow-blue-600/20 transform hover:scale-105 active:scale-95'}`}
                      title={isRequestActive ? '点击取消请求' : '发送请求'}
                    >
                      {isRequestActive ? (
                        <StopIcon size={18} className="text-white" />
                      ) : (
                        <Send size={18} />
                      )}
                    </button>
                </div>

                {/* Drag Overlay */}
                {isDragging && (
                  <div className="absolute inset-0 flex items-center justify-center bg-slate-900/95 rounded-2xl backdrop-blur-sm pointer-events-none z-50 border-2 border-blue-500 border-dashed">
                    <div className="text-blue-400 font-bold flex flex-col items-center gap-2">
                      <Paperclip size={28} />
                      <span className="text-sm">松开以添加参考图</span>
                    </div>
                  </div>
                )}
              </div>
            </form>
          </div>
        </div>
      </div>
    </>
  );
};

export default Sidebar;
