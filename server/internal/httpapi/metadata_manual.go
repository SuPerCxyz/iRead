package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"unicode/utf8"
)

type manualMetadataRequest map[string]json.RawMessage

func (request *manualMetadataRequest) UnmarshalJSON(data []byte) error {
	if !utf8.Valid(data) {
		return errors.New("无效 UTF-8")
	}
	data = bytes.TrimSpace(data)
	if len(data) == 0 || data[0] != '{' {
		var fields map[string]json.RawMessage
		return json.Unmarshal(data, &fields)
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	if _, err := decoder.Token(); err != nil {
		return err
	}
	fields := make(manualMetadataRequest)
	for decoder.More() {
		key, err := decoder.Token()
		if err != nil {
			return err
		}
		field, ok := key.(string)
		if !ok {
			return errors.New("元数据字段必须为文本")
		}
		if _, repeated := fields[field]; repeated {
			return errors.New("元数据字段重复")
		}
		var value json.RawMessage
		if err := decoder.Decode(&value); err != nil {
			return err
		}
		fields[field] = value
	}
	if _, err := decoder.Token(); err != nil {
		return err
	}
	*request = fields
	return nil
}

func (h *MetadataHandlers) updateManualMetadata(w http.ResponseWriter, r *http.Request, bookID string) {
	request, ok := decodeMetadataBodyWith[manualMetadataRequest](w, r, json.Unmarshal)
	if !ok {
		return
	}
	updated, apiErr := h.service.UpdateManualMetadata(r.Context(), bookID, request)
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	writeLibraryData(w, http.StatusOK, map[string]any{
		"bookId": bookID, "updatedFields": updated,
	})
}
