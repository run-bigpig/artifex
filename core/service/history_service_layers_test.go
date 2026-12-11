package service

import (
	"artifex/core/types"
	"encoding/json"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestChatHistoryPreservesObjectSelection(t *testing.T) {
	history := &HistoryService{chatFile: filepath.Join(t.TempDir(), "chat_history.json")}
	const input = `[{"id":"cutout","role":"user","text":"","images":["images/source.png"],
		"operationOptions":{"operation":"extract_object","provider":"gemini-custom","model":"gemini-nano-banana-3",
			"objectRegion":{"x":0.1,"y":0.2,"width":0.3,"height":0.4}}}]`
	if err := history.saveChatHistorySync(input); err != nil {
		t.Fatal(err)
	}
	data, err := history.LoadChatHistory()
	if err != nil {
		t.Fatal(err)
	}
	var messages []ChatRecord
	if err := json.Unmarshal([]byte(data), &messages); err != nil {
		t.Fatal(err)
	}
	want := &ChatObjectOperation{
		Operation: "extract_object", Provider: "gemini-custom", Model: "gemini-nano-banana-3",
		ObjectRegion: &types.ObjectRegion{X: .1, Y: .2, Width: .3, Height: .4},
	}
	if len(messages) != 1 || !reflect.DeepEqual(want, messages[0].OperationOptions) ||
		!reflect.DeepEqual([]string{"images/source.png"}, messages[0].Images) {
		t.Fatalf("expected source and selection to round trip, got %s", data)
	}
}

func TestChatHistoryPreservesLayerMessages(t *testing.T) {
	history := &HistoryService{chatFile: filepath.Join(t.TempDir(), "chat_history.json")}
	const input = `[
		{"id":"ordinary","role":"user","text":"生成一把剑"},
		{"id":"request","role":"user","text":"分开背景和角色","mode":"layers","images":["images/source.png"]},
		{"id":"result","role":"model","text":"已拆出 2 层","images":["/images/source.png","images/background.png","images/subject.png"],"layerNames":["背景","角色"]}
	]`
	if err := history.saveChatHistorySync(input); err != nil {
		t.Fatal(err)
	}
	data, err := history.LoadChatHistory()
	if err != nil {
		t.Fatal(err)
	}
	var messages []ChatRecord
	if err := json.Unmarshal([]byte(data), &messages); err != nil {
		t.Fatal(err)
	}
	if len(messages) != 3 {
		t.Fatalf("expected three messages, got %d", len(messages))
	}
	if messages[0].Mode != "" || messages[1].Mode != "layers" {
		t.Fatalf("unexpected composer modes: %q, %q", messages[0].Mode, messages[1].Mode)
	}
	layers := messages[2]
	expectedNames := []string{"背景", "角色"}
	expectedImages := []string{"images/source.png", "images/background.png", "images/subject.png"}
	if !reflect.DeepEqual(expectedNames, layers.LayerNames) || !reflect.DeepEqual(expectedImages, layers.Images) {
		t.Fatalf("unexpected layer names or image order: %v, %v", layers.LayerNames, layers.Images)
	}
}

func TestChatHistoryPreservesRestorableLayerResult(t *testing.T) {
	dir := t.TempDir()
	storage := NewImageStorage(dir)
	if err := storage.Initialize(); err != nil {
		t.Fatal(err)
	}
	history := &HistoryService{chatFile: filepath.Join(dir, "chat_history.json"), imageStorage: storage}
	const input = `[{"id":"result","role":"model","mode":"layers","text":"分层成功",
		"images":["images/composite.png"],"layerResult":{"source":"/images/source.png","layers":[
		{"name":"背景","src":"images/background.png"},
		{"name":"角色","src":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lP2FegAAAABJRU5ErkJggg=="}
	]}}]`
	if err := history.saveChatHistorySync(input); err != nil {
		t.Fatal(err)
	}
	data, err := history.LoadChatHistory()
	if err != nil {
		t.Fatal(err)
	}
	var messages []struct {
		Images      []string `json:"images"`
		LayerResult struct {
			Source string                       `json:"source"`
			Layers []struct{ Name, Src string } `json:"layers"`
		} `json:"layerResult"`
	}
	if err := json.Unmarshal([]byte(data), &messages); err != nil {
		t.Fatal(err)
	}
	if len(messages) != 1 || !reflect.DeepEqual([]string{"images/composite.png"}, messages[0].Images) {
		t.Fatalf("expected the composite to remain the preview, got %s", data)
	}
	result := messages[0].LayerResult
	if result.Source != "images/source.png" || len(result.Layers) != 2 || result.Layers[0].Src != "images/background.png" ||
		result.Layers[1].Name != "角色" || !strings.HasPrefix(result.Layers[1].Src, "images/") {
		t.Fatalf("expected the source and ordered layers to survive independently of the canvas, got %+v", result)
	}
	if _, err := storage.GetImagePath(result.Layers[1].Src); err != nil {
		t.Fatal(err)
	}
}

func TestCanvasHistoryPreservesLayerCards(t *testing.T) {
	history := &HistoryService{canvasFile: filepath.Join(t.TempDir(), "canvas_history.json")}
	const input = `{
		"viewport":{"x":12,"y":8,"zoom":1},
		"images":[{"id":"original","src":"images/source.png"}],
		"layerResults":[{"id":"job","x":300,"y":80,"source":"images/source.png",
			"layers":[{"name":"背景","src":"images/background.png"},{"name":"角色","src":"images/character.png"}]}]
	}`
	if err := history.saveCanvasHistorySync(input); err != nil {
		t.Fatal(err)
	}
	data, err := history.LoadCanvasHistory()
	if err != nil {
		t.Fatal(err)
	}
	var scene canvasHistoryScene
	if err := json.Unmarshal([]byte(data), &scene); err != nil {
		t.Fatal(err)
	}
	if len(scene.Images) != 1 || len(scene.LayerResults) != 1 {
		t.Fatalf("expected one image and one layer card, got %s", data)
	}
	card := scene.LayerResults[0]
	if card.ID != "job" || card.X != 300 || card.Y != 80 || card.Source != "images/source.png" ||
		len(card.Layers) != 2 || card.Layers[1].Src != "images/character.png" {
		t.Fatalf("layer card did not round trip: %+v", card)
	}

	if err := history.saveCanvasHistorySync(`{"images":[],"layerResults":[]}`); err != nil {
		t.Fatal(err)
	}
	data, err = history.LoadCanvasHistory()
	if err != nil {
		t.Fatal(err)
	}
	var empty canvasHistoryScene
	if err := json.Unmarshal([]byte(data), &empty); err != nil || empty.LayerResults == nil || len(empty.LayerResults) != 0 {
		t.Fatalf("an explicitly empty layer list should be preserved: %s (%v)", data, err)
	}
}
