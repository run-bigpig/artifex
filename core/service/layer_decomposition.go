package service

import (
	"artifex/core/provider"
	"artifex/core/types"
	"context"
	"fmt"
	"strings"
)

type layerProvider interface {
	DecomposeImage(context.Context, types.LayerDecompositionRequest, string) ([]provider.LayerImage, error)
}

type layerInstructionRewriter interface {
	RewriteLayerInstructions(context.Context, types.LayerDecompositionRequest) (string, error)
}

func (a *AIService) DecomposeImage(input types.LayerDecompositionRequest, requestID string) ([]types.ImageLayer, error) {
	if a.imageStorage == nil || a.contextManager == nil {
		return nil, fmt.Errorf("分层服务尚未就绪")
	}
	ctx, err := a.contextManager.CreateRequestContext(requestID)
	if err != nil {
		return nil, err
	}
	defer a.contextManager.CleanupRequest(requestID)

	decomposer, model, err := a.getLayerOperation(input)
	if err != nil {
		return nil, err
	}
	input.Image, err = a.loadLayerSource(input.Image)
	if err != nil {
		return nil, err
	}
	result, err := decomposer.DecomposeImage(ctx, input, model)
	if err != nil {
		return nil, err
	}
	layers := make([]types.ImageLayer, 0, len(result))
	for _, layer := range result {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		src, err := a.imageStorage.saveImageBytes(layer.Data, layer.MIMEType)
		if err != nil {
			return nil, err
		}
		layers = append(layers, types.ImageLayer{Name: layer.Name, Src: src})
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return layers, nil
}

func (a *AIService) RewriteLayerInstructions(input types.LayerDecompositionRequest, requestID string) (string, error) {
	if a.imageStorage == nil || a.contextManager == nil {
		return "", fmt.Errorf("分层服务尚未就绪")
	}
	ctx, err := a.contextManager.CreateRequestContext(requestID)
	if err != nil {
		return "", err
	}
	defer a.contextManager.CleanupRequest(requestID)

	rewriter, err := a.getLayerRewriter(input)
	if err != nil {
		return "", err
	}
	input.Image, err = a.loadLayerSource(input.Image)
	if err != nil {
		return "", err
	}
	result, err := rewriter.RewriteLayerInstructions(ctx, input)
	if err != nil {
		return "", err
	}
	return result, ctx.Err()
}

func (a *AIService) getLayerRewriter(input types.LayerDecompositionRequest) (layerInstructionRewriter, error) {
	settings, err := a.loadAISettings()
	if err != nil {
		return nil, err
	}
	providerID := strings.TrimSpace(input.IntentProvider)
	if providerID == "" {
		connection, err := resolveLayerConnection(settings, strings.TrimSpace(input.Provider))
		if err != nil {
			return nil, err
		}
		providerID = connection.ID
	}
	for _, connection := range settings.Providers {
		if connection.ID != providerID || !connection.Enabled {
			continue
		}
		selected, err := a.GetProvider(providerID)
		if err != nil {
			return nil, err
		}
		rewriter, ok := selected.(layerInstructionRewriter)
		if !ok {
			return nil, fmt.Errorf("服务商 %s 不支持智能分层识别", connection.Name)
		}
		return rewriter, nil
	}
	return nil, fmt.Errorf("请在分层配置中选择已启用的识别服务商")
}

func (a *AIService) getLayerOperation(input types.LayerDecompositionRequest) (layerProvider, string, error) {
	settings, err := a.loadAISettings()
	if err != nil {
		return nil, "", err
	}
	connection, err := resolveLayerConnection(settings, strings.TrimSpace(input.Provider))
	if err != nil {
		return nil, "", err
	}
	model, err := resolveLayerModel(connection, strings.TrimSpace(input.Model))
	if err != nil {
		return nil, "", err
	}
	selected, err := a.GetProvider(connection.ID)
	if err != nil {
		return nil, "", fmt.Errorf("请检查应用设置中的 Gemini 连接配置: %w", err)
	}
	decomposer, ok := selected.(layerProvider)
	if !ok {
		return nil, "", fmt.Errorf("当前服务商不支持智能分层")
	}
	return decomposer, model, nil
}

func resolveLayerModel(connection types.ProviderConfig, model string) (string, error) {
	for _, entry := range connection.Models {
		if entry.Enabled && entry.Modality == "layer" && entry.ModelID != "" &&
			(model == "" || entry.ModelID == model) {
			return entry.ModelID, nil
		}
	}
	return "", fmt.Errorf("请从输入框选择服务商 %s 已启用的分层模型", connection.Name)
}

func resolveLayerConnection(settings types.AISettings, providerID string) (types.ProviderConfig, error) {
	var onlyGemini types.ProviderConfig
	count := 0
	for _, connection := range settings.Providers {
		if connection.Type != "gemini" || !connection.Enabled {
			continue
		}
		if providerID != "" {
			if connection.ID == providerID {
				return connection, nil
			}
			continue
		}
		if _, err := resolveLayerModel(connection, ""); err != nil {
			continue
		}
		if connection.ID == settings.DefaultProviderID {
			return connection, nil
		}
		onlyGemini = connection
		count++
	}
	if count == 1 {
		return onlyGemini, nil
	}
	return types.ProviderConfig{}, fmt.Errorf("请在输入框选择已配置分层模型的 Gemini 服务商")
}

func (a *AIService) loadLayerSource(ref string) (string, error) {
	if strings.HasPrefix(ref, "data:image/") {
		return ref, nil
	}
	if _, err := layerAssetPath(a.imageStorage, ref); err != nil {
		return "", err
	}
	return a.imageStorage.LoadImage(ref)
}

func layerAssetPath(storage *ImageStorage, ref string) (string, error) {
	if !strings.HasPrefix(strings.TrimPrefix(ref, "/"), "images/") {
		return "", fmt.Errorf("图层需要应用内图片引用")
	}
	return storage.GetImagePath(ref)
}
