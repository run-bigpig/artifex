package provider

import (
	"artifex/core/types"
	"bytes"
	"context"
	_ "embed"
	"encoding/base64"
	"fmt"
	"image/gif"
	"image/png"
	"math"
	"net/http"
	"strings"
	"time"

	"google.golang.org/genai"
)

// Based on https://aistudio.google.com/docs/image-generation?generate-content=true#layer-decomposition
//
//go:embed prompts/decompose_image.txt
var layerInstructions string

func (p *GeminiProvider) DecomposeImage(ctx context.Context, input types.LayerDecompositionRequest, model string) ([]LayerImage, error) {
	model = strings.TrimSpace(model)
	if model == "" {
		return nil, fmt.Errorf("请在应用设置中配置分层模型")
	}
	if input.Width <= 0 || input.Height <= 0 {
		return nil, fmt.Errorf("无法读取原图尺寸")
	}
	imageSize := input.ImageSize
	if imageSize == "" {
		imageSize = "2K"
	}
	if imageSize != "1K" && imageSize != "2K" {
		return nil, fmt.Errorf("分层分辨率仅支持 1K 或 2K")
	}
	if input.LayerCount != 0 && (input.LayerCount < minDecompositionLayers || input.LayerCount > maxDecompositionLayers) {
		return nil, fmt.Errorf("目标层数需要在 %d 至 %d 之间", minDecompositionLayers, maxDecompositionLayers)
	}
	source, err := layerSourceBlob(input.Image)
	if err != nil {
		return nil, err
	}
	prompt := layerInstructions
	if hint := strings.TrimSpace(input.Instructions); hint != "" {
		prompt += "\nRequested elements or grouping preferences:\n" + hint
	}
	if input.LayerCount != 0 {
		prompt += fmt.Sprintf("\nAim for %d layers in total, including the background. Group related elements to reach this count without inventing content.", input.LayerCount)
	}
	const timeout = 6 * time.Minute
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	// AUTO is the API default. Forcing transparency here would also clear the base layer.
	config := &genai.GenerateContentConfig{
		// Request both final layers and their names.
		ResponseModalities: []string{"TEXT", "IMAGE"},
		ImageConfig: &genai.ImageConfig{
			ImageSize: imageSize, AspectRatio: layerAspectRatio(input.Width, input.Height),
		},
		ThinkingConfig: geminiThinking(model, "high"),
	}
	result, err := p.client.Models.GenerateContent(ctx, model,
		[]*genai.Content{{Role: genai.RoleUser, Parts: []*genai.Part{{InlineData: source}, {Text: prompt}}}},
		config)
	if err != nil {
		return nil, fmt.Errorf("Gemini 分层失败: %w", err)
	}
	return readDecomposedLayers(ctx, result)
}

func layerSourceBlob(dataURL string) (*genai.Blob, error) {
	header, encoded, ok := strings.Cut(dataURL, ",")
	if !ok || !strings.HasPrefix(header, "data:image/") || !strings.HasSuffix(header, ";base64") {
		return nil, fmt.Errorf("无法读取分层原图")
	}
	const maxInlineBytes = 20 * 1024 * 1024
	if len(encoded) > maxInlineBytes {
		return nil, fmt.Errorf("分层原图编码超过 20 MB，请压缩后重试")
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(data) == 0 {
		return nil, fmt.Errorf("无法读取分层原图")
	}
	mime := http.DetectContentType(data)
	switch mime {
	case "image/png", "image/jpeg", "image/webp":
		return &genai.Blob{MIMEType: mime, Data: data}, nil
	case "image/gif":
		frame, err := gif.Decode(bytes.NewReader(data))
		if err != nil {
			return nil, err
		}
		var encoded bytes.Buffer
		if err := png.Encode(&encoded, frame); err != nil {
			return nil, err
		}
		return &genai.Blob{MIMEType: "image/png", Data: encoded.Bytes()}, nil
	default:
		return nil, fmt.Errorf("分层原图需要 PNG、JPEG、WebP 或 GIF 格式")
	}
}

func layerAspectRatio(width, height int) string {
	// Native model sizes can round a preset by a few pixels. Leave other ratios to the source image.
	const relativeTolerance = 0.01
	ratio := float64(width) / float64(height)
	for _, size := range [][2]int{{1, 1}, {2, 3}, {3, 2}, {3, 4}, {4, 3}, {4, 5}, {5, 4}, {9, 16}, {16, 9}, {21, 9}, {1, 4}, {4, 1}, {1, 8}, {8, 1}} {
		target := float64(size[0]) / float64(size[1])
		if math.Abs(ratio/target-1) <= relativeTolerance {
			return fmt.Sprintf("%d:%d", size[0], size[1])
		}
	}
	return ""
}
