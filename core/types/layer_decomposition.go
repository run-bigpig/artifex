package types

const GeminiNanoBanana3 = "gemini-3.1-flash-image"

type LayerDecompositionRequest struct {
	Provider       string `json:"provider,omitempty"`
	Model          string `json:"model,omitempty"`
	IntentProvider string `json:"intentProvider,omitempty"`
	IntentModel    string `json:"intentModel,omitempty"`
	ImageSize      string `json:"imageSize,omitempty"`
	LayerCount     int    `json:"layerCount,omitempty"`
	Image          string `json:"image"`
	Width          int    `json:"width"`
	Height         int    `json:"height"`
	Instructions   string `json:"instructions"`
}

// ImageLayer references a full-canvas image. Slice order is bottom to top.
type ImageLayer struct {
	Name string `json:"name"`
	Src  string `json:"src"`
}
