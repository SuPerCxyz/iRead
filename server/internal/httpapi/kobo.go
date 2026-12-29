package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"iread/server/internal/auth"
	"iread/server/internal/store"
)

// Kobo 的 api_endpoint 是设备专属秘密路径。始终根据已配置来源组装绝对地址。
func (s *Server) koboEndpoint(id, token string) string {
	return s.publicOrigin + "/kobo-sync/" + id + "/" + token
}

func koboUUID(id string) string {
	return id[:8] + "-" + id[8:12] + "-" + id[12:16] + "-" + id[16:20] + "-" + id[20:]
}

func (s *Server) koboSync(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	device, key := r.PathValue("device"), r.PathValue("secret")
	ctx := r.Context()
	digest, err := s.store.DeviceDigest(ctx, device, "kobo-sync")
	if err != nil || !validReaderID(device) || digest == "" || !auth.TokenMatches(key, digest) {
		w.WriteHeader(401)
		return
	}
	if offline, err := s.store.ContentPrivacy(ctx, ""); err != nil || offline {
		w.WriteHeader(403)
		return
	}
	base := s.koboEndpoint(device, key)
	path := strings.Trim(r.PathValue("path"), "/")
	switch path {
	case "", "v1/initialization":
		if r.Method != "GET" {
			methodNotAllowed(w, r, "GET")
			return
		}
		w.Header().Set("X-Kobo-ApiToken", "e30=")
		writeJSON(w, 200, map[string]any{"Resources": map[string]string{
			"library_sync":               base + "/v1/library/sync",
			"library_metadata":           base + "/v1/library/{Ids}/metadata",
			"reading_state":              base + "/v1/library/{Ids}/state",
			"image_host":                 base,
			"image_url_template":         base + "/images/{ImageId}/{Width}/{Height}/false/image.jpg",
			"image_url_quality_template": base + "/images/{ImageId}/{Width}/{Height}/{Quality}/{IsGreyscale}/image.jpg",
		}})
		return
	case "v1/auth/device", "v1/auth/refresh":
		if r.Method != "POST" {
			methodNotAllowed(w, r, "POST")
			return
		}
		// 不转发或持久化原厂账户与设备数据；此令牌不能用于 iRead 身份验证。
		access, _, e := auth.NewToken()
		refresh, _, e2 := auth.NewToken()
		if e != nil || e2 != nil {
			w.WriteHeader(500)
			return
		}
		writeJSON(w, 200, map[string]string{"AccessToken": access, "RefreshToken": refresh, "TokenType": "Bearer", "TrackingId": koboUUID(device)})
		return
	case "v1/library/sync":
		if r.Method != "GET" {
			methodNotAllowed(w, r, "GET")
			return
		}
		s.koboCatalog(w, r, device, base)
		return
	}
	parts := strings.Split(path, "/")
	if len(parts) == 4 && parts[0] == "v1" && parts[1] == "library" && (parts[3] == "state" || parts[3] == "metadata") {
		ids := strings.Split(parts[2], ",")
		if len(ids) > 100 {
			w.WriteHeader(400)
			return
		}
		responses := []any{}
		for _, id := range ids {
			detail, ok := s.koboBook(ctx, id)
			if !ok {
				w.WriteHeader(404)
				return
			}
			if parts[3] == "state" {
				if len(ids) == 1 && r.Method == "PUT" {
					s.saveKoboState(w, r, device, detail)
					return
				}
				if r.Method != "GET" {
					methodNotAllowed(w, r, "GET, PUT")
					return
				}
				state, err := s.koboReadingState(ctx, detail)
				if err != nil {
					w.WriteHeader(500)
					return
				}
				responses = append(responses, state)
			} else {
				if r.Method != "GET" {
					methodNotAllowed(w, r, "GET")
					return
				}
				responses = append(responses, koboMetadata(base, detail))
			}
		}
		writeJSON(w, 200, responses)
		return
	}
	if r.Method == "GET" || r.Method == "HEAD" {
		if len(parts) == 2 && parts[0] == "download" {
			book, ok := s.koboBook(ctx, parts[1])
			if !ok {
				w.WriteHeader(404)
				return
			}
			s.libraryHandlers.downloadBook(w, r, book.BookID)
			return
		}
		if len(parts) >= 3 && parts[0] == "images" && parts[len(parts)-1] == "image.jpg" {
			book, ok := s.koboBook(ctx, parts[1])
			if !ok {
				w.WriteHeader(404)
				return
			}
			cover, apiErr := s.libraryHandlers.service.OpenCover(ctx, book.BookID, "detail", book.IndexVersion)
			if apiErr != nil {
				w.WriteHeader(404)
				return
			}
			defer cover.File.Close()
			w.Header().Set("Content-Type", cover.MediaType)
			http.ServeContent(w, r, cover.Name, cover.ModTime, cover.File)
			return
		}
	}
	w.WriteHeader(404)
}

func (s *Server) koboBook(ctx context.Context, id string) (store.BookDetail, bool) {
	id = strings.ReplaceAll(id, "-", "")
	if !validReaderID(id) {
		return store.BookDetail{}, false
	}
	if hidden, err := s.store.HiddenFromDevice(ctx, id); err != nil || hidden {
		return store.BookDetail{}, false
	}
	book, err := s.store.GetBookDetail(ctx, id)
	return book, err == nil && book.Format == "epub" && book.Status == "ready"
}

func koboMetadata(base string, b store.BookDetail) map[string]any {
	id := koboUUID(b.BookID)
	downloads := []map[string]any{}
	for _, format := range []string{"EPUB3", "EPUB"} {
		downloads = append(downloads, map[string]any{"Format": format, "Size": b.ByteSize, "Url": base + "/download/" + id, "Platform": "Generic", "DrmType": "None"})
	}
	metadata := map[string]any{
		"Title": b.DisplayTitle, "EntitlementId": id,
		"RevisionId": id, "WorkId": id, "CrossRevisionId": id, "CoverImageId": id,
		"Contributors": authorsOrEmpty(b.Authors), "DownloadUrls": downloads,
		"PublicationDate": b.CreatedAt.UTC().Format(time.RFC3339),
	}
	if b.Metadata.Language != nil {
		metadata["Language"] = *b.Metadata.Language
	}
	if b.Metadata.Description != nil {
		metadata["Description"] = *b.Metadata.Description
	}
	if b.Metadata.Publisher != nil {
		metadata["Publisher"] = map[string]string{"Name": *b.Metadata.Publisher}
	}
	return metadata
}

func (s *Server) koboCatalog(w http.ResponseWriter, r *http.Request, device, base string) {
	ctx := r.Context()
	var after int64
	if header := r.Header.Get("X-Kobo-SyncToken"); len(header) < 256 {
		value, _ := base64.RawURLEncoding.DecodeString(header)
		if prefix, n, ok := strings.Cut(string(value), ":"); ok && prefix == device {
			if seq, err := strconv.ParseInt(n, 10, 64); err == nil && seq > 0 {
				after = seq
			}
		}
	}
	items, more, err := s.store.KoboChanges(ctx, device, after)
	if err != nil {
		w.WriteHeader(500)
		return
	}
	response := []any{}
	for _, item := range items {
		after = item.Seq
		id := koboUUID(item.BookID)
		kind := "NewEntitlement"
		if item.Changed || item.Removed {
			kind = "ChangedEntitlement"
		}
		record := map[string]any{
			"Id": id, "RevisionId": id, "CrossRevisionId": id,
			"IsRemoved": item.Removed, "Status": "Active", "Accessibility": "Full",
			"OriginCategory": "Imported", "IsLocked": false, "IsHiddenFromArchive": false,
		}
		payload := map[string]any{"BookEntitlement": record}
		if item.Removed {
			record["LastModified"] = s.now().UTC().Format(time.RFC3339)
		} else {
			book, ok := s.koboBook(ctx, item.BookID)
			if !ok {
				continue
			}
			record["Created"] = book.CreatedAt.UTC().Format(time.RFC3339)
			record["LastModified"] = book.UpdatedAt.UTC().Format(time.RFC3339)
			record["ActivePeriod"] = map[string]any{"From": record["Created"]}
			payload["BookMetadata"] = koboMetadata(base, book)
			state, err := s.koboReadingState(ctx, book)
			if err != nil {
				w.WriteHeader(500)
				return
			}
			payload["ReadingState"] = state
		}
		response = append(response, map[string]any{kind: payload})
	}
	if more {
		w.Header().Set("X-Kobo-Sync", "continue")
	}
	w.Header().Set("X-Kobo-SyncToken", base64.RawURLEncoding.EncodeToString([]byte(device+":"+strconv.FormatInt(after, 10))))
	writeJSON(w, 200, response)
}

// Kobo 定位保留为独立状态，设备的 Location 与 iRead CFI 不可互换。
type koboReading struct {
	EntitlementId                            string
	Created, LastModified, PriorityTimestamp string
	CurrentBookmark                          struct {
		LastModified                                  string
		ProgressPercent, ContentSourceProgressPercent float64
		Location                                      *struct{ Value, Type, Source string } `json:",omitempty"`
	}
	StatusInfo struct {
		LastModified, Status string
		TimesStartedReading  int
	}
	Statistics struct {
		LastModified                              string
		SpentReadingMinutes, RemainingTimeMinutes float64
	}
}

func (s *Server) koboReadingState(ctx context.Context, book store.BookDetail) (koboReading, error) {
	var item koboReading
	raw, err := s.store.KoboState(ctx, book.BookID)
	if err != nil {
		return item, err
	}
	if len(raw) > 0 {
		err = json.Unmarshal(raw, &item)
		return item, err
	}
	item.EntitlementId = koboUUID(book.BookID)
	item.Created = book.CreatedAt.UTC().Format(time.RFC3339)
	item.StatusInfo.Status = "ReadyToRead"
	item.stamp(item.Created)
	return item, nil
}
func (k *koboReading) stamp(value string) {
	k.LastModified, k.PriorityTimestamp = value, value
	k.CurrentBookmark.LastModified = value
	k.StatusInfo.LastModified = value
	k.Statistics.LastModified = value
}

func (s *Server) saveKoboState(w http.ResponseWriter, r *http.Request, device string, book store.BookDetail) {
	var body struct{ ReadingStates []koboReading }
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil || json.Unmarshal(data, &body) != nil || len(body.ReadingStates) != 1 {
		w.WriteHeader(400)
		return
	}
	state := body.ReadingStates[0]
	id := koboUUID(book.BookID)
	bookmark, status := state.CurrentBookmark, state.StatusInfo.Status
	if (state.EntitlementId != "" && state.EntitlementId != id) ||
		bookmark.ProgressPercent < 0 || bookmark.ProgressPercent > 100 ||
		bookmark.ContentSourceProgressPercent < 0 || bookmark.ContentSourceProgressPercent > 100 ||
		(status != "Reading" && status != "Finished" && status != "ReadyToRead") {
		w.WriteHeader(400)
		return
	}
	state.EntitlementId = id
	state.Created = book.CreatedAt.UTC().Format(time.RFC3339)
	state.stamp(s.now().UTC().Format(time.RFC3339Nano))
	payload, err := json.Marshal(state)
	if err != nil || s.store.SaveKoboState(r.Context(), device, book.BookID, payload) != nil {
		w.WriteHeader(409)
		return
	}
	success := map[string]string{"Result": "Success"}
	result := map[string]any{
		"EntitlementId": id,
		"LastModified":  state.LastModified, "PriorityTimestamp": state.PriorityTimestamp,
		"StatusInfoResult": success, "CurrentBookmarkResult": success, "StatisticsResult": success,
	}
	writeJSON(w, 200, map[string]any{"RequestResult": "Success", "UpdateResults": []any{result}})
}
