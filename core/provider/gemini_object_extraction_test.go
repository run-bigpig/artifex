package provider

import (
	"artifex/core/types"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"strings"
	"testing"
)

func TestRetiredCutoutModesMakeNoRequests(t *testing.T) {
	unexpected := func(http.ResponseWriter, *http.Request) { t.Error("retired cutout reached provider") }
	providers := []AIProvider{testGemini(t, unexpected, nil), testProvider(t, unexpected, nil)}
	for _, provider := range providers {
		for _, operation := range []string{"extract_subject", "extract_mid", "extract_bg"} {
			params := types.MultiImageEditParams{Images: []string{"image"}, Operation: operation}
			if _, err := provider.EditMultiImages(context.Background(), params); err == nil || !strings.Contains(err.Error(), "不支持") {
				t.Errorf("%s accepted or routed %s: %v", provider.Name(), operation, err)
			}
		}
	}
}

func TestGeminiObjectExtractionContract(t *testing.T) {
	var original bytes.Buffer
	if err := png.Encode(&original, image.NewRGBA(image.Rect(0, 0, 100, 100))); err != nil {
		t.Fatal(err)
	}
	originalData := base64.StdEncoding.EncodeToString(original.Bytes())
	cutout := image.NewNRGBA(image.Rect(0, 0, 32, 32))
	cutout.SetNRGBA(16, 16, color.NRGBA{G: 255, A: 255})
	var output bytes.Buffer
	if err := png.Encode(&output, cutout); err != nil {
		t.Fatal(err)
	}
	transparent := base64.StdEncoding.EncodeToString(output.Bytes())
	opaque := fixture(t, false)
	p := testGemini(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1beta/models/gemini-nano-banana-3:generateContent" {
			t.Errorf("wrong endpoint: %s", r.URL.Path)
		}
		var body struct {
			Contents []struct {
				Parts []struct {
					Text       string
					InlineData struct{ MIMEType, Data string }
				}
			}
			GenerationConfig struct {
				ImageConfig        struct{ Background, ImageSize string }
				ResponseModalities []string
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Contents) != 1 || len(body.Contents[0].Parts) != 3 {
			t.Errorf("missing original or guide: %#v, %v", body, err)
			return
		}
		config := body.GenerationConfig
		if config.ImageConfig.Background != "TRANSPARENT" || config.ImageConfig.ImageSize != "2K" || strings.Join(config.ResponseModalities, ",") != "TEXT,IMAGE" {
			t.Errorf("wrong image config: %+v", config)
		}
		parts := body.Contents[0].Parts
		if parts[1].InlineData.Data != originalData || parts[2].InlineData.MIMEType != "image/png" {
			t.Error("expected original before the PNG guide")
		}
		guide, _ := base64.StdEncoding.DecodeString(parts[2].InlineData.Data)
		marked, err := png.Decode(bytes.NewReader(guide))
		if err != nil || color.NRGBAModel.Convert(marked.At(25, 25)) != (color.NRGBA{R: 255, A: 255}) {
			t.Error("missing red selection in guide")
		}
		if strings.Contains(parts[0].Text, "opaque response") {
			geminiImageResponse(w, opaque)
			return
		}
		geminiImageResponse(w, transparent)
	}, func(s *types.AISettings) {
		s.GeminiBaseURL = strings.TrimSuffix(s.GeminiBaseURL, "v1beta") + "v1"
		s.GeminiModels = append(s.GeminiModels, types.ModelDefinition{
			ModelID: "gemini-nano-banana-3", Modality: "image", Enabled: true,
		})
	})
	params := types.MultiImageEditParams{
		Model: "gemini-nano-banana-3", Operation: "extract_object",
		Images:       []string{"data:image/png;base64," + originalData},
		ObjectRegion: &types.ObjectRegion{X: .25, Y: .25, Width: .5, Height: .5},
	}
	if got, err := p.EditMultiImages(context.Background(), params); err != nil || got != "data:image/png;base64,"+transparent {
		t.Fatalf("unexpected cutout: %q, %v", got, err)
	}
	params.Prompt = "opaque response"
	if _, err := p.EditMultiImages(context.Background(), params); err == nil || !strings.Contains(err.Error(), "透明") {
		t.Fatalf("opaque output should be rejected: %v", err)
	}
	params.ObjectRegion.Width = 1
	if _, err := p.EditMultiImages(context.Background(), params); err == nil || !strings.Contains(err.Error(), "选区") {
		t.Fatalf("out-of-bounds region should be rejected: %v", err)
	}
	params.Model = "gemini-3.1-flash-image"
	if _, err := p.EditMultiImages(context.Background(), params); err == nil || !strings.Contains(err.Error(), "gemini-nano-banana-3") {
		t.Fatalf("unsupported model should be rejected: %v", err)
	}
}
