package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"image"
	"image/color"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"strings"

	"github.com/makiuchi-d/gozxing"
	"github.com/makiuchi-d/gozxing/multi/qrcode"
	qrenc "github.com/makiuchi-d/gozxing/qrcode"
	"github.com/makiuchi-d/gozxing/qrcode/decoder"
	_ "golang.org/x/image/webp"
)

func decodeBase64Image(s string) ([]byte, error) {
	if i := strings.Index(s, ","); strings.HasPrefix(s, "data:") && i > 0 {
		s = s[i+1:]
	}
	return base64.StdEncoding.DecodeString(strings.TrimSpace(s))
}

// qrDecode finds every QR code in an image (screenshots often contain several).
func qrDecode(b64 string) ([]string, error) {
	data, err := decodeBase64Image(b64)
	if err != nil {
		return nil, err
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	hints := map[gozxing.DecodeHintType]any{gozxing.DecodeHintType_TRY_HARDER: true}
	var texts []string
	seen := map[string]bool{}
	add := func(s string) {
		if s != "" && !seen[s] {
			seen[s] = true
			texts = append(texts, s)
		}
	}
	try := func(img image.Image) {
		bmp, err := gozxing.NewBinaryBitmapFromImage(img)
		if err != nil {
			return
		}
		if results, err := qrcode.NewQRCodeMultiReader().DecodeMultiple(bmp, hints); err == nil {
			for _, r := range results {
				add(r.GetText())
			}
		}
		if len(texts) == 0 {
			if r, err := qrenc.NewQRCodeReader().Decode(bmp, hints); err == nil {
				add(r.GetText())
			}
		}
	}
	try(img)
	if len(texts) == 0 {
		// Light-on-dark QR codes (dark themes) need inverting.
		try(invert{img})
	}
	if len(texts) == 0 {
		return nil, errors.New("no QR code found")
	}
	return texts, nil
}

type invert struct{ image.Image }

func (i invert) At(x, y int) color.Color {
	r, g, b, a := i.Image.At(x, y).RGBA()
	return color.RGBA64{R: uint16(0xffff - r), G: uint16(0xffff - g), B: uint16(0xffff - b), A: uint16(a)}
}

func qrEncode(text string, size int) (string, error) {
	if text == "" {
		return "", errors.New("empty text")
	}
	if size <= 0 || size > 2048 {
		size = 512
	}
	hints := map[gozxing.EncodeHintType]any{
		gozxing.EncodeHintType_ERROR_CORRECTION: decoder.ErrorCorrectionLevel_M,
		gozxing.EncodeHintType_MARGIN:           2,
	}
	m, err := qrenc.NewQRCodeWriter().Encode(text, gozxing.BarcodeFormat_QR_CODE, size, size, hints)
	if err != nil {
		return "", err
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, m); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(buf.Bytes()), nil
}
