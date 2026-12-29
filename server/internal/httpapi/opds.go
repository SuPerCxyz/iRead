package httpapi

import (
	"encoding/xml"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"iread/server/internal/auth"
	"iread/server/internal/formats"
	"iread/server/internal/store"
)

func (s *Server) manageDevices(w http.ResponseWriter, r *http.Request) {
	state := requestAuthFromContext(r.Context())
	if state == nil || state.session == nil {
		s.writeAPIError(w, r, 403, "forbidden", "请先登录管理员会话", nil)
		return
	}
	ctx := r.Context()
	if id := r.PathValue("id"); id != "" {
		if r.Method != http.MethodDelete {
			methodNotAllowed(w, r, "DELETE")
			return
		}
		if err := s.store.DeleteDevice(ctx, id); err != nil {
			s.internalError(w, r, "撤销设备失败", err)
			return
		}
		w.WriteHeader(204)
		return
	}
	switch r.Method {
	case http.MethodGet:
		items, err := s.store.Devices(ctx)
		if err != nil {
			s.internalError(w, r, "读取设备失败", err)
			return
		}
		writeLibraryData(w, 200, map[string]any{"items": items})
	case http.MethodPost:
		var input struct {
			Name   string `json:"name"`
			Kind   string `json:"kind"`
			BookID string `json:"bookId"`
		}
		if !readToolJSON(w, r, &input) {
			return
		}
		name := strings.TrimSpace(input.Name)
		if name == "" || utf8.RuneCountInString(name) > 100 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
			s.writeAPIError(w, r, 400, "invalid_request", "设备名称长度应为 1–100 字", nil)
			return
		}
		password, digest, err := auth.NewToken()
		if err != nil {
			s.internalError(w, r, "生成设备授权失败", err)
			return
		}
		_, key, err := auth.NewToken()
		if err != nil {
			s.internalError(w, r, "生成设备标识失败", err)
			return
		}
		device := store.Device{ID: key[:32], Name: name, CreatedAt: s.now().UTC().Format(time.RFC3339)}
		if input.Kind == "" {
			input.Kind = "opds"
		}
		device.Kind = input.Kind
		if input.Kind != "kobo" && input.BookID != "" {
			s.writeAPIError(w, r, 400, "invalid_request", "不支持关联图书", nil)
			return
		}
		endpoint := ""
		switch input.Kind {
		case "kobo-sync":
			endpoint = s.koboEndpoint(device.ID, password)
		case "opds":
		case "koreader":
			digest = auth.HashToken(koUserKey(password))
		case "kobo":
			if !s.prepareKobo(w, r, input.BookID, &device) {
				return
			}
			password = digest[:16]
			digest = auth.HashToken(password)
		default:
			s.writeAPIError(w, r, 400, "invalid_request", "设备类型无效", nil)
			return
		}
		if err := s.store.CreateDevice(ctx, device, digest); err != nil {
			s.internalError(w, r, "创建设备失败", err)
			return
		}
		writeLibraryData(w, http.StatusCreated, struct {
			store.Device
			Password string `json:"password"`
			Endpoint string `json:"endpoint,omitempty"`
		}{device, password, endpoint})
	default:
		methodNotAllowed(w, r, "GET, POST")
	}
}

const opdsType = "application/atom+xml;profile=opds-catalog;kind=acquisition"

type catalogLink struct {
	Rel  string `xml:"rel,attr"`
	Href string `xml:"href,attr"`
	Type string `xml:"type,attr"`
}
type catalogAuthor struct {
	Name string `xml:"name"`
}
type catalogEntry struct {
	ID      string          `xml:"id"`
	Title   string          `xml:"title"`
	Updated string          `xml:"updated"`
	Authors []catalogAuthor `xml:"author"`
	Link    catalogLink     `xml:"link"`
}
type catalogFeed struct {
	XMLName xml.Name       `xml:"http://www.w3.org/2005/Atom feed"`
	ID      string         `xml:"id"`
	Title   string         `xml:"title"`
	Updated string         `xml:"updated"`
	Author  catalogAuthor  `xml:"author"`
	Links   []catalogLink  `xml:"link"`
	Entries []catalogEntry `xml:"entry"`
}

// 设备口令只可读取 OPDS 目录和非私密原件，不能复用浏览器会话或调用管理接口。
func (s *Server) serveOPDS(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		methodNotAllowed(w, r, "GET, HEAD")
		return
	}
	ctx := r.Context()
	id, password, ok := r.BasicAuth()
	digest := ""
	if ok && validReaderID(id) {
		var err error
		digest, err = s.store.DeviceDigest(ctx, id, "opds")
		if err != nil {
			s.internalError(w, r, "读取设备授权失败", err)
			return
		}
	}
	if digest == "" || !auth.TokenMatches(password, digest) {
		w.Header().Set("WWW-Authenticate", `Basic realm="iRead"`)
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	offline, err := s.store.ContentPrivacy(ctx, "")
	if err != nil || offline {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	if bookID := r.PathValue("id"); bookID != "" {
		private, err := s.store.HiddenFromDevice(ctx, bookID)
		if err != nil || private {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		s.libraryHandlers.downloadBook(w, r, bookID)
		return
	}
	s.catalog(w, r)
}

func (s *Server) catalog(w http.ResponseWriter, r *http.Request) {
	params := url.Values{}
	query := store.BookListQuery{PublicCatalog: true, Limit: 50}
	if value := r.URL.Query().Get("cursor"); value != "" {
		cursor, ok := decodeBookCursor(value)
		if _, err := time.Parse(time.RFC3339Nano, cursor.Key); !ok || err != nil || !validReaderID(cursor.ID) {
			w.WriteHeader(400)
			return
		}
		query.HasCursor, query.CursorKey, query.CursorID = true, cursor.Key, cursor.ID
		params.Set("cursor", value)
	}
	books, err := s.store.ListBooks(r.Context(), query)
	if err != nil {
		s.internalError(w, r, "读取设备目录失败", err)
		return
	}
	self := "/opds"
	if len(params) > 0 {
		self += "?" + params.Encode()
	}
	feed := catalogFeed{ID: "urn:iread:catalog", Title: "iRead", Updated: s.now().UTC().Format(time.RFC3339), Author: catalogAuthor{"iRead"}, Links: []catalogLink{{"self", self, opdsType}, {"start", "/opds", opdsType}}}
	for _, book := range books.Books {
		entry := catalogEntry{
			ID: "urn:iread:book:" + book.BookID, Title: book.DisplayTitle, Updated: book.UpdatedAt.UTC().Format(time.RFC3339),
			Link: catalogLink{"http://opds-spec.org/acquisition", "/opds/books/" + book.BookID, formats.MediaType(book.Format)},
		}
		for _, author := range book.Authors {
			entry.Authors = append(entry.Authors, catalogAuthor{author})
		}
		feed.Entries = append(feed.Entries, entry)
	}
	if books.HasMore && len(books.Books) > 0 {
		last := books.Books[len(books.Books)-1]
		cursor := encodeBookCursor(bookCursorPayload{Version: 1, ID: last.BookID, Key: last.CreatedAt.UTC().Format(time.RFC3339Nano)})
		feed.Links = append(feed.Links, catalogLink{"next", "/opds?cursor=" + url.QueryEscape(cursor), opdsType})
	}
	data, err := xml.Marshal(feed)
	if err != nil {
		s.internalError(w, r, "生成设备目录失败", err)
		return
	}
	w.Header().Set("Content-Type", opdsType)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}
