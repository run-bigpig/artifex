package provider

import (
	"artifex/core/types"
	"context"
	_ "embed"
	"encoding/base64"
	"fmt"
	"strings"
	"time"

	openai "github.com/openai/openai-go/v3"
	"github.com/openai/openai-go/v3/responses"
	"google.golang.org/genai"
)

//go:embed prompts/rewrite_layer_instructions.txt
var rewriteLayerInstructions string

const layerRewriteTimeout = 90 * time.Second

func (p *GeminiProvider) RewriteLayerInstructions(ctx context.Context, input types.LayerDecompositionRequest) (string, error) {
	model, err := p.selectModel(strings.TrimSpace(input.IntentModel), "vision")
	if err != nil {
		return "", fmt.Errorf("请在分层配置中选择已启用的多模态模型")
	}
	source, err := layerSourceBlob(input.Image)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(ctx, layerRewriteTimeout)
	defer cancel()

	result, err := p.client.Models.GenerateContent(ctx, model,
		[]*genai.Content{{Role: genai.RoleUser, Parts: []*genai.Part{{InlineData: source}, {Text: layerRewriteDraft(input.Instructions)}}}},
		&genai.GenerateContentConfig{
			SystemInstruction:  &genai.Content{Parts: []*genai.Part{{Text: rewriteLayerInstructions}}},
			ResponseModalities: []string{"TEXT"},
		})
	if err != nil {
		return "", fmt.Errorf("智能改写失败: %w", err)
	}
	if result == nil || len(result.Candidates) == 0 || result.Candidates[0] == nil {
		return "", fmt.Errorf("文本模型未返回改写建议")
	}
	if reason := result.Candidates[0].FinishReason; reason != "" && reason != genai.FinishReasonStop {
		return "", fmt.Errorf("改写未完成（%s）", reason)
	}
	return layerRewriteText(result.Text())
}

func (p *OpenAIProvider) RewriteLayerInstructions(ctx context.Context, input types.LayerDecompositionRequest) (string, error) {
	model := strings.TrimSpace(input.IntentModel)
	if model == "" {
		model = p.settings.OpenAITextModel
	}
	if p.modelKind(model) != "multimodal" {
		return "", fmt.Errorf("请在分层配置中选择已启用的多模态模型")
	}
	source, err := layerSourceBlob(input.Image)
	if err != nil {
		return "", err
	}
	image := "data:" + source.MIMEType + ";base64," + base64.StdEncoding.EncodeToString(source.Data)
	request := responses.ResponseNewParams{
		Model: model, Input: responseInput(layerRewriteDraft(input.Instructions), []string{image}),
		Instructions: openai.String(rewriteLayerInstructions), Store: openai.Bool(false),
	}
	setReasoning(&request, model, "low")
	ctx, cancel := context.WithTimeout(ctx, layerRewriteTimeout)
	defer cancel()
	result, err := p.response(ctx, request)
	if err != nil {
		return "", fmt.Errorf("智能改写失败: %w", err)
	}
	return layerRewriteText(result.OutputText())
}

func layerRewriteDraft(instructions string) string {
	if draft := strings.TrimSpace(instructions); draft != "" {
		return draft
	}
	return "No draft supplied. Propose a grouping using the source image."
}

func layerRewriteText(text string) (string, error) {
	rewritten := strings.TrimSpace(text)
	if rewritten == "" {
		return "", fmt.Errorf("文本模型未返回改写建议")
	}
	return rewritten, nil
}
