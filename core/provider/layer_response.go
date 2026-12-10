package provider

import (
	"bytes"
	"context"
	"fmt"
	"image"
	_ "image/jpeg"
	"strings"
	"unicode/utf8"

	"google.golang.org/genai"
)

type LayerImage struct {
	Name     string
	MIMEType string
	Data     []byte
}

const minDecompositionLayers, maxDecompositionLayers = 3, 6

func readDecomposedLayers(ctx context.Context, response *genai.GenerateContentResponse) ([]LayerImage, error) {
	parts, err := finalLayerParts(response)
	if err != nil {
		return nil, err
	}
	if len(parts) < minDecompositionLayers || len(parts) > maxDecompositionLayers {
		return nil, fmt.Errorf("模型返回了 %d 个图层，需要 %d 至 %d 层", len(parts), minDecompositionLayers, maxDecompositionLayers)
	}
	layers := make([]LayerImage, 0, len(parts))
	var size image.Point
	for index, part := range parts {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		dimensions, err := validateLayer(part.blob, index)
		if err != nil {
			return nil, err
		}
		if index > 0 && dimensions != size {
			return nil, fmt.Errorf("第 %d 层与背景尺寸不一致", index+1)
		}
		size = dimensions
		layers = append(layers, LayerImage{Name: part.name, MIMEType: part.blob.MIMEType, Data: part.blob.Data})
	}
	return layers, nil
}

type namedLayerPart struct {
	name string
	blob *genai.Blob
}

func finalLayerParts(response *genai.GenerateContentResponse) ([]namedLayerPart, error) {
	if response == nil || len(response.Candidates) == 0 || response.Candidates[0] == nil {
		return nil, fmt.Errorf("Gemini 未返回分层结果")
	}
	candidate := response.Candidates[0]
	if candidate.Content == nil || (candidate.FinishReason != "" && candidate.FinishReason != genai.FinishReasonStop) {
		return nil, fmt.Errorf("分层未完成（%s）", candidate.FinishReason)
	}
	var layers []namedLayerPart
	var name string
	for _, part := range candidate.Content.Parts {
		if part == nil || part.Thought {
			continue
		}
		if part.Text != "" {
			name = readLayerName(part.Text)
		}
		if part.InlineData == nil {
			continue
		}
		index := len(layers)
		if name == "" {
			name = fmt.Sprintf("前景 %d", index)
		}
		if index == 0 {
			name = "背景"
		}
		layers = append(layers, namedLayerPart{name: name, blob: part.InlineData})
		name = ""
	}
	return layers, nil
}

func readLayerName(text string) string {
	const maxLabelRunes = 60
	for _, line := range strings.Split(text, "\n") {
		label, found := strings.CutPrefix(strings.TrimSpace(line), "LAYER:")
		label = strings.TrimSpace(label)
		if found && utf8.RuneCountInString(label) <= maxLabelRunes {
			return label
		}
	}
	return ""
}

func validateLayer(blob *genai.Blob, index int) (image.Point, error) {
	// A 2K layer has about four megapixels, including ultrawide formats.
	const maxPixels = 8 * 1024 * 1024
	cfg, format, err := image.DecodeConfig(bytes.NewReader(blob.Data))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > maxPixels/cfg.Height {
		return image.Point{}, fmt.Errorf("第 %d 层图片损坏或超出 2K 尺寸预算", index+1)
	}
	if blob.MIMEType != "image/"+format || (format != "png" && !(index == 0 && format == "jpeg")) {
		return image.Point{}, fmt.Errorf("第 %d 层的图片格式无效", index+1)
	}
	pixels, _, err := image.Decode(bytes.NewReader(blob.Data))
	if err != nil {
		return image.Point{}, fmt.Errorf("第 %d 层无法解码: %w", index+1, err)
	}
	opaque := pixels.(interface{ Opaque() bool }).Opaque()
	if index == 0 && !opaque {
		return image.Point{}, fmt.Errorf("背景图层含有透明区域")
	}
	if index > 0 && (opaque || !hasCutout(pixels)) {
		return image.Point{}, fmt.Errorf("第 %d 层缺少可用的透明前景", index+1)
	}
	return image.Pt(cfg.Width, cfg.Height), nil
}

func hasCutout(img image.Image) bool {
	const minAlpha = 16 * 257 // Ignore trace alpha below 16/255.
	var empty, visible bool
	bounds := img.Bounds()
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			_, _, _, alpha := img.At(x, y).RGBA()
			empty = empty || alpha < minAlpha
			visible = visible || alpha >= minAlpha
			if empty && visible {
				return true
			}
		}
	}
	return false
}
