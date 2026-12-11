package service

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"os"
	"testing"
)

func TestFileServiceDenoiseImage(t *testing.T) {
	storage := NewImageStorage(t.TempDir())
	if err := storage.Initialize(); err != nil {
		t.Fatal(err)
	}
	src := image.NewNRGBA(image.Rect(0, 0, 15, 9))
	src.SetNRGBA(4, 4, color.NRGBA{R: 210, A: 255})
	src.SetNRGBA(5, 5, color.NRGBA{G: 80, A: 10})
	src.SetNRGBA(6, 6, color.NRGBA{G: 70, A: 5})
	src.SetNRGBA(7, 4, color.NRGBA{R: 130, G: 50, A: 5})
	src.SetNRGBA(13, 1, color.NRGBA{R: 10, B: 180, A: 1})
	src.SetNRGBA(12, 4, color.NRGBA{R: 80, B: 240, A: 16})
	input := encodeDenoiseTestImage(t, src)
	ref, err := storage.saveImageBytes(input, "image/png")
	if err != nil {
		t.Fatal(err)
	}
	service := &FileService{imageStorage: storage}
	cleaned, err := service.DenoiseImage(ref)
	if err != nil || cleaned == "" || cleaned == ref {
		t.Fatalf("expected a new image reference, got %q, %v", cleaned, err)
	}
	path, err := storage.GetImagePath(cleaned)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	result, err := png.Decode(bytes.NewReader(data))
	if err != nil || result.Bounds() != src.Bounds() {
		t.Fatalf("invalid denoised PNG: %v", err)
	}
	for _, pos := range []image.Point{{X: 7, Y: 4}, {X: 13, Y: 1}} {
		if _, _, _, a := result.At(pos.X, pos.Y).RGBA(); a != 0 {
			t.Errorf("noise remains at %v", pos)
		}
	}
	for _, pos := range []image.Point{{X: 4, Y: 4}, {X: 5, Y: 5}, {X: 6, Y: 6}, {X: 12, Y: 4}} {
		if actual := color.NRGBAModel.Convert(result.At(pos.X, pos.Y)); actual != src.NRGBAAt(pos.X, pos.Y) {
			t.Errorf("pixel changed at %v: %v", pos, actual)
		}
	}
	if again, err := service.DenoiseImage(cleaned); err != nil || again != "" {
		t.Fatalf("second pass should be unchanged, got %q, %v", again, err)
	}
}

func TestDenoiseUsesConnectedAlpha(t *testing.T) {
	pixels := image.NewNRGBA(image.Rect(0, 0, 24, 16))
	pixels.SetNRGBA(2, 2, color.NRGBA{A: 230})
	cases := []struct {
		point image.Point
		alpha uint8
		want  uint8
	}{
		{image.Pt(4, 1), 4, 0},  // A gap separates the dot from the subject.
		{image.Pt(13, 2), 8, 0}, // A small detached island with higher alpha.
		{image.Pt(14, 2), 12, 0},
		{image.Pt(15, 3), 4, 0}, // The island cannot protect surrounding trace alpha.
		{image.Pt(3, 3), 10, 10},
		{image.Pt(4, 4), 8, 8},
		{image.Pt(5, 5), 8, 8}, // An eight-connected thin edge extends from the subject.
		{image.Pt(6, 6), 4, 4},
		{image.Pt(7, 7), 4, 0}, // Trace alpha cannot extend the supported boundary.
		{image.Pt(22, 13), 18, 18},
	}
	for _, sample := range cases {
		pixels.SetNRGBA(sample.point.X, sample.point.Y, color.NRGBA{G: 197, A: sample.alpha})
	}
	for x := 12; x < 22; x++ {
		pixels.SetNRGBA(x, 8, color.NRGBA{B: 210, A: 8})
		pixels.SetNRGBA(x, 11, color.NRGBA{B: 210, A: 4})
	}
	if !clearAlphaSpecks(pixels) {
		t.Fatal("expected the disconnected specks to be removed")
	}
	for _, sample := range cases {
		actual := pixels.NRGBAAt(sample.point.X, sample.point.Y)
		if actual.A != sample.want || (sample.want != 0 && actual.G != 197) {
			t.Errorf("pixel at %v: want alpha %d, got %v", sample.point, sample.want, actual)
		}
	}
	for x := 12; x < 22; x++ {
		if pixels.NRGBAAt(x, 8).A != 8 || pixels.NRGBAAt(x, 11).A != 4 {
			t.Errorf("extended detached soft detail was removed at column %d", x)
		}
	}
	if clearAlphaSpecks(pixels) {
		t.Fatal("a second pass should not erode the remaining edges")
	}
}

func TestDenoiseCountsMixedAlphaIslandAsOneRegion(t *testing.T) {
	pixels := image.NewNRGBA(image.Rect(0, 0, 14, 8))
	pixels.SetNRGBA(1, 1, color.NRGBA{A: 255})
	fillIsland := func(y, width int) {
		for x := 0; x < width; x++ {
			alpha := uint8(3)
			if x%2 == 0 {
				alpha = 10
			}
			pixels.SetNRGBA(x+2, y, color.NRGBA{B: 100, A: alpha})
		}
	}
	fillIsland(4, 8)
	fillIsland(6, 9)
	if !clearAlphaSpecks(pixels) {
		t.Fatal("an eight-pixel island should be removed")
	}
	for x := 2; x < 11; x++ {
		if pixels.NRGBAAt(x, 4).A != 0 || pixels.NRGBAAt(x, 6).A == 0 {
			t.Errorf("expected only the smaller island to be cleared at column %d", x)
		}
	}
}

func TestDenoisePreservesSubtleImagesAnd16BitColor(t *testing.T) {
	empty := image.NewNRGBA(image.Rect(0, 0, 5, 5))
	empty.SetNRGBA(4, 4, color.NRGBA{R: 200, A: 4})
	if got, err := denoisePNG(encodeDenoiseTestImage(t, empty)); err != nil || len(got) != 0 {
		t.Fatalf("an image with no reliable foreground should be unchanged: %v", err)
	}

	src := image.NewNRGBA64(image.Rect(0, 0, 10, 10))
	subject := color.NRGBA64{R: 12919, G: 1201, B: 21131, A: 16534}
	src.SetNRGBA64(1, 1, subject)
	src.SetNRGBA64(8, 8, color.NRGBA64{A: 2 * 257})
	got, err := denoisePNG(encodeDenoiseTestImage(t, src))
	if err != nil || len(got) == 0 {
		t.Fatalf("expected a cleaned 16-bit image: %v", err)
	}
	decoded, err := png.Decode(bytes.NewReader(got))
	if err != nil {
		t.Fatal(err)
	}
	if decoded.At(1, 1) != subject {
		t.Errorf("16-bit foreground changed: %v", decoded.At(1, 1))
	}
	if _, _, _, a := decoded.At(8, 8).RGBA(); a != 0 {
		t.Error("16-bit noise remains")
	}
}

func TestDenoisePreservesPNGColorMetadata(t *testing.T) {
	src := image.NewNRGBA(image.Rect(0, 0, 10, 10))
	src.SetNRGBA(1, 1, color.NRGBA{A: 255})
	src.SetNRGBA(8, 8, color.NRGBA{A: 1})
	input := encodeDenoiseTestImage(t, src)
	gamma := binary.BigEndian.AppendUint32([]byte{0, 0, 0, 4, 'g', 'A', 'M', 'A'}, 45455)
	gamma = binary.BigEndian.AppendUint32(gamma, crc32.ChecksumIEEE(gamma[4:]))
	const headerEnd = len(pngSignature) + 25
	withGamma := append(bytes.Clone(input[:headerEnd]), gamma...)
	withGamma = append(withGamma, input[headerEnd:]...)
	result, err := denoisePNG(withGamma)
	if err != nil || len(result) == 0 || !bytes.Equal(result[headerEnd:headerEnd+len(gamma)], gamma) {
		t.Fatalf("PNG color metadata was not preserved: %v", err)
	}
}

func encodeDenoiseTestImage(t *testing.T, src image.Image) []byte {
	t.Helper()
	var data bytes.Buffer
	if err := png.Encode(&data, src); err != nil {
		t.Fatal(err)
	}
	return data.Bytes()
}
