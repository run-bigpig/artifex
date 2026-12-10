package service

import (
	"archive/zip"
	"artifex/core/types"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

func (f *FileService) ExportImageLayers(layers []types.ImageLayer) (string, error) {
	if f.ctx == nil || f.imageStorage == nil || len(layers) == 0 {
		return "", fmt.Errorf("没有可导出的图层")
	}
	path, err := runtime.SaveFileDialog(f.ctx, runtime.SaveDialogOptions{
		Title: "导出全部图层", DefaultFilename: "artifex-layers.zip",
		Filters: []runtime.FileFilter{{DisplayName: "ZIP 压缩包", Pattern: "*.zip"}},
	})
	if err != nil || path == "" {
		return "", err
	}
	if filepath.Ext(path) == "" {
		path += ".zip"
	}
	if err := writeLayerArchive(f.imageStorage, path, layers); err != nil {
		return "", err
	}
	return path, nil
}

func writeLayerArchive(storage *ImageStorage, path string, layers []types.ImageLayer) error {
	temp, err := os.CreateTemp(filepath.Dir(path), ".artifex-layers-*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	defer temp.Close()
	archive := zip.NewWriter(temp)
	for i, layer := range layers {
		source, err := layerAssetPath(storage, layer.Src)
		if err != nil {
			return err
		}
		name := strings.Map(func(r rune) rune {
			if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' {
				return r
			}
			return '_'
		}, layer.Name)
		entry := fmt.Sprintf("%02d-%s%s", i, name, filepath.Ext(source))
		if err := appendLayerFile(archive, source, entry); err != nil {
			return err
		}
	}
	if err := archive.Close(); err != nil {
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(temp.Name(), path)
}

func appendLayerFile(archive *zip.Writer, path, name string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	writer, err := archive.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
	if err != nil {
		return err
	}
	_, err = io.Copy(writer, file)
	return err
}
