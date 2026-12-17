package transcription

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type FFmpegNormalizer struct {
	MaxBytes    int64
	MaxDuration time.Duration
	Binary      string
}

func NewFFmpegNormalizer(maxBytes int64, maxDuration time.Duration) *FFmpegNormalizer {
	return &FFmpegNormalizer{MaxBytes: maxBytes, MaxDuration: maxDuration, Binary: "ffmpeg"}
}

// Normalize converts an upload to 16 kHz mono PCM WAV using temporary files.
func (n *FFmpegNormalizer) Normalize(ctx context.Context, audio []byte) ([]byte, error) {
	if len(audio) == 0 {
		return nil, ErrEmptyAudio
	}
	if n.MaxBytes > 0 && int64(len(audio)) > n.MaxBytes {
		return nil, fmt.Errorf("%w: upload exceeds byte limit", ErrAudioTooLong)
	}
	format := audioFormat(audio)
	if format == "" {
		return nil, ErrInvalidAudio
	}
	dir, err := os.MkdirTemp("", "cococash-audio-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	in := filepath.Join(dir, "input")
	out := filepath.Join(dir, "output.wav")
	if err := os.WriteFile(in, audio, 0600); err != nil {
		return nil, err
	}
	bin := n.Binary
	if bin == "" {
		bin = "ffmpeg"
	}
	args := []string{"-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-protocol_whitelist", "file", "-f", format, "-i", in, "-map", "0:a:0", "-vn", "-sn", "-dn", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le"}
	if n.MaxDuration > 0 {
		// Stop decoding after the limit plus one second, leaving enough PCM to
		// detect an overlong clip without expanding an unbounded compressed input.
		millis := (n.MaxDuration + time.Second).Milliseconds()
		args = append(args, "-t", fmt.Sprintf("%d.%03d", millis/1000, millis%1000))
	}
	args = append(args, "-f", "wav", out)
	cmd := exec.CommandContext(ctx, bin, args...)
	if err := cmd.Run(); err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, ErrTimeout
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, ErrInvalidAudio
	}
	wav, err := os.ReadFile(out)
	if err != nil {
		return nil, err
	}
	dataBytes, err := wavPCMBytes(wav)
	if err != nil {
		return nil, ErrInvalidAudio
	}
	if dataBytes == 0 {
		return nil, ErrEmptyAudio
	}
	// 16,000 samples/s * 2 bytes/sample. Compare without floating point.
	if n.MaxDuration > 0 && time.Duration(dataBytes)*time.Second/32000 > n.MaxDuration {
		return nil, ErrAudioTooLong
	}
	return wav, nil
}

// Force one of the container formats accepted by AllowedMIME. This prevents
// FFmpeg from auto-detecting playlists or other formats that can open URLs or
// additional local files. The upload MIME is only a hint and is not trusted.
func audioFormat(b []byte) string {
	switch {
	case len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WAVE":
		return "wav"
	case len(b) >= 4 && string(b[:4]) == "OggS":
		return "ogg"
	case len(b) >= 4 && string(b[:4]) == "\x1a\x45\xdf\xa3":
		return "matroska"
	case len(b) >= 8 && string(b[4:8]) == "ftyp":
		return "mov"
	case len(b) >= 3 && string(b[:3]) == "ID3", len(b) >= 2 && b[0] == 0xff && b[1]&0xe0 == 0xe0:
		return "mp3"
	default:
		return ""
	}
}

// wavPCMBytes validates the WAV stream and returns the exact PCM payload size.
// FFmpeg can emit optional chunks, so len(wav)-44 is not always accurate.
func wavPCMBytes(wav []byte) (int64, error) {
	if len(wav) < 44 || !bytes.Equal(wav[:4], []byte("RIFF")) || !bytes.Equal(wav[8:12], []byte("WAVE")) {
		return 0, ErrInvalidAudio
	}
	var validFormat bool
	var payload int64 = -1
	for offset := 12; offset+8 <= len(wav); {
		size := int(binary.LittleEndian.Uint32(wav[offset+4:]))
		end := offset + 8 + size
		if end < offset || end > len(wav) {
			return 0, ErrInvalidAudio
		}
		switch string(wav[offset : offset+4]) {
		case "fmt ":
			if size < 16 || binary.LittleEndian.Uint16(wav[offset+8:]) != 1 || binary.LittleEndian.Uint16(wav[offset+10:]) != 1 || binary.LittleEndian.Uint32(wav[offset+12:]) != 16000 || binary.LittleEndian.Uint16(wav[offset+22:]) != 16 {
				return 0, ErrInvalidAudio
			}
			validFormat = true
		case "data":
			payload = int64(size)
		}
		offset = end + size%2
	}
	if !validFormat || payload < 0 {
		return 0, ErrInvalidAudio
	}
	return payload, nil
}

// AllowedMIME recognizes browser recording formats before invoking FFmpeg.
func AllowedMIME(contentType string) bool {
	base := strings.ToLower(strings.TrimSpace(strings.Split(contentType, ";")[0]))
	switch base {
	case "audio/webm", "video/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav", "audio/wave", "audio/x-wav":
		return true
	default:
		return false
	}
}
