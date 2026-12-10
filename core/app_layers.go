package core

import "artifex/core/types"

func (a *App) DecomposeImage(input types.LayerDecompositionRequest, requestID string) ([]types.ImageLayer, error) {
	return a.aiService.DecomposeImage(input, requestID)
}

func (a *App) RewriteLayerInstructions(input types.LayerDecompositionRequest, requestID string) (string, error) {
	return a.aiService.RewriteLayerInstructions(input, requestID)
}

func (a *App) ExportImageLayers(layers []types.ImageLayer) (string, error) {
	return a.fileService.ExportImageLayers(layers)
}
