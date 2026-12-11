package service

import (
	"image"
	"image/color"
	"image/draw"
)

const (
	alpha8To16      = 257
	foregroundAlpha = 16 * alpha8To16
	maxTraceAlpha   = 5 * alpha8To16
	maxSpeckArea    = 8
)

type alphaClass byte

const (
	alphaEmpty alphaClass = iota
	alphaTrace
	alphaWeak
	alphaSupported
	alphaEdge
	alphaTraceRegion
	alphaQueued
	alphaSpeck
)

type alphaMask struct {
	classes []alphaClass
	size    image.Point
}

func clearAlphaSpecks(pixels draw.Image) bool {
	mask, canClean := classifyAlpha(pixels)
	if !canClean {
		return false
	}
	mask.filterSmallRegions(alphaWeak, alphaSupported)
	mask.prepareTraceRegions()
	mask.filterSmallRegions(alphaTrace, alphaTraceRegion)

	changed := false
	origin := pixels.Bounds().Min
	for index, class := range mask.classes {
		if class == alphaSpeck {
			pixels.Set(origin.X+index%mask.size.X, origin.Y+index/mask.size.X, color.Transparent)
			changed = true
		}
	}
	return changed
}

func classifyAlpha(pixels image.Image) (alphaMask, bool) {
	bounds := pixels.Bounds()
	size := bounds.Size()
	mask := alphaMask{classes: make([]alphaClass, size.X*size.Y), size: size}
	var hasForeground, hasLowAlpha bool
	for y := range size.Y {
		for x := range size.X {
			_, _, _, alpha := pixels.At(bounds.Min.X+x, bounds.Min.Y+y).RGBA()
			switch {
			case alpha == 0:
			case alpha <= maxTraceAlpha:
				mask.classes[y*size.X+x] = alphaTrace
				hasLowAlpha = true
			case alpha < foregroundAlpha:
				mask.classes[y*size.X+x] = alphaWeak
				hasLowAlpha = true
			default:
				mask.classes[y*size.X+x] = alphaSupported
				hasForeground = true
			}
		}
	}
	return mask, hasForeground && hasLowAlpha
}

func (m alphaMask) prepareTraceRegions() {
	for index, class := range m.classes {
		if class == alphaSpeck {
			// Count detached weak pixels together with nearby trace pixels.
			m.classes[index] = alphaTrace
			continue
		}
		if class != alphaTrace {
			continue
		}
		neighbors, count := m.neighbors(index)
		for _, neighbor := range neighbors[:count] {
			if m.classes[neighbor] == alphaSupported {
				// A protected edge pixel does not extend the support mask.
				m.classes[index] = alphaEdge
				break
			}
		}
	}
}

func (m alphaMask) filterSmallRegions(target, retained alphaClass) {
	for index, class := range m.classes {
		if class == target {
			m.filterRegion(index, target, retained)
		}
	}
}

func (m alphaMask) filterRegion(start int, target, retained alphaClass) {
	candidate := [maxSpeckArea + 1]int{start}
	count := 1
	keep := false
	m.classes[start] = alphaQueued
	for head := 0; head < count && !keep; head++ {
		neighbors, length := m.neighbors(candidate[head])
		for _, neighbor := range neighbors[:length] {
			switch m.classes[neighbor] {
			case target:
				candidate[count] = neighbor
				count++
				m.classes[neighbor] = alphaQueued
				keep = count == len(candidate)
			case retained:
				keep = true
			}
			if keep {
				break
			}
		}
	}
	// Stop once a region is known to survive. The retained pixels act
	// as seeds when the scan reaches the rest of the same component.
	result := alphaSpeck
	if keep {
		result = retained
	}
	for _, index := range candidate[:count] {
		m.classes[index] = result
	}
}

func (m alphaMask) neighbors(index int) ([9]int, int) {
	x, y := index%m.size.X, index/m.size.X
	left, right := max(0, x-1), min(m.size.X-1, x+1)
	top, bottom := max(0, y-1), min(m.size.Y-1, y+1)
	var indices [9]int
	count := 0
	for row := top; row <= bottom; row++ {
		for col := left; col <= right; col++ {
			indices[count] = row*m.size.X + col
			count++
		}
	}
	return indices, count
}
