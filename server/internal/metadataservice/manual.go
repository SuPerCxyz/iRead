package metadataservice

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"unicode"
	"unicode/utf8"

	"iread/server/internal/metadata"
	"iread/server/internal/store"
)

// UpdateManualMetadata 校验调用者明确提供的字段后，保存值和手动标记。
func (s *Service) UpdateManualMetadata(ctx context.Context, bookID string, input map[string]json.RawMessage) ([]string, *Error) {
	if len(input) == 0 {
		return nil, manualFieldError("body", "empty_patch", "请提供至少一个元数据字段")
	}
	fields := make(map[string]any, len(input))
	for field, raw := range input {
		value, apiErr := manualFieldValue(field, raw)
		if apiErr != nil {
			return nil, apiErr
		}
		fields[field] = value
	}
	updated, err := s.store.SetManualBookMetadata(ctx, bookID, fields)
	if errors.Is(err, store.ErrBookNotFound) {
		return nil, newError(404, "not_found", "书籍不存在")
	}
	if err != nil {
		s.logger.Error("保存手动元数据失败", "bookId", bookID, "error", err)
		return nil, newError(500, "internal_error", "服务器内部错误")
	}
	return updated, nil
}

func manualFieldValue(field string, raw json.RawMessage) (any, *Error) {
	isNull := bytes.Equal(bytes.TrimSpace(raw), []byte("null"))
	switch field {
	case "subtitle", "publisher", "publishedAt", "language", "identifier", "series":
		if isNull {
			return nil, nil
		}
		var text string
		if json.Unmarshal(raw, &text) != nil {
			return nil, manualFieldError(field, "invalid_type", "字段类型不正确")
		}
		return manualText(field, text)
	case "description":
		if isNull {
			return nil, nil
		}
		var text string
		if json.Unmarshal(raw, &text) != nil {
			return nil, manualFieldError(field, "invalid_type", "简介必须为文本")
		}
		if clean, ok := metadata.NormalizeBookText(text); ok {
			return clean, nil
		}
		return nil, manualFieldError(field, "invalid_text", "简介需要 1 到 10000 个有效字符，清空时请使用 null")
	case "authors":
		authors := make([]string, 0)
		if isNull {
			return authors, nil
		}
		if json.Unmarshal(raw, &authors) != nil {
			return nil, manualFieldError(field, "invalid_type", "作者必须为文本数组")
		}
		if len(authors) > maxAuthors {
			return nil, manualFieldError(field, "too_many_items", "作者最多可填写 20 位")
		}
		for i, author := range authors {
			name, apiErr := manualText(field, author)
			if apiErr != nil {
				return nil, apiErr
			}
			authors[i] = name
		}
		return authors, nil
	case "seriesIndex":
		if isNull {
			return nil, nil
		}
		var index float64
		if json.Unmarshal(raw, &index) != nil {
			return nil, manualFieldError(field, "invalid_type", "系列序号必须是数字")
		}
		if math.IsNaN(index) || math.IsInf(index, 0) || index < 0 || index > 1_000_000 {
			return nil, manualFieldError(field, "invalid_value", "系列序号必须在 0 到 1,000,000 之间")
		}
		return index, nil
	default:
		return nil, manualFieldError(field, "unknown_field", "请求包含未知元数据字段")
	}
}

func manualText(field, value string) (string, *Error) {
	if !utf8.ValidString(value) || strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return "", manualFieldError(field, "invalid_text", "字段包含无效字符")
	}
	value = strings.TrimSpace(value)
	if value == "" || utf8.RuneCountInString(value) > maxFieldRunes {
		return "", manualFieldError(field, "invalid_length", "字段需要 1 到 500 个字符，清空时请使用 null")
	}
	return value, nil
}

func manualFieldError(field, reason, message string) *Error {
	return &Error{Status: 422, Code: "invalid_request", Message: message, Field: field, Reason: reason}
}
