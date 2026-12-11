package service

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"image"
	"image/draw"
	"image/png"
	"io"
	"os"
	"strings"
)

const (
	maxDenoiseBytes  = 80 * 1024 * 1024
	maxDenoisePixels = 25 * 1024 * 1024
	pngSignature     = "\x89PNG\r\n\x1a\n"
)

func (f *FileService) DenoiseImage(source string) (string, error) {
	if f.imageStorage == nil {
		return "", fmt.Errorf("图片存储尚未初始化")
	}
	data, err := readDenoiseSource(f.imageStorage, source)
	if err != nil {
		return "", err
	}
	cleaned, err := denoisePNG(data)
	if err != nil || len(cleaned) == 0 {
		return "", err
	}
	return f.imageStorage.saveImageBytes(cleaned, "image/png")
}

func readDenoiseSource(storage *ImageStorage, source string) ([]byte, error) {
	if strings.HasPrefix(source, "data:image/") {
		encoded := extractBase64Data(source)
		if len(encoded) > base64.StdEncoding.EncodedLen(maxDenoiseBytes) {
			return nil, fmt.Errorf("原图文件过大")
		}
		data, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			return nil, fmt.Errorf("无法读取原图: %w", err)
		}
		return data, nil
	}
	ref := normalizeImageRef(source)
	if !strings.HasPrefix(ref, "images/") {
		return nil, fmt.Errorf("请选择画布中的本地图片")
	}
	path, err := storage.GetImagePath(ref)
	if err != nil {
		return nil, fmt.Errorf("无法定位原图: %w", err)
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("无法打开原图: %w", err)
	}
	defer file.Close()
	return io.ReadAll(io.LimitReader(file, maxDenoiseBytes+1))
}

func denoisePNG(data []byte) ([]byte, error) {
	if len(data) > maxDenoiseBytes {
		return nil, fmt.Errorf("原图文件过大")
	}
	if !bytes.HasPrefix(data, []byte(pngSignature)) {
		return nil, fmt.Errorf("透明去噪仅支持 PNG 图片")
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("无法读取 PNG: %w", err)
	}
	if cfg.Height < 1 || cfg.Width < 1 || cfg.Width > maxDenoisePixels/cfg.Height {
		return nil, fmt.Errorf("图片像素过多，无法去噪")
	}
	metadata, err := denoisePNGMetadata(data[len(pngSignature):])
	if err != nil {
		return nil, err
	}
	decoded, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("无法解码 PNG: %w", err)
	}
	if opacity, ok := decoded.(interface{ Opaque() bool }); ok && opacity.Opaque() {
		return nil, nil
	}
	pixels := denoisePixels(decoded)
	if !clearAlphaSpecks(pixels) {
		return nil, nil
	}
	return encodeDenoisedPNG(pixels, metadata)
}

func denoisePixels(decoded image.Image) draw.Image {
	// A paletted PNG needs a separate transparent value for individual pixels.
	if pixels, ok := decoded.(draw.Image); ok {
		if _, paletted := decoded.(*image.Paletted); !paletted {
			return pixels
		}
	}
	pixels := image.NewNRGBA(decoded.Bounds())
	draw.Draw(pixels, pixels.Bounds(), decoded, decoded.Bounds().Min, draw.Src)
	return pixels
}

func denoisePNGMetadata(chunks []byte) ([][]byte, error) {
	const chunkOverhead = 12
	var metadata [][]byte
	for len(chunks) >= chunkOverhead {
		size := uint64(binary.BigEndian.Uint32(chunks[:4])) + chunkOverhead
		if size > uint64(len(chunks)) {
			break
		}
		switch string(chunks[4:8]) {
		case "acTL":
			return nil, fmt.Errorf("透明去噪暂不支持动画 PNG")
		case "IDAT":
			return metadata, nil
		case "cHRM", "gAMA", "iCCP", "sRGB", "cICP", "pHYs", "eXIf":
			metadata = append(metadata, chunks[:size])
		}
		chunks = chunks[size:]
	}
	return nil, fmt.Errorf("PNG 缺少有效的图像数据")
}

func encodeDenoisedPNG(pixels image.Image, metadata [][]byte) ([]byte, error) {
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, pixels); err != nil {
		return nil, fmt.Errorf("无法保存去噪图片: %w", err)
	}
	if len(metadata) == 0 {
		return encoded.Bytes(), nil
	}
	// Keep color and display metadata ahead of the re-encoded pixel data.
	const headerEnd = len(pngSignature) + 25 // IHDR payload plus chunk overhead.
	out := make([]byte, 0, encoded.Len())
	out = append(out, encoded.Bytes()[:headerEnd]...)
	for _, chunk := range metadata {
		out = append(out, chunk...)
	}
	return append(out, encoded.Bytes()[headerEnd:]...), nil
}
