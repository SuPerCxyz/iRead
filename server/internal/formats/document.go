package formats

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/xml"
	"errors"
	"io"
	"os"
	"slices"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/richardlehane/mscfb"
)

// MaxDocumentTextBytes bounds the input to the browser-side renderer.
const MaxDocumentTextBytes = 8 << 20

const docProbeBudget = 16 << 20

var ErrDocumentTextTooLarge = errors.New("document preview text exceeds limit")

func IsOfficeDocument(format string) bool {
	switch format {
	case FormatDOCX, FormatDOC, FormatRTF, FormatODT:
		return true
	default:
		return false
	}
}

func IsDocument(format string) bool {
	return format == FormatMarkdown || format == FormatTXT || IsOfficeDocument(format)
}

func validateDocument(ctx context.Context, file *os.File, size int64, head []byte, format string) (Result, error) {
	result := Result{Format: format, MediaType: MediaType(format), Readable: true}
	switch format {
	case FormatMarkdown, FormatTXT:
		if sniffFormat(head) != sniffUnknown || bytes.HasPrefix(head, oleSignature) || isRTF(head) {
			return rejection(ReasonMIMEMismatch, nil)
		}
		if size > MaxDocumentTextBytes {
			result.Readable = false
			result.UnsupportedReason = UnsupportedDocumentTextSize
			return result, nil
		}
		_, err := ReadDocumentText(ctx, file)
		return result, err
	case FormatRTF:
		if !isRTF(head) {
			return rejection(ReasonMIMEMismatch, nil)
		}
	case FormatDOC:
		if !bytes.HasPrefix(head, oleSignature) {
			return rejection(ReasonMIMEMismatch, nil)
		}
		if err := validateLegacyDOC(ctx, file, size); err != nil {
			return Result{}, err
		}
	case FormatDOCX, FormatODT:
		if sniffFormat(head) != sniffZIP {
			return rejection(ReasonMIMEMismatch, nil)
		}
		if err := validateDocumentArchive(ctx, file, size, format); err != nil {
			return Result{}, err
		}
	}
	return result, nil
}

// ReadDocumentText produces bounded UTF-8 from UTF-8 or BOM-marked UTF-16 without changing the source.
func ReadDocumentText(ctx context.Context, reader io.Reader) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(ctxReader{ctx: ctx, r: reader}, MaxDocumentTextBytes+1))
	if err != nil {
		if ctx.Err() != nil {
			return nil, timeoutErr(ctx)
		}
		return nil, &ValidationError{Reason: ReasonCorruptContainer}
	}
	if len(data) > MaxDocumentTextBytes {
		return nil, ErrDocumentTextTooLarge
	}
	switch {
	case bytes.HasPrefix(data, []byte{0xff, 0xfe}):
		data, err = decodeDocumentUTF16(data[2:], binary.LittleEndian)
	case bytes.HasPrefix(data, []byte{0xfe, 0xff}):
		data, err = decodeDocumentUTF16(data[2:], binary.BigEndian)
	default:
		data = bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf})
	}
	if err != nil || !utf8.Valid(data) {
		return nil, &ValidationError{Reason: ReasonMIMEMismatch}
	}
	for _, b := range data {
		if (b < 0x20 && b != '\n' && b != '\r' && b != '\t' && b != '\f') || b == 0x7f {
			return nil, &ValidationError{Reason: ReasonMIMEMismatch}
		}
	}
	return data, nil
}

func decodeDocumentUTF16(data []byte, endian binary.ByteOrder) ([]byte, error) {
	if len(data)%2 != 0 {
		return nil, &ValidationError{Reason: ReasonMIMEMismatch}
	}
	units := make([]uint16, 0, len(data)/2)
	for offset := 0; offset < len(data); offset += 2 {
		units = append(units, endian.Uint16(data[offset:offset+2]))
	}
	return []byte(string(utf16.Decode(units))), nil
}

var oleSignature = []byte{0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1}

func isRTF(head []byte) bool {
	prefix := bytes.TrimSpace(head)
	return len(prefix) > 5 && bytes.HasPrefix(prefix, []byte("{\\rtf")) && prefix[5] >= '0' && prefix[5] <= '9'
}

// docProbe bounds CFB metadata and stream reads even when the container claims long chains.
type docProbe struct {
	reader    io.ReaderAt
	remaining int
}

func (probe *docProbe) ReadAt(data []byte, offset int64) (int, error) {
	if len(data) > probe.remaining {
		return 0, io.ErrUnexpectedEOF
	}
	probe.remaining -= len(data)
	return probe.reader.ReadAt(data, offset)
}

func validateLegacyDOC(ctx context.Context, file *os.File, size int64) error {
	reader := &docProbe{
		reader:    io.NewSectionReader(ctxReaderAt{ctx: ctx, r: file}, 0, size),
		remaining: docProbeBudget,
	}
	compound, err := mscfb.New(reader)
	if err == nil {
		for {
			entry, entryErr := compound.Next()
			if entryErr != nil {
				break
			}
			if entry.Name != "WordDocument" || len(entry.Path) != 0 || entry.FileInfo().IsDir() {
				continue
			}
			var fib [2]byte
			if _, err := io.ReadFull(entry, fib[:]); err == nil && binary.LittleEndian.Uint16(fib[:]) == 0xa5ec {
				return nil
			}
			break
		}
	}
	if ctx.Err() != nil {
		return timeoutErr(ctx)
	}
	return &ValidationError{Reason: ReasonMIMEMismatch}
}

type documentPart struct {
	Name string `xml:"PartName,attr"`
	Type string `xml:"ContentType,attr"`
}

func validateDocumentArchive(ctx context.Context, file *os.File, size int64, format string) error {
	info, err := inspectZIP(ctx, file, size)
	if err != nil {
		return err
	}
	if format == FormatODT {
		mimetype := info.files["mimetype"]
		if mimetype != nil && info.files["content.xml"] != nil {
			data, err := readArchiveEntry(ctx, mimetype, maxMimetypeBytes)
			if err != nil {
				return err
			}
			if string(bytes.TrimSpace(data)) == MediaTypeODT {
				return nil
			}
		}
		return &ValidationError{Reason: ReasonMIMEMismatch}
	}

	manifest := info.files["[Content_Types].xml"]
	if manifest == nil || info.files["word/document.xml"] == nil {
		return &ValidationError{Reason: ReasonMIMEMismatch}
	}
	data, err := readArchiveEntry(ctx, manifest, maxContainerXMLBytes)
	if err != nil {
		return err
	}
	var types struct {
		Parts []documentPart `xml:"Override"`
	}
	if err := xml.Unmarshal(data, &types); err != nil {
		return &ValidationError{Reason: ReasonCorruptContainer}
	}
	if slices.ContainsFunc(types.Parts, func(part documentPart) bool {
		return part.Name == "/word/document.xml" &&
			part.Type == "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
	}) {
		return nil
	}
	return &ValidationError{Reason: ReasonMIMEMismatch}
}
