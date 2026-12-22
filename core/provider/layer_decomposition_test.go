package provider

import (
	"artifex/core/types"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"google.golang.org/genai"
)

func layerFixtures(t *testing.T) []*genai.Part {
	t.Helper()
	var bg, fg bytes.Buffer
	pixels := image.NewNRGBA(image.Rect(0, 0, 4, 3))
	pixels.SetNRGBA(1, 1, color.NRGBA{R: 255, A: 255})
	if err := jpeg.Encode(&bg, pixels, nil); err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(&fg, pixels); err != nil {
		t.Fatal(err)
	}
	background := &genai.Blob{MIMEType: "image/jpeg", Data: bg.Bytes()}
	overlay := &genai.Blob{MIMEType: "image/png", Data: fg.Bytes()}
	return []*genai.Part{
		{Thought: true, InlineData: overlay}, {InlineData: background},
		{Text: "LAYER: 角色"}, {InlineData: overlay}, {Text: "LAYER: 前景枝叶"}, {InlineData: overlay},
	}
}

func TestDecomposeImageUsesGuidedMultimodalRequest(t *testing.T) {
	parts := layerFixtures(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Contents         []genai.Content
			GenerationConfig genai.GenerateContentConfig
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		if r.URL.Path != "/v1beta/models/custom-layer-model:generateContent" {
			t.Error(r.URL.Path)
		}
		if len(req.Contents) != 1 || len(req.Contents[0].Parts) != 2 {
			t.Error("missing image or prompt")
			return
		}
		input := req.Contents[0].Parts
		if input[0].InlineData == nil || input[0].InlineData.MIMEType != "image/jpeg" {
			t.Error("wrong input MIME")
		}
		for _, instruction := range []string{"前景枝叶", "3 to 6", "inpaint", "original", "transparent", "LAYER:", "Aim for 4 layers"} {
			if !strings.Contains(input[1].Text, instruction) {
				t.Errorf("missing prompt rule %q", instruction)
			}
		}
		conf := req.GenerationConfig
		if conf.ImageConfig == nil || conf.ImageConfig.AspectRatio != "4:3" || conf.ImageConfig.ImageSize != "1K" || conf.MaxOutputTokens != 0 {
			t.Error("wrong image configuration")
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(genai.GenerateContentResponse{Candidates: []*genai.Candidate{{Content: &genai.Content{Parts: parts}}}})
	}))
	defer server.Close()
	client, err := genai.NewClient(t.Context(), &genai.ClientConfig{Backend: genai.BackendGeminiAPI, APIKey: "test", HTTPOptions: genai.HTTPOptions{BaseURL: server.URL}})
	if err != nil {
		t.Fatal(err)
	}
	p := GeminiProvider{client: client, settings: types.AISettings{ImageModel: "ordinary-image-model"}}
	input := types.LayerDecompositionRequest{Image: "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(parts[1].InlineData.Data), Width: 4, Height: 3, Instructions: "前景枝叶", ImageSize: "1K", LayerCount: 4}
	layers, err := p.DecomposeImage(t.Context(), input, "models/custom-layer-model")
	if err != nil {
		t.Fatal(err)
	}
	if len(layers) != 3 || layers[0].MIMEType != "image/jpeg" || layers[1].Name != "角色" || layers[2].Name != "前景枝叶" {
		t.Fatal("lost layer order, format or names")
	}
}

func TestRewriteLayerInstructionsUsesMultimodalTextModel(t *testing.T) {
	imagePart := layerFixtures(t)[1]
	const instructions = "只分开角色与前景枝叶"
	const suggestion = "底层补绘背景，角色单独成层，最上方保留前景枝叶。"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Contents          []genai.Content
			SystemInstruction *genai.Content
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		if r.URL.Path != "/v1beta/models/vision-text-model:generateContent" {
			t.Errorf("wrong model path: %s", r.URL.Path)
		}
		if req.SystemInstruction == nil || !strings.Contains(req.SystemInstruction.Parts[0].Text, "3 to 6") {
			t.Error("missing layer rewrite instructions")
		}
		parts := req.Contents[0].Parts
		if len(parts) != 2 || parts[0].InlineData.MIMEType != "image/jpeg" || !strings.Contains(parts[1].Text, instructions) {
			t.Error("missing image or draft")
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(genai.GenerateContentResponse{Candidates: []*genai.Candidate{{Content: &genai.Content{Parts: []*genai.Part{{Text: suggestion}}}}}})
	}))
	defer server.Close()
	client, err := genai.NewClient(t.Context(), &genai.ClientConfig{Backend: genai.BackendGeminiAPI, APIKey: "test", HTTPOptions: genai.HTTPOptions{BaseURL: server.URL}})
	if err != nil {
		t.Fatal(err)
	}
	p := GeminiProvider{client: client, settings: types.AISettings{
		TextModel: "ordinary-vision-model",
		GeminiModels: []types.ModelDefinition{
			{ModelID: "ordinary-vision-model", Modality: "vision", Enabled: true},
			{ModelID: "vision-text-model", Modality: "vision", Enabled: true},
		},
	}}
	input := types.LayerDecompositionRequest{Image: "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(imagePart.InlineData.Data), Instructions: instructions, IntentModel: "vision-text-model"}
	actual, err := p.RewriteLayerInstructions(t.Context(), input)
	if err != nil || actual != suggestion {
		t.Fatalf("unexpected rewrite result %q: %v", actual, err)
	}
}

func TestRejectIncompleteOrUnusableLayers(t *testing.T) {
	parts := layerFixtures(t)
	encode := func(img image.Image) *genai.Part {
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil {
			t.Fatal(err)
		}
		return &genai.Part{InlineData: &genai.Blob{MIMEType: "image/png", Data: buf.Bytes()}}
	}
	wrongSize := image.NewNRGBA(image.Rect(0, 0, 3, 3))
	wrongSize.SetNRGBA(0, 0, color.NRGBA{A: 255})
	for _, tc := range []struct {
		name  string
		parts []*genai.Part
	}{
		{"missing layers", parts[:4]},
		{"opaque foreground", []*genai.Part{parts[1], encode(image.NewGray(image.Rect(0, 0, 4, 3))), parts[3]}},
		{"empty foreground", []*genai.Part{parts[1], encode(image.NewNRGBA(image.Rect(0, 0, 4, 3))), parts[3]}},
		{"misaligned canvases", []*genai.Part{parts[1], encode(wrongSize), parts[3]}},
		{"too many layers", []*genai.Part{parts[1], parts[3], parts[3], parts[3], parts[3], parts[3], parts[3]}},
		{"damaged image", []*genai.Part{parts[1], parts[3], {InlineData: &genai.Blob{MIMEType: "image/png", Data: []byte("broken")}}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			response := &genai.GenerateContentResponse{Candidates: []*genai.Candidate{{Content: &genai.Content{Parts: tc.parts}}}}
			if layers, err := readDecomposedLayers(t.Context(), response); err == nil || len(layers) != 0 {
				t.Fatal("returned unusable stack")
			}
		})
	}
}

func TestLayerDecompositionPreservesBackgroundAlpha(t *testing.T) {
	for _, tc := range []struct {
		name  string
		pixel color.NRGBA
	}{
		{"partially transparent background", color.NRGBA{R: 120, A: 128}},
		{"empty background", color.NRGBA{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			parts := layerFixtures(t)
			background := image.NewNRGBA(image.Rect(0, 0, 4, 3))
			background.SetNRGBA(1, 1, tc.pixel)
			var data bytes.Buffer
			if err := png.Encode(&data, background); err != nil {
				t.Fatal(err)
			}
			parts[1].InlineData = &genai.Blob{MIMEType: "image/png", Data: data.Bytes()}
			response := &genai.GenerateContentResponse{Candidates: []*genai.Candidate{{Content: &genai.Content{Parts: parts}}}}
			layers, err := readDecomposedLayers(t.Context(), response)
			if err != nil {
				t.Fatal(err)
			}
			if len(layers) != 3 || layers[0].Name != "背景" || layers[0].MIMEType != "image/png" || !bytes.Equal(layers[0].Data, data.Bytes()) {
				t.Fatal("expected the original transparent PNG as the bottom layer")
			}
		})
	}
}

func TestLayerDecompositionRequiresModel(t *testing.T) {
	p := GeminiProvider{settings: types.AISettings{ImageModel: "ordinary-image-model"}}
	if _, err := p.DecomposeImage(t.Context(), types.LayerDecompositionRequest{Width: 4, Height: 3}, ""); err == nil {
		t.Fatal("accepted an empty layer model")
	}
}
