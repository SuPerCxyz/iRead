package httpapi

import (
	"errors"
	"io"
	"io/fs"
	"net/http"
	"time"

	"iread/server/internal/reader/fonts"
)

func (h *ReaderDataHandlers) handleReaderFonts(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		items, err := h.fonts.List()
		if err != nil {
			h.writeReaderFontError(w, r, err)
			return
		}
		writeReaderData(w, http.StatusOK, items)
	case http.MethodPost:
		h.mutation(http.HandlerFunc(h.uploadReaderFont)).ServeHTTP(w, r)
	default:
		w.Header().Set("Allow", "GET, POST")
		writeReaderError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
	}
}

func (h *ReaderDataHandlers) uploadReaderFont(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, fonts.MaxBytes+(64<<10))
	reader, err := r.MultipartReader()
	if err != nil {
		h.writeReaderFontError(w, r, fonts.ErrInvalidFont)
		return
	}
	part, err := reader.NextPart()
	if err != nil || part.FormName() != "font" || part.FileName() == "" {
		h.writeReaderFontError(w, r, fonts.ErrInvalidFont)
		return
	}
	data, err := io.ReadAll(io.LimitReader(part, fonts.MaxBytes+1))
	var tooLarge *http.MaxBytesError
	if len(data) > fonts.MaxBytes || errors.As(err, &tooLarge) {
		writeReaderError(w, r, http.StatusRequestEntityTooLarge, "reader_font_too_large", "字体文件不能超过 32 MiB", nil)
		return
	}
	if err != nil {
		h.writeReaderFontError(w, r, fonts.ErrInvalidFont)
		return
	}
	if _, err := reader.NextPart(); !errors.Is(err, io.EOF) {
		h.writeReaderFontError(w, r, fonts.ErrInvalidFont)
		return
	}
	font, err := h.fonts.Put(part.FileName(), data)
	if err != nil {
		h.writeReaderFontError(w, r, err)
		return
	}
	writeReaderData(w, http.StatusOK, font)
}

func (h *ReaderDataHandlers) handleReaderFont(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("fontId")
	switch r.Method {
	case http.MethodGet:
		file, font, err := h.fonts.Open(id)
		if err != nil {
			h.writeReaderFontError(w, r, err)
			return
		}
		defer file.Close()
		w.Header().Set("Content-Type", "font/"+font.Format)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "private, no-store")
		http.ServeContent(w, r, font.Name, time.Time{}, file)
	case http.MethodDelete:
		h.mutation(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !fonts.ValidID(id) {
				h.writeReaderFontError(w, r, fs.ErrNotExist)
				return
			}
			if err := h.fonts.Delete(id); err != nil && !errors.Is(err, fs.ErrNotExist) {
				h.writeReaderFontError(w, r, err)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		})).ServeHTTP(w, r)
	default:
		w.Header().Set("Allow", "GET, DELETE")
		writeReaderError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
	}
}

func (h *ReaderDataHandlers) writeReaderFontError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, fonts.ErrInvalidFont):
		writeReaderError(w, r, http.StatusBadRequest, "invalid_reader_font", "请选择有效的 WOFF2、TTF 或 OTF 字体文件", nil)
	case errors.Is(err, fs.ErrNotExist):
		writeReaderError(w, r, http.StatusNotFound, "reader_font_not_found", "自定义字体已不可用", nil)
	default:
		h.logger.Warn("读取或更新字体文件失败", "requestId", requestIDFromRequest(r))
		writeReaderError(w, r, http.StatusServiceUnavailable, "reader_fonts_unavailable", "暂时无法管理自定义字体，请重试", nil)
	}
}
