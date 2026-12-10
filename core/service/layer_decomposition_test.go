package service

import (
	"archive/zip"
	"artifex/core/provider"
	"artifex/core/types"
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
)

type layerProviderStub struct {
	provider.AIProvider
	decompose func(context.Context, types.LayerDecompositionRequest, string) ([]provider.LayerImage, error)
	rewrite   func(context.Context, types.LayerDecompositionRequest) (string, error)
}

func (s layerProviderStub) DecomposeImage(ctx context.Context, req types.LayerDecompositionRequest, model string) ([]provider.LayerImage, error) {
	return s.decompose(ctx, req, model)
}

func (s layerProviderStub) RewriteLayerInstructions(ctx context.Context, req types.LayerDecompositionRequest) (string, error) {
	return s.rewrite(ctx, req)
}

func layerTestService(t *testing.T) *AIService {
	t.Helper()
	dir := t.TempDir()
	config := &ConfigService{configFile: filepath.Join(dir, "settings.json")}
	const settings = `{"ai":{"defaultProviderId":"ordinary","providers":[
		{"id":"ordinary","name":"Ordinary","type":"openai","enabled":true},
		{"id":"other","name":"Other Gemini","type":"gemini","enabled":true,
		 "models":[{"modelId":"other-layer-model","modality":"layer","enabled":true}]},
		{"id":"layer-studio","name":"Layer Studio","type":"gemini","enabled":true,
		 "models":[{"modelId":"custom-layer-model","modality":"layer","enabled":true}]}
	]}}`
	if err := config.SaveSettings(settings); err != nil {
		t.Fatal(err)
	}
	service := NewAIService(config)
	service.contextManager = NewContextManager(t.Context())
	service.imageStorage = NewImageStorage(dir)
	if err := service.imageStorage.Initialize(); err != nil {
		t.Fatal(err)
	}
	return service
}

func TestResolveLayerConnection(t *testing.T) {
	ordinary := types.ProviderConfig{ID: "ordinary", Type: "openai", Enabled: true}
	models := []types.ModelDefinition{{ModelID: "test", Modality: "layer", Enabled: true}}
	gemini := types.ProviderConfig{ID: "studio", Type: "gemini", Enabled: true, Models: models}
	other := types.ProviderConfig{ID: "other", Type: "gemini", Enabled: true, Models: models}
	noLayer := types.ProviderConfig{ID: "regular-gemini", Type: "gemini", Enabled: true}
	for _, tc := range []struct {
		name      string
		providers []types.ProviderConfig
		defaultID string
		layerID   string
		want      string
	}{
		{"explicit overrides default", []types.ProviderConfig{gemini, other}, "other", "studio", "studio"},
		{"default Gemini", []types.ProviderConfig{gemini, other}, "studio", "", "studio"},
		{"only Gemini", []types.ProviderConfig{ordinary, gemini}, "ordinary", "", "studio"},
		{"ignore Gemini without layer models", []types.ProviderConfig{gemini, noLayer}, "regular-gemini", "", "studio"},
		{"ambiguous", []types.ProviderConfig{ordinary, gemini, other}, "ordinary", "", ""},
		{"missing explicit", []types.ProviderConfig{gemini}, "studio", "missing", ""},
		{"reject non-Gemini", []types.ProviderConfig{ordinary, gemini}, "studio", "ordinary", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := resolveLayerConnection(types.AISettings{
				Providers: tc.providers, DefaultProviderID: tc.defaultID,
			}, tc.layerID)
			if got.ID != tc.want || (err != nil) != (tc.want == "") {
				t.Fatalf("expected %q, got %q: %v", tc.want, got.ID, err)
			}
		})
	}
}

func TestResolveLayerModelUsesEnabledLayerCatalog(t *testing.T) {
	connection := types.ProviderConfig{Name: "Layer Studio", Models: []types.ModelDefinition{
		{ModelID: "default", Modality: "layer", Enabled: true},
		{ModelID: "custom", Modality: "layer", Enabled: true},
		{ModelID: "disabled", Modality: "layer"},
		{ModelID: "image", Modality: "image", Enabled: true},
		{ModelID: "vision", Modality: "vision", Enabled: true},
	}}
	for _, tc := range []struct{ model, want string }{
		{"", "default"},
		{"custom", "custom"},
		{"disabled", ""},
		{"image", ""},
		{"vision", ""},
		{"other-provider-model", ""},
	} {
		got, err := resolveLayerModel(connection, tc.model)
		if got != tc.want || (err != nil) != (tc.want == "") {
			t.Errorf("selection %q: expected %q, got %q: %v", tc.model, tc.want, got, err)
		}
	}
	connection.Models = connection.Models[2:]
	if got, err := resolveLayerModel(connection, ""); err == nil || got != "" {
		t.Fatalf("missing default should require an explicit selection, got %q: %v", got, err)
	}
}

func TestLayerRewriteLoadsSourceAcrossProviders(t *testing.T) {
	service := layerTestService(t)
	src, err := service.imageStorage.saveImageBytes([]byte("source"), "image/png")
	if err != nil {
		t.Fatal(err)
	}
	service.RegisterProvider("layer-studio", layerProviderStub{rewrite: func(_ context.Context, input types.LayerDecompositionRequest) (string, error) {
		if input.Image != "data:image/png;base64,c291cmNl" || input.Instructions != "拆角色" {
			t.Error("rewrite received wrong input")
		}
		return "背景补绘，角色独立成层。", nil
	}})
	actual, err := service.RewriteLayerInstructions(types.LayerDecompositionRequest{
		Provider: "layer-studio", Model: "custom-layer-model", Image: src, Instructions: "拆角色",
	}, "rewrite-test")
	if err != nil || actual != "背景补绘，角色独立成层。" {
		t.Fatalf("unexpected rewrite result %q: %v", actual, err)
	}
}

func TestLayerRewriteUsesIndependentProvider(t *testing.T) {
	service := layerTestService(t)
	service.RegisterProvider("ordinary", layerProviderStub{rewrite: func(_ context.Context, input types.LayerDecompositionRequest) (string, error) {
		if input.IntentModel != "openai-vision" || input.Image != "data:image/png;base64,c291cmNl" {
			t.Errorf("unexpected rewrite input: %+v", input)
		}
		return "角色独立成层。", nil
	}})
	request := types.LayerDecompositionRequest{
		Provider: "layer-studio", Model: "custom-layer-model", IntentProvider: "ordinary",
		IntentModel: "openai-vision", Image: "data:image/png;base64,c291cmNl",
	}
	actual, err := service.RewriteLayerInstructions(request, "independent-rewrite")
	if err != nil || actual != "角色独立成层。" {
		t.Fatalf("expected separate rewrite routing, got %q: %v", actual, err)
	}
	request.IntentProvider = "removed"
	if _, err := service.RewriteLayerInstructions(request, "missing-rewrite-provider"); err == nil {
		t.Fatal("expected an invalid recognition provider to be rejected")
	}
}

func TestLayerRefsAndZipRoundTrip(t *testing.T) {
	service := layerTestService(t)
	fixture := []provider.LayerImage{
		{Name: "背景", MIMEType: "image/jpeg", Data: []byte("background fixture")},
		{Name: "角色", MIMEType: "image/png", Data: []byte("character fixture")},
		{Name: "特效", MIMEType: "image/png", Data: []byte("effect fixture")},
	}
	src, err := service.imageStorage.saveImageBytes([]byte("source"), "image/png")
	if err != nil {
		t.Fatal(err)
	}
	service.RegisterProvider("layer-studio", layerProviderStub{decompose: func(_ context.Context, req types.LayerDecompositionRequest, model string) ([]provider.LayerImage, error) {
		if model != "custom-layer-model" {
			t.Errorf("unexpected layer model %q", model)
		}
		if req.Image != "data:image/png;base64,c291cmNl" {
			t.Errorf("source ref not resolved")
		}
		return fixture, nil
	}})
	layers, err := service.DecomposeImage(types.LayerDecompositionRequest{
		Provider: "layer-studio", Model: "custom-layer-model", Image: src,
	}, "zip-test")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "layers.zip")
	if err := writeLayerArchive(service.imageStorage, path, layers); err != nil {
		t.Fatal(err)
	}
	checkLayerZip(t, path, fixture)
	layers[2].Src = "images/missing.png"
	if err := writeLayerArchive(service.imageStorage, path, layers); err == nil {
		t.Fatal("expected error for missing layer")
	}
	checkLayerZip(t, path, fixture)
}

func checkLayerZip(t *testing.T, path string, fixture []provider.LayerImage) {
	t.Helper()
	archive, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer archive.Close()
	wantNames := []string{"00-背景.jpg", "01-角色.png", "02-特效.png"}
	if len(archive.File) != len(wantNames) {
		t.Fatal("missing files")
	}
	for i, member := range archive.File {
		if member.Name != wantNames[i] {
			t.Fatalf("wrong member name: %s", member.Name)
		}
		reader, err := member.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(reader)
		reader.Close()
		if err != nil || !bytes.Equal(fixture[i].Data, data) {
			t.Fatal("unexpected entry contents")
		}
	}
}

func TestCanceledLayerJobDoesNotPublish(t *testing.T) {
	service := layerTestService(t)
	started := make(chan struct{})
	service.RegisterProvider("layer-studio", layerProviderStub{decompose: func(ctx context.Context, _ types.LayerDecompositionRequest, _ string) ([]provider.LayerImage, error) {
		close(started)
		<-ctx.Done()
		return []provider.LayerImage{{Data: []byte("late layer"), MIMEType: "image/png"}}, nil
	}})
	done := make(chan error, 1)
	go func() {
		_, err := service.DecomposeImage(types.LayerDecompositionRequest{
			Provider: "layer-studio", Model: "custom-layer-model", Image: "data:image/png;base64,aQ==",
		}, "cancel-test")
		done <- err
	}()
	select {
	case <-started:
	case err := <-done:
		t.Fatalf("layer request did not reach the provider: %v", err)
	}
	if err := service.CancelRequest("cancel-test"); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	files, err := os.ReadDir(service.imageStorage.imagesDir)
	if err != nil || len(files) != 0 {
		t.Fatal("canceled job published files")
	}
}
