package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"

	"iread/server/internal/metadataservice"
)

const maxMetadataBodyBytes int64 = 64 << 10

// MetadataHandlers 暴露在线元数据抓取与来源管理端点。
type MetadataHandlers struct {
	service     *metadataservice.Service
	requireAuth Middleware
	requireCSRF Middleware
}

// NewMetadataHandlers 构造处理器；缺失依赖时 fail closed。
func NewMetadataHandlers(service *metadataservice.Service, auth, csrf Middleware) (*MetadataHandlers, error) {
	if service == nil {
		return nil, errors.New("httpapi: metadata service 不能为空")
	}
	return &MetadataHandlers{service: service, requireAuth: auth, requireCSRF: csrf}, nil
}

// RegisterMetadataRoutes 注册 /api/v1/metadata/* 与 books 子路径。
func (h *MetadataHandlers) RegisterMetadataRoutes(mux *http.ServeMux) {
	if h == nil || mux == nil {
		return
	}
	// 规范路径按契约使用 /metadata-providers；/metadata/providers 作为同组
	// 别名保留，避免客户端为同一资源维护两套语义。
	mux.Handle("/api/v1/metadata-providers", h.authenticated(http.HandlerFunc(h.handleProviders)))
	mux.Handle("/api/v1/metadata-providers/", h.authenticated(http.HandlerFunc(h.handleProviderItem)))
	mux.Handle("/api/v1/metadata/providers", h.authenticated(http.HandlerFunc(h.handleProviders)))
	mux.Handle("/api/v1/metadata/providers/", h.authenticated(http.HandlerFunc(h.handleProviderItem)))
	mux.Handle("/api/v1/metadata/field-priority", h.authenticated(http.HandlerFunc(h.handleFieldPriority)))
	// 使用带 {id} 的精确子树，避免与书库已注册的 /api/v1/books/ 前缀重复
	// 注册（Go 1.22 ServeMux 会对同一模式 panic）。更具体的模式优先匹配。
	mux.Handle("/api/v1/books/{id}/cover-preview", h.authenticated(h.mutation(h.previewCover)))
	mux.Handle("/api/v1/books/{id}/metadata/", h.authenticated(http.HandlerFunc(h.handleBookMetadata)))
}

func (h *MetadataHandlers) authenticated(next http.Handler) http.Handler {
	if h.requireAuth == nil {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			writeLibraryError(w, r, http.StatusUnauthorized, "unauthenticated", "需要登录", nil)
		})
	}
	return h.requireAuth(next)
}

func (h *MetadataHandlers) mutation(next http.HandlerFunc) http.Handler {
	if h.requireCSRF == nil {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			writeLibraryError(w, r, http.StatusForbidden, "forbidden", "CSRF 校验失败",
				map[string]any{"reason": "csrf_invalid"})
		})
	}
	return h.requireCSRF(next)
}

// handleBookMetadata 处理 /api/v1/books/{id}/metadata/{action}。
func (h *MetadataHandlers) handleBookMetadata(w http.ResponseWriter, r *http.Request) {
	bookID := r.PathValue("id")
	if len(bookID) != 32 || !isLowerHex(bookID) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
		return
	}
	action := strings.TrimPrefix(r.URL.Path, "/api/v1/books/"+bookID+"/metadata/")
	if action == "" || strings.Contains(action, "/") {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "接口不存在", nil)
		return
	}
	switch action {
	case "refresh":
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
			return
		}
		h.mutation(func(w http.ResponseWriter, r *http.Request) {
			h.refreshMetadata(w, r, bookID)
		}).ServeHTTP(w, r)
	case "candidates":
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
			return
		}
		h.searchCandidates(w, r, bookID)
	case "apply":
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
			return
		}
		h.mutation(func(w http.ResponseWriter, r *http.Request) {
			h.applyMetadata(w, r, bookID)
		}).ServeHTTP(w, r)
	case "manual":
		if r.Method != http.MethodPatch {
			w.Header().Set("Allow", "PATCH")
			writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
			return
		}
		h.mutation(func(w http.ResponseWriter, r *http.Request) {
			h.updateManualMetadata(w, r, bookID)
		}).ServeHTTP(w, r)
	default:
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "接口不存在", nil)
	}
}

func (h *MetadataHandlers) refreshMetadata(w http.ResponseWriter, r *http.Request, bookID string) {
	result, apiErr := h.service.Refresh(r.Context(), bookID, true)
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	writeLibraryData(w, http.StatusOK, map[string]any{
		"bookId":         result.BookID,
		"filledFields":   stringSliceOrEmpty(result.Filled),
		"coverFilled":    result.CoverFilled,
		"metadataSource": result.MetadataSource,
		"coverSource":    result.CoverSource,
		"coverCandidate": result.CoverCandidate,
		"fetchedAt":      result.FetchedAt,
		"failedSources":  stringSliceOrEmpty(result.FailedSources),
		"candidateCount": result.Candidates,
	})
}

func (h *MetadataHandlers) searchCandidates(w http.ResponseWriter, r *http.Request, bookID string) {
	values := r.URL.Query()
	for key := range values {
		if key != "q" {
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "不支持的查询参数",
				map[string]any{"field": key})
			return
		}
	}
	candidates, apiErr := h.service.SearchCandidates(r.Context(), bookID, values.Get("q"))
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	writeLibraryData(w, http.StatusOK, map[string]any{"candidates": candidates})
}

type applyMetadataRequest struct {
	Source      *string   `json:"source"`
	Title       *string   `json:"title"`
	Subtitle    *string   `json:"subtitle"`
	Authors     *[]string `json:"authors"`
	Publisher   *string   `json:"publisher"`
	PublishedAt *string   `json:"publishedAt"`
	Language    *string   `json:"language"`
	Identifier  *string   `json:"identifier"`
	Series      *string   `json:"series"`
	SeriesIndex *float64  `json:"seriesIndex"`
	CoverURL    *string   `json:"coverUrl"`
	// ReplaceCover 为显式确认后替换已有封面；缺省 false，只补空封面。
	ReplaceCover *bool `json:"replaceCover"`
	// ApplyTitleToDisplay 默认 false：只填 metadata，不改用户可见书名。
	ApplyTitleToDisplay *bool `json:"applyTitleToDisplay"`
}

func (h *MetadataHandlers) applyMetadata(w http.ResponseWriter, r *http.Request, bookID string) {
	request, ok := decodeMetadataBody[applyMetadataRequest](w, r)
	if !ok {
		return
	}
	selection := metadataservice.ApplySelection{
		Title:       request.Title,
		Subtitle:    request.Subtitle,
		Publisher:   request.Publisher,
		PublishedAt: request.PublishedAt,
		Language:    request.Language,
		Identifier:  request.Identifier,
		Series:      request.Series,
		SeriesIndex: request.SeriesIndex,
	}
	if request.Source != nil {
		selection.Source = *request.Source
	}
	if request.Authors != nil {
		selection.Authors = *request.Authors
	}
	if request.CoverURL != nil {
		selection.CoverURL = *request.CoverURL
	}
	if request.ReplaceCover != nil {
		selection.ReplaceCover = *request.ReplaceCover
	}
	if request.ApplyTitleToDisplay != nil {
		selection.ApplyTitleToDisplay = *request.ApplyTitleToDisplay
	}
	result, apiErr := h.service.Apply(r.Context(), bookID, selection)
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	writeLibraryData(w, http.StatusOK, map[string]any{
		"bookId":       result.BookID,
		"filledFields": stringSliceOrEmpty(result.Filled),
		"coverFilled":  result.CoverFilled,
	})
}

type providerRequest struct {
	Name         *string `json:"name"`
	BaseURL      *string `json:"baseUrl"`
	AuthHeader   *string `json:"authHeader"`
	AuthValue    *string `json:"authValue"`
	Enabled      *bool   `json:"enabled"`
	Priority     *int    `json:"priority"`
	AllowPrivate *bool   `json:"allowPrivate"`
}

func (h *MetadataHandlers) handleProviders(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		providers, builtin, apiErr := h.service.ListProviders(r.Context())
		if apiErr != nil {
			h.writeServiceError(w, r, apiErr)
			return
		}
		writeLibraryData(w, http.StatusOK, map[string]any{
			"providers": providers,
			"builtin":   stringSliceOrEmpty(builtin),
		})
	case http.MethodPost:
		h.mutation(func(w http.ResponseWriter, r *http.Request) {
			request, ok := decodeMetadataBody[providerRequest](w, r)
			if !ok {
				return
			}
			input := metadataservice.ProviderInput{}
			if request.Name != nil {
				input.Name = *request.Name
			}
			if request.BaseURL != nil {
				input.BaseURL = *request.BaseURL
			}
			input.AuthHeader = request.AuthHeader
			if request.AuthValue != nil {
				input.AuthValue = request.AuthValue
			}
			if request.Enabled != nil {
				input.Enabled = *request.Enabled
			} else {
				input.Enabled = true
			}
			if request.Priority != nil {
				input.Priority = *request.Priority
			} else {
				input.Priority = 100
			}
			if request.AllowPrivate != nil {
				input.AllowPrivate = *request.AllowPrivate
			}
			provider, apiErr := h.service.CreateProvider(r.Context(), input)
			if apiErr != nil {
				h.writeServiceError(w, r, apiErr)
				return
			}
			writeLibraryData(w, http.StatusCreated, provider)
		}).ServeHTTP(w, r)
	default:
		w.Header().Set("Allow", "GET, POST")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
	}
}

func (h *MetadataHandlers) handleProviderItem(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/v1/metadata-providers/")
	id = strings.TrimPrefix(id, "/api/v1/metadata/providers/")
	id, probe := strings.CutSuffix(id, "/test")
	if id == "" || strings.Contains(id, "/") {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "元数据源不存在", nil)
		return
	}
	if probe {
		if r.Method != http.MethodPost {
			methodNotAllowed(w, r, "POST")
			return
		}
		h.mutation(func(w http.ResponseWriter, r *http.Request) {
			body, ok := decodeMetadataBody[*struct{}](w, r)
			if !ok {
				return
			}
			if body == nil {
				writeLibraryError(w, r, 400, "invalid_request", "请提交空对象", nil)
				return
			}
			result, apiErr := h.service.ProbeProvider(r.Context(), id)
			if apiErr != nil {
				h.writeServiceError(w, r, apiErr)
				return
			}
			writeLibraryData(w, 200, result)
		}).ServeHTTP(w, r)
		return
	}
	switch r.Method {
	case http.MethodPut:
		h.mutation(func(w http.ResponseWriter, r *http.Request) {
			request, ok := decodeMetadataBody[providerRequest](w, r)
			if !ok {
				return
			}
			input := metadataservice.ProviderInput{Enabled: true, Priority: 100}
			if request.Name != nil {
				input.Name = *request.Name
			}
			if request.BaseURL != nil {
				input.BaseURL = *request.BaseURL
			}
			input.AuthHeader = request.AuthHeader
			if request.AuthValue != nil {
				input.AuthValue = request.AuthValue
			}
			if request.Enabled != nil {
				input.Enabled = *request.Enabled
			}
			if request.Priority != nil {
				input.Priority = *request.Priority
			}
			if request.AllowPrivate != nil {
				input.AllowPrivate = *request.AllowPrivate
			}
			provider, apiErr := h.service.UpdateProvider(r.Context(), id, input)
			if apiErr != nil {
				h.writeServiceError(w, r, apiErr)
				return
			}
			writeLibraryData(w, http.StatusOK, provider)
		}).ServeHTTP(w, r)
	case http.MethodDelete:
		h.mutation(func(w http.ResponseWriter, r *http.Request) {
			if apiErr := h.service.DeleteProvider(r.Context(), id); apiErr != nil {
				h.writeServiceError(w, r, apiErr)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		}).ServeHTTP(w, r)
	default:
		w.Header().Set("Allow", "PUT, DELETE")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
	}
}

type fieldPriorityRequest struct {
	Priority *map[string][]string `json:"priority"`
}

func (h *MetadataHandlers) handleFieldPriority(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		priority, apiErr := h.service.GetFieldPriority(r.Context())
		if apiErr != nil {
			h.writeServiceError(w, r, apiErr)
			return
		}
		writeLibraryData(w, http.StatusOK, map[string]any{"priority": priorityOrEmpty(priority)})
	case http.MethodPut:
		h.mutation(func(w http.ResponseWriter, r *http.Request) {
			request, ok := decodeMetadataBody[fieldPriorityRequest](w, r)
			if !ok {
				return
			}
			if request.Priority == nil {
				writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", "缺少 priority",
					map[string]any{"field": "priority", "reason": "required"})
				return
			}
			if apiErr := h.service.PutFieldPriority(r.Context(), *request.Priority); apiErr != nil {
				h.writeServiceError(w, r, apiErr)
				return
			}
			priority, apiErr := h.service.GetFieldPriority(r.Context())
			if apiErr != nil {
				h.writeServiceError(w, r, apiErr)
				return
			}
			writeLibraryData(w, http.StatusOK, map[string]any{"priority": priorityOrEmpty(priority)})
		}).ServeHTTP(w, r)
	default:
		w.Header().Set("Allow", "GET, PUT")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
	}
}

func (h *MetadataHandlers) writeServiceError(w http.ResponseWriter, r *http.Request, apiErr *metadataservice.Error) {
	details := map[string]any{}
	if apiErr.Field != "" {
		details["field"] = apiErr.Field
	}
	if apiErr.Reason != "" {
		details["reason"] = apiErr.Reason
	}
	var payload any = details
	if len(details) == 0 {
		payload = nil
	}
	writeLibraryError(w, r, apiErr.Status, apiErr.Code, apiErr.Message, payload)
}

// decodeMetadataBody 解析严格 JSON 并统一大小/媒体类型校验。
func decodeMetadataBody[T any](w http.ResponseWriter, r *http.Request) (T, bool) {
	return decodeMetadataBodyWith[T](w, r, decodeStrictJSON)
}

func decodeMetadataBodyWith[T any](w http.ResponseWriter, r *http.Request, decode func([]byte, any) error) (T, bool) {
	var zero T
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeLibraryError(w, r, http.StatusUnsupportedMediaType, "unsupported_media_type", "仅支持 application/json", nil)
		return zero, false
	}
	if r.ContentLength > maxMetadataBodyBytes {
		writeLibraryError(w, r, http.StatusRequestEntityTooLarge, "payload_too_large", "请求体超过 64 KiB", nil)
		return zero, false
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxMetadataBodyBytes+1))
	if err != nil {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "读取请求体失败", nil)
		return zero, false
	}
	if int64(len(body)) > maxMetadataBodyBytes {
		writeLibraryError(w, r, http.StatusRequestEntityTooLarge, "payload_too_large", "请求体超过 64 KiB", nil)
		return zero, false
	}
	var request T
	if err := decode(body, &request); err != nil {
		var typeErr *json.UnmarshalTypeError
		if errors.As(err, &typeErr) {
			field := typeErr.Field
			if field == "" {
				field = "body"
			}
			writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", "字段类型不正确",
				map[string]any{"field": field, "reason": "invalid_type"})
			return zero, false
		}
		if strings.HasPrefix(err.Error(), "json: unknown field ") {
			field := strings.Trim(strings.TrimPrefix(err.Error(), "json: unknown field "), `"`)
			writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", "请求包含未知字段",
				map[string]any{"field": field, "reason": "unknown_field"})
			return zero, false
		}
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "请求体不是合法的 JSON", nil)
		return zero, false
	}
	return request, true
}

func isLowerHex(value string) bool {
	for _, char := range value {
		if (char < '0' || char > '9') && (char < 'a' || char > 'f') {
			return false
		}
	}
	return true
}

func stringSliceOrEmpty(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}

func priorityOrEmpty(priority map[string][]string) map[string][]string {
	if priority == nil {
		return map[string][]string{}
	}
	return priority
}

func (h *MetadataHandlers) previewCover(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		methodNotAllowed(w, r, "POST")
		return
	}
	input, ok := decodeMetadataBody[struct {
		URL string `json:"url"`
	}](w, r)
	if !ok {
		return
	}
	data, apiErr := h.service.PreviewCover(r.Context(), r.PathValue("id"), input.URL)
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = w.Write(data)
}
