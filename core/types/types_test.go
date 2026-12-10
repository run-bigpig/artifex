package types

import "testing"

func TestOpenAISettingsMigration(t *testing.T) {
	s := NormalizeOpenAISettings(AISettings{Provider: "cloud", OpenAIAPIKey: "general", OpenAIImageAPIKey: "image", OpenAIBaseURL: "https://text.example/v1", OpenAIImageBaseURL: "https://image.example/v1", OpenAIImageModel: "gpt-image-2.5-flare", OpenAITextModel: "gpt-6.1-sol"})
	if s.Provider != "openai" || s.OpenAIAPIKey != "image" || s.OpenAIBaseURL != "https://image.example/v1" || s.OpenAIImageAPIKey != "" || s.OpenAIImageBaseURL != "" {
		t.Fatalf("migration failed: %#v", s)
	}
	if s.OpenAIModels[0].ModelID != "gpt-image-2.5-flare" || s.OpenAIModels[0].Modality != "image" || s.OpenAIModels[1].Modality != "vision" {
		t.Fatalf("model migration failed: %#v", s.OpenAIModels)
	}
	if err := ValidateModelDefinitions(s.OpenAIModels); err != nil {
		t.Fatal(err)
	}
	s.OpenAIImageAPIKey = "stale"
	if NormalizeOpenAISettings(s).OpenAIAPIKey != "image" {
		t.Fatal("obsolete key overrode unified connection")
	}
}
func TestDeletedModelsAreNotRecreated(t *testing.T) {
	s := NormalizeOpenAISettings(AISettings{OpenAIConfigVersion: 2, OpenAIModels: []ModelDefinition{}})
	if len(s.OpenAIModels) != 0 {
		t.Fatal("deleted models recreated")
	}
}
func TestDuplicateModelsRejected(t *testing.T) {
	s := AISettings{OpenAIModels: []ModelDefinition{{ModelID: "same", Modality: "image"}, {ModelID: "same", Modality: "vision"}}}
	if ValidateModelDefinitions(s.OpenAIModels) == nil {
		t.Fatal("duplicate model IDs accepted")
	}
}

func TestLegacyLayerSelectionBecomesProviderModel(t *testing.T) {
	image := ModelDefinition{ModelID: "split-image", Name: "Split Image", Modality: "image", Enabled: true}
	legacy := AISettings{
		DefaultProviderID: "regular", LayerProviderID: " split ", LayerModel: " split-image ",
		Providers: []ProviderConfig{
			{ID: "regular", Name: "Regular", Type: "openai", Enabled: true},
			{ID: "split", Name: "Layers", Type: "gemini", Enabled: true, ImageModel: image.ModelID, Models: []ModelDefinition{image}},
		},
	}
	normalized := NormalizeAISettings(legacy)
	if normalized.LayerProviderID != "" || normalized.LayerModel != "" || normalized.DefaultProviderID != "regular" {
		t.Fatalf("legacy fields or ordinary default survived incorrectly: %+v", normalized)
	}
	provider := normalized.Providers[1]
	layer := image
	layer.Modality = "layer"
	if provider.ImageModel != image.ModelID || len(provider.Models) != 2 || provider.Models[0] != layer || provider.Models[1] != image {
		t.Fatalf("expected layer entry plus original image entry, got %+v", provider)
	}
	if err := ValidateProviderConfigs(normalized); err != nil {
		t.Fatal(err)
	}
	normalized.Providers[1].Models = []ModelDefinition{image}
	if got := NormalizeAISettings(normalized); len(got.Providers[1].Models) != 1 {
		t.Fatal("a deleted layer model was restored")
	}
}

func TestLayerDuplicateRejectedWithinLayerCatalog(t *testing.T) {
	model := ModelDefinition{ModelID: "shared", Modality: "layer"}
	if ValidateModelDefinitions([]ModelDefinition{model, model}) == nil {
		t.Fatal("duplicate layer model IDs accepted")
	}
}
