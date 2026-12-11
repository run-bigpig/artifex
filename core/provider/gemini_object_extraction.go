package provider

import (
	"artifex/core/types"
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"strings"

	"golang.org/x/image/draw"
	"google.golang.org/genai"
)

const objectExtractionModel = "gemini-nano-banana-3"

func (p *GeminiProvider) extractObject(ctx context.Context, params types.MultiImageEditParams) (string, error) {
	model, err := p.selectModel(params.Model, "image")
	if err != nil || model != objectExtractionModel {
		return "", fmt.Errorf("提取指定对象需要已启用的 Gemini 模型 %s", objectExtractionModel)
	}
	if len(params.Images) != 1 {
		return "", fmt.Errorf("提取指定对象需要一张原图")
	}
	if params.ImageSize != "" && !oneOf(params.ImageSize, "1K", "2K", "4K") {
		return "", fmt.Errorf("不支持的图片尺寸")
	}
	guide, err := objectRegionGuide(params.Images[0], params.ObjectRegion)
	if err != nil {
		return "", err
	}
	prompt := "Extract exactly one object from the first image, using the red box in the second image to locate it. " +
		"The second image is a location guide only. Preserve the object's original appearance and complete silhouette, including any parts extending outside the box. " +
		"Exclude adjacent objects and the red outline. Center the isolated object on a fully transparent background and return a single RGBA PNG."
	if description := strings.TrimSpace(params.Prompt); description != "" {
		prompt += "\nOptional target details within the marked area: " + description
	}
	parts, err := geminiParts(prompt, []string{params.Images[0], guide})
	if err != nil {
		return "", err
	}
	size := params.ImageSize
	if size == "" {
		size = "2K"
	}
	contents := []*genai.Content{{Role: genai.RoleUser, Parts: parts}}
	response, err := p.client.Models.GenerateContent(ctx, model, contents, &genai.GenerateContentConfig{
		ResponseModalities: []string{"TEXT", "IMAGE"},
		ImageConfig:        &genai.ImageConfig{ImageSize: size, AspectRatio: params.AspectRatio},
		HTTPOptions: &genai.HTTPOptions{
			APIVersion: "v1beta",
			ExtraBody: map[string]any{"generationConfig": map[string]any{
				"imageConfig": map[string]any{"background": "TRANSPARENT"},
			}},
		},
	})
	if err != nil {
		return "", err
	}
	return extractTransparentObject(response)
}

func objectRegionGuide(source string, region *types.ObjectRegion) (string, error) {
	const maxSourcePixels = 40 * 1024 * 1024
	const maxGuideSide = 1600
	if region == nil || !(region.X >= 0 && region.Y >= 0 && region.Width > 0 && region.Height > 0 &&
		region.X+region.Width <= 1 && region.Y+region.Height <= 1) {
		return "", fmt.Errorf("请重新框选有效的对象选区")
	}
	data, _, err := decodeImageData(source)
	if err != nil {
		return "", err
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Height < 1 || cfg.Width < 1 || cfg.Width > maxSourcePixels/cfg.Height {
		return "", fmt.Errorf("抠图原图无法读取或像素过多")
	}
	original, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return "", fmt.Errorf("无法解码抠图原图: %w", err)
	}
	scale := math.Min(1, float64(maxGuideSide)/float64(max(cfg.Width, cfg.Height)))
	width, height := max(1, int(float64(cfg.Width)*scale)), max(1, int(float64(cfg.Height)*scale))
	guide := image.NewNRGBA(image.Rect(0, 0, width, height))
	draw.ApproxBiLinear.Scale(guide, guide.Bounds(), original, original.Bounds(), draw.Src, nil)
	markObjectRegion(guide, *region)
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, guide); err != nil {
		return "", fmt.Errorf("无法生成抠图定位图: %w", err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(encoded.Bytes()), nil
}

func markObjectRegion(guide *image.NRGBA, region types.ObjectRegion) {
	width, height := float64(guide.Bounds().Dx()), float64(guide.Bounds().Dy())
	box := image.Rect(
		int(region.X*width), int(region.Y*height),
		int(math.Ceil((region.X+region.Width)*width)), int(math.Ceil((region.Y+region.Height)*height)),
	).Intersect(guide.Bounds())
	stroke := max(1, min(int(max(width, height)/160), min(box.Dx(), box.Dy())/4))
	red := image.NewUniform(color.NRGBA{R: 255, A: 255})
	for _, edge := range []image.Rectangle{
		image.Rect(box.Min.X, box.Min.Y, box.Max.X, box.Min.Y+stroke),
		image.Rect(box.Min.X, box.Max.Y-stroke, box.Max.X, box.Max.Y),
		image.Rect(box.Min.X, box.Min.Y, box.Min.X+stroke, box.Max.Y),
		image.Rect(box.Max.X-stroke, box.Min.Y, box.Max.X, box.Max.Y),
	} {
		draw.Draw(guide, edge.Intersect(box), red, image.Point{}, draw.Src)
	}
}

func extractTransparentObject(response *genai.GenerateContentResponse) (string, error) {
	const maxOutputPixels = 25 * 1024 * 1024
	result, err := extractImageFromGeminiResponse(response)
	if err != nil {
		return "", err
	}
	data, format, err := decodeImageData(result)
	if err != nil || format != "png" {
		return "", fmt.Errorf("模型未返回透明 PNG")
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Height < 1 || cfg.Width < 1 || cfg.Width > maxOutputPixels/cfg.Height {
		return "", fmt.Errorf("抠图结果无法读取或像素过多")
	}
	pixels, err := png.Decode(bytes.NewReader(data))
	if err != nil || !hasCutout(pixels) {
		return "", fmt.Errorf("抠图结果缺少透明背景或可见对象")
	}
	return result, nil
}
