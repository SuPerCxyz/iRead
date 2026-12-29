package httpapi

import (
	"context"
	"encoding/json"
	"net/http"

	"iread/server/internal/reader/epub"
	"iread/server/internal/reader/progress"
	"iread/server/internal/store"
)

func (h *ReaderDataHandlers) handleBookCompletion(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut {
		w.Header().Set("Allow", http.MethodPut)
		writeReaderError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	h.mutation(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		bookID := r.PathValue("bookId")
		if !validReaderID(bookID) {
			h.writeReaderToolStoreError(w, r, store.ErrBookNotFound)
			return
		}
		var change struct {
			ManualFinished *bool `json:"manualFinished"`
		}
		if !readToolJSON(w, r, &change) {
			return
		}
		if change.ManualFinished == nil {
			writeReaderError(w, r, http.StatusBadRequest, "invalid_request", "请选择是否手动标记读完", nil)
			return
		}
		state, err := h.store.SetManualBookCompletion(r.Context(), bookID, *change.ManualFinished)
		if err != nil {
			h.writeReaderToolStoreError(w, r, err)
			return
		}
		writeReaderData(w, http.StatusOK, state)
	})).ServeHTTP(w, r)
}

// 此处只校验定位是已登记原件的起点。客户端须等真实正文可见才发送。
func (h *ReaderDataHandlers) validRestartLocation(ctx context.Context, book ReaderBookRef, input progress.PutInput, raw json.RawMessage) (bool, error) {
	if input.ProgressPercent != 0 {
		return false, nil
	}
	if book.Format != "epub" {
		var locator struct {
			Page             int     `json:"page"`
			Offset           float64 `json:"pageOffset"`
			RelativeViewport any     `json:"relativeViewport"`
			View             any     `json:"view"`
		}
		return json.Unmarshal(raw, &locator) == nil && locator.Page == 1 && locator.Offset == 0 &&
			locator.RelativeViewport == nil && locator.View == nil, nil
	}
	var locator struct {
		SpineIndex      int     `json:"spineIndex"`
		ResourceID      string  `json:"resourceId"`
		Href            string  `json:"href"`
		ChapterProgress float64 `json:"chapterProgress"`
	}
	if !input.UsesEPUBStart() || json.Unmarshal(raw, &locator) != nil || locator.ChapterProgress != 0 {
		return false, nil
	}
	stored, found, err := h.store.GetBookManifest(ctx, book.BookID)
	if err != nil || !found || stored.FileVersion != book.FileVersion {
		return false, err
	}
	var manifest epub.Manifest
	if json.Unmarshal(stored.ManifestJSON, &manifest) != nil || manifest.BookID != book.BookID || manifest.FileVersion != book.FileVersion ||
		!manifest.ReadingCapabilities.CanRead || len(manifest.FormatData.Spine) == 0 {
		return false, nil
	}
	first := manifest.FormatData.Spine[0]
	for _, section := range manifest.FormatData.Spine {
		if section.Linear {
			first = section
			break
		}
	}
	return locator.SpineIndex == first.Index && locator.ResourceID == first.ResourceID && locator.Href == first.Href, nil
}

func (h *ReaderDataHandlers) readingReset(w http.ResponseWriter, r *http.Request) {
	handle := func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Action       string `json:"action"`
			FileVersion  string `json:"fileVersion"`
			BaseRevision string `json:"baseRevision"`
		}
		if r.Method == http.MethodPost {
			if !readToolJSON(w, r, &input) {
				return
			}
			if input.Action != "undo" && input.Action != "reset" && input.Action != "unread" {
				h.writeReaderToolStoreError(w, r, store.ErrReaderInvalidInput)
				return
			}
		}
		state, err := h.store.ReadingReset(r.Context(), r.PathValue("bookId"), input.Action, input.FileVersion, input.BaseRevision)
		if err == store.ErrResetConflict {
			writeReaderError(w, r, 409, "reset_conflict", "进度或完成状态已改变，请刷新后重试", nil)
			return
		}
		if err != nil {
			h.writeReaderToolStoreError(w, r, err)
			return
		}
		writeReaderData(w, 200, state)
	}
	switch r.Method {
	case http.MethodGet:
		handle(w, r)
	case http.MethodPost:
		h.mutation(http.HandlerFunc(handle)).ServeHTTP(w, r)
	default:
		methodNotAllowed(w, r, "GET, POST")
	}
}
