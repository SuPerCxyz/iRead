package httpapi

// 阶段9：阅读统计与书架（智能范围/收藏/系列）HTTP 端点。
// 服务端只保存客户端上报的阅读会话并做聚合；不采集心跳、不伪造历史数据。

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"iread/server/internal/library"
	"iread/server/internal/store"
)

const (
	maxShelfBodyBytes int64 = 64 << 10
	// defaultReadingTimezone 是未显式传 tz 时的本地时区，用于按天聚合与连续天数。
	defaultReadingTimezone = "Asia/Shanghai"
)

// ---------- DTO ----------

type readingSessionDTO struct {
	RunID           *string `json:"runId"`
	StartPage       *int64  `json:"startPage"`
	EndPage         *int64  `json:"endPage"`
	SessionID       string  `json:"sessionId"`
	BookID          string  `json:"bookId"`
	Profile         string  `json:"profile"`
	StartedAt       string  `json:"startedAt"`
	EndedAt         string  `json:"endedAt"`
	DurationSeconds int64   `json:"durationSeconds"`
	PagesDelta      int64   `json:"pagesDelta"`
	CreatedAt       string  `json:"createdAt"`
}

func readingSessionDTOFrom(session store.ReadingSession) readingSessionDTO {
	return readingSessionDTO{
		RunID:           session.RunID,
		StartPage:       session.StartPage,
		EndPage:         session.EndPage,
		SessionID:       session.SessionID,
		BookID:          session.BookID,
		Profile:         session.Profile,
		StartedAt:       apiTime(session.StartedAt),
		EndedAt:         apiTime(session.EndedAt),
		DurationSeconds: session.DurationSeconds,
		PagesDelta:      session.PagesDelta,
		CreatedAt:       apiTime(session.CreatedAt),
	}
}

type readingDayDTO struct {
	Date    string `json:"date"`
	Seconds int64  `json:"seconds"`
}

type readingBookDTO struct {
	BookID  string `json:"bookId"`
	Title   string `json:"title"`
	Seconds int64  `json:"seconds"`
}

type readingYearGoalDTO struct {
	Target   int64 `json:"target"`
	Finished int64 `json:"finished"`
	Percent  int   `json:"percent"`
}

type readingStatsDTO struct {
	RecentReadingDates *[]string           `json:"recentReadingDates,omitempty"`
	RecentReadingDays  *[]readingDayDTO    `json:"recentReadingDays,omitempty"`
	ReadingDays        int64               `json:"readingDays"`
	TotalSeconds       int64               `json:"totalSeconds"`
	CurrentStreak      int                 `json:"currentStreak"`
	LongestStreak      int                 `json:"longestStreak"`
	FinishedBooks      int64               `json:"finishedBooks"`
	InProgressBooks    int64               `json:"inProgressBooks"`
	ByDay              []readingDayDTO     `json:"byDay"`
	ByBook             []readingBookDTO    `json:"byBook"`
	YearGoal           *readingYearGoalDTO `json:"yearGoal"`
	Range              string              `json:"range"`
	Timezone           string              `json:"tz"`
}

type shelfScopeDTO struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Count int64  `json:"count"`
}

type collectionDTO struct {
	CollectionID string  `json:"collectionId"`
	Name         string  `json:"name"`
	Description  *string `json:"description"`
	Icon         *string `json:"icon"`
	Color        *string `json:"color"`
	SortOrder    int64   `json:"sortOrder"`
	BookCount    int64   `json:"bookCount"`
	CreatedAt    string  `json:"createdAt"`
	UpdatedAt    string  `json:"updatedAt"`
}

func collectionDTOFrom(item store.Collection) collectionDTO {
	return collectionDTO{
		CollectionID: item.CollectionID,
		Name:         item.Name,
		Description:  item.Description,
		Icon:         item.Icon,
		Color:        item.Color,
		SortOrder:    item.SortOrder,
		BookCount:    item.BookCount,
		CreatedAt:    apiTime(item.CreatedAt),
		UpdatedAt:    apiTime(item.UpdatedAt),
	}
}

type seriesSummaryDTO struct {
	Name  string `json:"name"`
	Count int64  `json:"count"`
}

type authorSummaryDTO struct {
	Name  string `json:"name"`
	Count int64  `json:"count"`
}

type shelvesDTO struct {
	System         []shelfScopeDTO    `json:"system"`
	Collections    []collectionDTO    `json:"collections"`
	Series         []seriesSummaryDTO `json:"series"`
	FavoritesCount int64              `json:"favoritesCount"`
}

type collectionBooksDTO struct {
	CollectionID string   `json:"collectionId"`
	BookIDs      []string `json:"bookIds"`
}

type bookCollectionsDTO struct {
	BookID      string          `json:"bookId"`
	Collections []collectionDTO `json:"collections"`
}

// ---------- 路由 ----------

func (h *LibraryHandlers) registerShelfRoutes(mux *http.ServeMux) {
	mux.Handle("/api/v1/reading/sessions", h.authenticated(http.HandlerFunc(h.handleReadingSessions)))
	mux.Handle("/api/v1/reading/stats", h.authenticated(http.HandlerFunc(h.handleReadingStats)))
	mux.Handle("/api/v1/reading/goals", h.authenticated(http.HandlerFunc(h.handleReadingGoals)))
	mux.Handle("/api/v1/shelves", h.authenticated(http.HandlerFunc(h.handleShelves)))
	mux.Handle("/api/v1/collections", h.authenticated(http.HandlerFunc(h.handleCollectionCollection)))
	mux.Handle("/api/v1/collections/", h.authenticated(http.HandlerFunc(h.handleCollectionItem)))
	mux.Handle("/api/v1/series", h.authenticated(http.HandlerFunc(h.handleSeries)))
	mux.Handle("/api/v1/authors", h.authenticated(http.HandlerFunc(h.handleAuthors)))
	mux.Handle("/api/v1/books/{bookId}/collections", h.authenticated(http.HandlerFunc(h.handleBookCollections)))
	mux.Handle("/api/v1/books/{bookId}/favorite", h.authenticated(http.HandlerFunc(h.handleBookFavorite)))
}

// ---------- 阅读会话 ----------

type createReadingSessionRequest struct {
	RunID           *string `json:"runId"`
	StartPage       *int64  `json:"startPage"`
	EndPage         *int64  `json:"endPage"`
	BookID          *string `json:"bookId"`
	Profile         *string `json:"profile"`
	StartedAt       *string `json:"startedAt"`
	EndedAt         *string `json:"endedAt"`
	DurationSeconds *int64  `json:"durationSeconds"`
	PagesDelta      *int64  `json:"pagesDelta"`
}

func (h *LibraryHandlers) handleReadingSessions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	h.mutation(http.HandlerFunc(h.createReadingSession)).ServeHTTP(w, r)
}

func (h *LibraryHandlers) createReadingSession(w http.ResponseWriter, r *http.Request) {
	body, ok := h.readShelfJSON(w, r)
	if !ok {
		return
	}
	var request createReadingSessionRequest
	if err := decodeStrictJSON(body, &request); err != nil {
		writeStrictDecodeError(w, r, err)
		return
	}
	details := map[string]any{}
	switch {
	case request.BookID == nil:
		details["field"] = "bookId"
	case request.Profile == nil:
		details["field"] = "profile"
	case request.StartedAt == nil:
		details["field"] = "startedAt"
	case request.EndedAt == nil:
		details["field"] = "endedAt"
	case request.DurationSeconds == nil:
		details["field"] = "durationSeconds"
	}
	if len(details) > 0 {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", "缺少必要字段", details)
		return
	}
	bookID := strings.TrimSpace(*request.BookID)
	profile := strings.TrimSpace(*request.Profile)
	if !validReaderID(bookID) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
		return
	}
	if !store.ReadingSessionProfileValid(profile) {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request",
			"profile 仅支持 web/mobile", map[string]any{"field": "profile"})
		return
	}
	startedAt, err := time.Parse(time.RFC3339Nano, *request.StartedAt)
	if err != nil {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request",
			"startedAt 必须是 RFC3339 时间", map[string]any{"field": "startedAt"})
		return
	}
	endedAt, err := time.Parse(time.RFC3339Nano, *request.EndedAt)
	if err != nil {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request",
			"endedAt 必须是 RFC3339 时间", map[string]any{"field": "endedAt"})
		return
	}
	if !endedAt.After(startedAt) {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request",
			"endedAt 必须晚于 startedAt", map[string]any{"field": "endedAt", "reason": "invalid_range"})
		return
	}
	if *request.DurationSeconds < 0 || *request.DurationSeconds > store.MaxReadingSessionSeconds {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request",
			"durationSeconds 必须在 0 到 1800 之间",
			map[string]any{"field": "durationSeconds", "reason": "out_of_range"})
		return
	}
	var pagesDelta int64
	if request.PagesDelta != nil {
		pagesDelta = *request.PagesDelta
	}
	// pagesDelta 只用于展示；限制在合理范围，避免异常客户端写入无意义数值。
	if pagesDelta < -100000 || pagesDelta > 100000 {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request",
			"pagesDelta 必须在 -100000 到 100000 之间",
			map[string]any{"field": "pagesDelta", "reason": "out_of_range"})
		return
	}
	sessionID, err := newShelfID()
	if err != nil {
		h.internalError(w, r, "生成阅读会话 ID 失败", err)
		return
	}
	session, err := h.store.CreateReadingSession(r.Context(), store.CreateReadingSessionParams{
		RunID:           request.RunID,
		StartPage:       request.StartPage,
		EndPage:         request.EndPage,
		SessionID:       sessionID,
		BookID:          bookID,
		Profile:         profile,
		StartedAt:       startedAt.UTC(),
		EndedAt:         endedAt.UTC(),
		DurationSeconds: *request.DurationSeconds,
		PagesDelta:      pagesDelta,
		Now:             h.now(),
	})
	if errors.Is(err, store.ErrBookNotFound) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
		return
	}
	if errors.Is(err, store.ErrReadingSessionInvalid) {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", "阅读会话无效", nil)
		return
	}
	if err != nil {
		h.internalError(w, r, "写入阅读会话失败", err)
		return
	}
	writeLibraryData(w, http.StatusCreated, readingSessionDTOFrom(session))
}

// ---------- 阅读统计 ----------

func (h *LibraryHandlers) handleReadingStats(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	values := r.URL.Query()
	for key := range values {
		if key != "range" && key != "tz" {
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "不支持的查询参数",
				map[string]any{"field": key})
			return
		}
	}
	rangeKey := strings.ToLower(strings.TrimSpace(values.Get("range")))
	if rangeKey == "" {
		rangeKey = "week"
	}
	switch rangeKey {
	case "week", "month", "year":
	default:
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request",
			"range 仅支持 week/month/year", map[string]any{"field": "range"})
		return
	}
	tzName := strings.TrimSpace(values.Get("tz"))
	if tzName == "" {
		tzName = defaultReadingTimezone
	}
	location, err := time.LoadLocation(tzName)
	if err != nil {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request",
			"tz 不是有效的时区", map[string]any{"field": "tz"})
		return
	}
	now := h.now().In(location)
	start := readingRangeStart(now, rangeKey)
	stats, err := h.store.ReadingStats(r.Context(), start.UTC(), now.UTC(), now, location)
	if err != nil {
		h.internalError(w, r, "读取阅读统计失败", err)
		return
	}
	dto := readingStatsDTO{
		ReadingDays:     stats.ReadingDays,
		TotalSeconds:    stats.TotalSeconds,
		CurrentStreak:   stats.CurrentStreak,
		LongestStreak:   stats.LongestStreak,
		FinishedBooks:   stats.FinishedBooks,
		InProgressBooks: stats.InProgressBooks,
		ByDay:           make([]readingDayDTO, 0, len(stats.ByDay)),
		ByBook:          make([]readingBookDTO, 0, len(stats.ByBook)),
		Range:           rangeKey,
		Timezone:        tzName,
	}
	if rangeKey == "year" {
		dto.RecentReadingDates = &stats.RecentReadingDates
		recentDays := make([]readingDayDTO, 0, len(stats.RecentReadingDays))
		for _, day := range stats.RecentReadingDays {
			recentDays = append(recentDays, readingDayDTO{Date: day.Date, Seconds: day.Seconds})
		}
		dto.RecentReadingDays = &recentDays
	}
	for _, day := range stats.ByDay {
		dto.ByDay = append(dto.ByDay, readingDayDTO{Date: day.Date, Seconds: day.Seconds})
	}
	for _, book := range stats.ByBook {
		dto.ByBook = append(dto.ByBook, readingBookDTO{BookID: book.BookID, Title: book.Title, Seconds: book.Seconds})
	}
	goalDTO, apiErr := h.readingYearGoal(r, now, location)
	if apiErr != nil {
		h.writeServiceError(w, r, apiErr)
		return
	}
	dto.YearGoal = goalDTO
	writeLibraryData(w, http.StatusOK, dto)
}

// readingRangeStart 返回当前自然周（周一）/月/年的本地零点。
func readingRangeStart(now time.Time, rangeKey string) time.Time {
	year, month, day := now.Date()
	switch rangeKey {
	case "week":
		weekday := int(now.Weekday())
		if weekday == 0 {
			weekday = 7
		}
		return time.Date(year, month, day, 0, 0, 0, 0, now.Location()).AddDate(0, 0, -(weekday - 1))
	case "month":
		return time.Date(year, month, 1, 0, 0, 0, 0, now.Location())
	default:
		return time.Date(year, 1, 1, 0, 0, 0, 0, now.Location())
	}
}

func (h *LibraryHandlers) readingYearGoal(r *http.Request, now time.Time, location *time.Location) (*readingYearGoalDTO, *library.Error) {
	year := now.Year()
	goal, found, err := h.store.GetReadingGoal(r.Context(), year)
	if err != nil {
		h.logger.Error("读取年度目标失败", "error", err)
		return nil, libraryError(500, "internal_error", "服务器内部错误")
	}
	if !found || goal.TargetBooks <= 0 {
		return nil, nil
	}
	yearStart := time.Date(year, 1, 1, 0, 0, 0, 0, location)
	finished, err := h.store.FinishedBooksBetween(r.Context(), yearStart.UTC(), yearStart.AddDate(1, 0, 0).UTC())
	if err != nil {
		h.logger.Error("统计年度完成书籍失败", "error", err)
		return nil, libraryError(500, "internal_error", "服务器内部错误")
	}
	percent := int((finished*100 + goal.TargetBooks/2) / goal.TargetBooks)
	return &readingYearGoalDTO{Target: goal.TargetBooks, Finished: finished, Percent: percent}, nil
}

func libraryError(status int, code, message string) *library.Error {
	return &library.Error{Status: status, Code: code, Message: message}
}

// ---------- 年度目标 ----------

type readingGoalDTO struct {
	Year        int    `json:"year"`
	TargetBooks int64  `json:"targetBooks"`
	UpdatedAt   string `json:"updatedAt,omitempty"`
}

type putReadingGoalRequest struct {
	Year        *int   `json:"year"`
	TargetBooks *int64 `json:"targetBooks"`
}

func (h *LibraryHandlers) handleReadingGoals(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		h.getReadingGoal(w, r)
	case http.MethodPut:
		h.mutation(http.HandlerFunc(h.putReadingGoal)).ServeHTTP(w, r)
	default:
		w.Header().Set("Allow", "GET, PUT")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
	}
}

func (h *LibraryHandlers) getReadingGoal(w http.ResponseWriter, r *http.Request) {
	values := r.URL.Query()
	for key := range values {
		if key != "year" {
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "不支持的查询参数",
				map[string]any{"field": key})
			return
		}
	}
	year := h.now().In(h.readingLocation()).Year()
	if values.Has("year") {
		parsed, err := strconv.Atoi(values.Get("year"))
		if err != nil || parsed < 1970 || parsed > 9999 {
			writeLibraryError(w, r, http.StatusBadRequest, "invalid_request",
				"year 必须在 1970 到 9999 之间", map[string]any{"field": "year"})
			return
		}
		year = parsed
	}
	goal, found, err := h.store.GetReadingGoal(r.Context(), year)
	if err != nil {
		h.internalError(w, r, "读取年度目标失败", err)
		return
	}
	var data any
	if found {
		dto := readingGoalDTO{Year: goal.Year, TargetBooks: goal.TargetBooks, UpdatedAt: apiTime(goal.UpdatedAt)}
		data = dto
	}
	writeLibraryData(w, http.StatusOK, data)
}

func (h *LibraryHandlers) putReadingGoal(w http.ResponseWriter, r *http.Request) {
	body, ok := h.readShelfJSON(w, r)
	if !ok {
		return
	}
	var request putReadingGoalRequest
	if err := decodeStrictJSON(body, &request); err != nil {
		writeStrictDecodeError(w, r, err)
		return
	}
	if request.Year == nil || request.TargetBooks == nil {
		field := "year"
		if request.Year != nil {
			field = "targetBooks"
		}
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", "缺少必要字段",
			map[string]any{"field": field})
		return
	}
	if *request.Year < 1970 || *request.Year > 9999 {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request",
			"year 必须在 1970 到 9999 之间", map[string]any{"field": "year"})
		return
	}
	if *request.TargetBooks < 0 || *request.TargetBooks > 100000 {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request",
			"targetBooks 必须在 0 到 100000 之间", map[string]any{"field": "targetBooks"})
		return
	}
	goal, found, err := h.store.PutReadingGoal(r.Context(), *request.Year, *request.TargetBooks, h.now())
	if err != nil {
		h.internalError(w, r, "写入年度目标失败", err)
		return
	}
	if !found {
		writeLibraryData(w, http.StatusOK, readingGoalDTO{Year: goal.Year, TargetBooks: 0})
		return
	}
	writeLibraryData(w, http.StatusOK, readingGoalDTO{
		Year: goal.Year, TargetBooks: goal.TargetBooks, UpdatedAt: apiTime(goal.UpdatedAt),
	})
}

func (h *LibraryHandlers) readingLocation() *time.Location {
	location, err := time.LoadLocation(defaultReadingTimezone)
	if err != nil {
		return time.UTC
	}
	return location
}

// ---------- 书架 ----------

func (h *LibraryHandlers) handleShelves(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	if !rejectUnknownQuery(w, r) {
		return
	}
	counts, err := h.store.ShelfCounts(r.Context(), h.now())
	if err != nil {
		h.internalError(w, r, "统计书架数量失败", err)
		return
	}
	collections, err := h.store.ListCollections(r.Context())
	if err != nil {
		h.internalError(w, r, "读取收藏列表失败", err)
		return
	}
	series, err := h.store.ListSeries(r.Context())
	if err != nil {
		h.internalError(w, r, "读取系列列表失败", err)
		return
	}
	system := []shelfScopeDTO{
		{Key: store.ScopeReading, Label: store.BuiltinScopeLabel(store.ScopeReading), Count: counts.Reading},
		{Key: store.ScopeUnread, Label: store.BuiltinScopeLabel(store.ScopeUnread), Count: counts.Unread},
		{Key: store.ScopeFinished, Label: store.BuiltinScopeLabel(store.ScopeFinished), Count: counts.Finished},
		{Key: store.ScopeRecent, Label: store.BuiltinScopeLabel(store.ScopeRecent), Count: counts.Recent},
		{Key: store.ScopeQuick, Label: store.BuiltinScopeLabel(store.ScopeQuick), Count: counts.Quick},
		{Key: store.ScopeMetadataMissing, Label: store.BuiltinScopeLabel(store.ScopeMetadataMissing), Count: counts.MetadataMissing},
	}
	collectionDTOs := make([]collectionDTO, 0, len(collections))
	for _, item := range collections {
		collectionDTOs = append(collectionDTOs, collectionDTOFrom(item))
	}
	seriesDTOs := make([]seriesSummaryDTO, 0, len(series))
	for _, item := range series {
		seriesDTOs = append(seriesDTOs, seriesSummaryDTO{Name: item.Name, Count: item.Count})
	}
	writeLibraryData(w, http.StatusOK, shelvesDTO{
		System: system, Collections: collectionDTOs, Series: seriesDTOs, FavoritesCount: counts.Favorites,
	})
}

func (h *LibraryHandlers) handleSeries(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	if !rejectUnknownQuery(w, r) {
		return
	}
	items, err := h.store.ListSeries(r.Context())
	if err != nil {
		h.internalError(w, r, "读取系列列表失败", err)
		return
	}
	dtos := make([]seriesSummaryDTO, 0, len(items))
	for _, item := range items {
		dtos = append(dtos, seriesSummaryDTO{Name: item.Name, Count: item.Count})
	}
	writeLibraryData(w, http.StatusOK, map[string]any{"items": dtos, "total": len(dtos)})
}

func (h *LibraryHandlers) handleAuthors(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		return
	}
	if !rejectUnknownQuery(w, r) {
		return
	}
	items, err := h.store.ListAuthors(r.Context())
	if err != nil {
		h.internalError(w, r, "读取作者列表失败", err)
		return
	}
	dtos := make([]authorSummaryDTO, 0, len(items))
	for _, item := range items {
		dtos = append(dtos, authorSummaryDTO{Name: item.Name, Count: item.Count})
	}
	writeLibraryData(w, http.StatusOK, map[string]any{"items": dtos, "total": len(dtos)})
}

// ---------- 收藏 ----------

type createCollectionRequest struct {
	Name        *string `json:"name"`
	Description *string `json:"description"`
	Icon        *string `json:"icon"`
	Color       *string `json:"color"`
	SortOrder   *int64  `json:"sortOrder"`
}

func (h *LibraryHandlers) handleCollectionCollection(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		h.listCollections(w, r)
	case http.MethodPost:
		h.mutation(http.HandlerFunc(h.createCollection)).ServeHTTP(w, r)
	default:
		w.Header().Set("Allow", "GET, POST")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
	}
}

func (h *LibraryHandlers) listCollections(w http.ResponseWriter, r *http.Request) {
	if !rejectUnknownQuery(w, r) {
		return
	}
	items, err := h.store.ListCollections(r.Context())
	if err != nil {
		h.internalError(w, r, "读取收藏列表失败", err)
		return
	}
	dtos := make([]collectionDTO, 0, len(items))
	for _, item := range items {
		dtos = append(dtos, collectionDTOFrom(item))
	}
	writeLibraryData(w, http.StatusOK, map[string]any{"items": dtos, "total": len(dtos)})
}

func (h *LibraryHandlers) createCollection(w http.ResponseWriter, r *http.Request) {
	body, ok := h.readShelfJSON(w, r)
	if !ok {
		return
	}
	var request createCollectionRequest
	if err := decodeStrictJSON(body, &request); err != nil {
		writeStrictDecodeError(w, r, err)
		return
	}
	if request.Name == nil {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", "缺少 name",
			map[string]any{"field": "name"})
		return
	}
	name, err := store.ValidateCollectionName(*request.Name)
	if err != nil {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request",
			"name 必须为 1 到 100 个字符", map[string]any{"field": "name"})
		return
	}
	sortOrder := int64(0)
	if request.SortOrder != nil {
		sortOrder = *request.SortOrder
	}
	collectionID, err := newShelfID()
	if err != nil {
		h.internalError(w, r, "生成收藏 ID 失败", err)
		return
	}
	item, err := h.store.CreateCollection(r.Context(), store.CreateCollectionParams{
		CollectionID: collectionID,
		Name:         name,
		Description:  request.Description,
		Icon:         request.Icon,
		Color:        request.Color,
		SortOrder:    sortOrder,
		Now:          h.now(),
	})
	if errors.Is(err, store.ErrCollectionInvalid) {
		writeCollectionValidationError(w, r, err)
		return
	}
	if err != nil {
		h.internalError(w, r, "创建收藏失败", err)
		return
	}
	writeLibraryData(w, http.StatusCreated, collectionDTOFrom(item))
}

func (h *LibraryHandlers) handleCollectionItem(w http.ResponseWriter, r *http.Request) {
	suffix := strings.TrimPrefix(r.URL.Path, "/api/v1/collections/")
	parts := strings.Split(suffix, "/")
	if len(parts) == 0 || parts[0] == "" {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书架不存在", nil)
		return
	}
	collectionID := parts[0]
	switch {
	case len(parts) == 1:
		switch r.Method {
		case http.MethodGet:
			h.getCollection(w, r, collectionID)
		case http.MethodPatch:
			h.mutation(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				h.updateCollection(w, r, collectionID)
			})).ServeHTTP(w, r)
		case http.MethodDelete:
			h.mutation(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				h.deleteCollection(w, r, collectionID)
			})).ServeHTTP(w, r)
		default:
			w.Header().Set("Allow", "GET, PATCH, DELETE")
			writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
		}
	case len(parts) == 2 && parts[1] == "books":
		if r.Method != http.MethodPut {
			w.Header().Set("Allow", "PUT")
			writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
			return
		}
		h.mutation(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h.putCollectionBooks(w, r, collectionID)
		})).ServeHTTP(w, r)
	default:
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书架不存在", nil)
	}
}

func (h *LibraryHandlers) getCollection(w http.ResponseWriter, r *http.Request, collectionID string) {
	item, err := h.store.GetCollection(r.Context(), collectionID)
	if errors.Is(err, store.ErrCollectionNotFound) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书架不存在", nil)
		return
	}
	if err != nil {
		h.internalError(w, r, "读取收藏失败", err)
		return
	}
	writeLibraryData(w, http.StatusOK, collectionDTOFrom(item))
}

// updateCollectionRequest 使用 RawMessage 区分三种状态：
//
//	字段缺失 → nil（不修改）；字段为 null → 清除；字段为字符串 → 写入。
//
// 直接使用 **string 时 encoding/json 会把 null 与缺失都置为 nil，无法清除。
type updateCollectionRequest struct {
	Name        *string         `json:"name"`
	Description json.RawMessage `json:"description"`
	Icon        json.RawMessage `json:"icon"`
	Color       json.RawMessage `json:"color"`
	SortOrder   *int64          `json:"sortOrder"`
}

// parseNullableCollectionText 解析 PATCH 的可清除文本字段。
func parseNullableCollectionText(raw json.RawMessage, field string) (**string, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	if string(raw) == "null" {
		var cleared *string
		return &cleared, nil
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, fmt.Errorf("%s 必须是字符串或 null", field)
	}
	parsed := &value
	return &parsed, nil
}

func (h *LibraryHandlers) updateCollection(w http.ResponseWriter, r *http.Request, collectionID string) {
	body, ok := h.readShelfJSON(w, r)
	if !ok {
		return
	}
	var request updateCollectionRequest
	if err := decodeStrictJSON(body, &request); err != nil {
		writeStrictDecodeError(w, r, err)
		return
	}
	description, err := parseNullableCollectionText(request.Description, "description")
	if err != nil {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", err.Error(),
			map[string]any{"field": "description", "reason": "invalid_type"})
		return
	}
	icon, err := parseNullableCollectionText(request.Icon, "icon")
	if err != nil {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", err.Error(),
			map[string]any{"field": "icon", "reason": "invalid_type"})
		return
	}
	color, err := parseNullableCollectionText(request.Color, "color")
	if err != nil {
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", err.Error(),
			map[string]any{"field": "color", "reason": "invalid_type"})
		return
	}
	params := store.UpdateCollectionParams{
		CollectionID: collectionID,
		Name:         request.Name,
		Description:  description,
		Icon:         icon,
		Color:        color,
		SortOrder:    request.SortOrder,
		Now:          h.now(),
	}
	item, err := h.store.UpdateCollection(r.Context(), params)
	if errors.Is(err, store.ErrCollectionNotFound) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书架不存在", nil)
		return
	}
	if errors.Is(err, store.ErrCollectionInvalid) {
		writeCollectionValidationError(w, r, err)
		return
	}
	if err != nil {
		h.internalError(w, r, "更新收藏失败", err)
		return
	}
	writeLibraryData(w, http.StatusOK, collectionDTOFrom(item))
}

func (h *LibraryHandlers) deleteCollection(w http.ResponseWriter, r *http.Request, collectionID string) {
	err := h.store.DeleteCollection(r.Context(), collectionID)
	if errors.Is(err, store.ErrCollectionNotFound) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书架不存在", nil)
		return
	}
	if err != nil {
		h.internalError(w, r, "删除收藏失败", err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

type putCollectionBooksRequest struct {
	Add    []string `json:"add"`
	Remove []string `json:"remove"`
	Order  []string `json:"order"`
}

func (h *LibraryHandlers) putCollectionBooks(w http.ResponseWriter, r *http.Request, collectionID string) {
	body, ok := h.readShelfJSON(w, r)
	if !ok {
		return
	}
	var request putCollectionBooksRequest
	if err := decodeStrictJSON(body, &request); err != nil {
		writeStrictDecodeError(w, r, err)
		return
	}
	ids, err := h.store.UpdateCollectionBooks(r.Context(), collectionID, store.CollectionBooksParams{
		Add: request.Add, Remove: request.Remove, Order: request.Order, Now: h.now(),
	})
	if errors.Is(err, store.ErrCollectionNotFound) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书架不存在", nil)
		return
	}
	if errors.Is(err, store.ErrBookNotFound) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
		return
	}
	if err != nil {
		h.internalError(w, r, "更新收藏书籍失败", err)
		return
	}
	writeLibraryData(w, http.StatusOK, collectionBooksDTO{CollectionID: collectionID, BookIDs: ids})
}

func (h *LibraryHandlers) handleBookCollections(w http.ResponseWriter, r *http.Request) {
	bookID := r.PathValue("bookId")
	if !validReaderID(bookID) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
		return
	}
	switch r.Method {
	case http.MethodGet:
		h.getBookCollections(w, r, bookID)
	case http.MethodPut:
		h.mutation(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h.putBookCollections(w, r, bookID)
		})).ServeHTTP(w, r)
	default:
		w.Header().Set("Allow", "GET, PUT")
		writeLibraryError(w, r, http.StatusMethodNotAllowed, "invalid_request", "请求方法不支持", nil)
	}
}

func (h *LibraryHandlers) getBookCollections(w http.ResponseWriter, r *http.Request, bookID string) {
	items, err := h.store.BookCollections(r.Context(), bookID)
	if errors.Is(err, store.ErrBookNotFound) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
		return
	}
	if err != nil {
		h.internalError(w, r, "读取书籍收藏失败", err)
		return
	}
	writeLibraryData(w, http.StatusOK, bookCollectionsDTOFrom(bookID, items))
}

type putBookCollectionsRequest struct {
	CollectionIDs *[]string `json:"collectionIds"`
}

func (h *LibraryHandlers) putBookCollections(w http.ResponseWriter, r *http.Request, bookID string) {
	body, ok := h.readShelfJSON(w, r)
	if !ok {
		return
	}
	var request putBookCollectionsRequest
	if err := decodeStrictJSON(body, &request); err != nil {
		writeStrictDecodeError(w, r, err)
		return
	}
	if request.CollectionIDs == nil {
		// 缺字段时拒绝，避免把“未提供”误当成“清空全部收藏”。
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", "缺少 collectionIds",
			map[string]any{"field": "collectionIds"})
		return
	}
	items, err := h.store.ReplaceBookCollections(r.Context(), bookID, *request.CollectionIDs, h.now())
	if errors.Is(err, store.ErrBookNotFound) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书籍不存在", nil)
		return
	}
	if errors.Is(err, store.ErrCollectionNotFound) {
		writeLibraryError(w, r, http.StatusNotFound, "not_found", "书架不存在", nil)
		return
	}
	if err != nil {
		h.internalError(w, r, "更新书籍收藏失败", err)
		return
	}
	writeLibraryData(w, http.StatusOK, bookCollectionsDTOFrom(bookID, items))
}

func bookCollectionsDTOFrom(bookID string, items []store.Collection) bookCollectionsDTO {
	dtos := make([]collectionDTO, 0, len(items))
	for _, item := range items {
		dtos = append(dtos, collectionDTOFrom(item))
	}
	return bookCollectionsDTO{BookID: bookID, Collections: dtos}
}

// rejectUnknownQuery 让只读聚合端点拒绝未声明参数，避免前端把拼写错误当成功。
func rejectUnknownQuery(w http.ResponseWriter, r *http.Request) bool {
	for key := range r.URL.Query() {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "不支持的查询参数",
			map[string]any{"field": key})
		return false
	}
	return true
}

// ---------- 辅助 ----------

func newShelfID() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

func (h *LibraryHandlers) readShelfJSON(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeLibraryError(w, r, http.StatusUnsupportedMediaType, "unsupported_media_type", "仅支持 application/json", nil)
		return nil, false
	}
	if r.ContentLength > maxShelfBodyBytes {
		writeLibraryError(w, r, http.StatusRequestEntityTooLarge, "payload_too_large", "请求体超过 64 KiB", nil)
		return nil, false
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxShelfBodyBytes+1))
	if err != nil {
		writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "读取请求体失败", nil)
		return nil, false
	}
	if int64(len(body)) > maxShelfBodyBytes {
		writeLibraryError(w, r, http.StatusRequestEntityTooLarge, "payload_too_large", "请求体超过 64 KiB", nil)
		return nil, false
	}
	return body, true
}

// writeStrictDecodeError 区分 JSON 语法（400）与语义/类型（422）。
func writeStrictDecodeError(w http.ResponseWriter, r *http.Request, err error) {
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) {
		field := typeErr.Field
		if field == "" {
			field = "body"
		}
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request",
			"字段类型不正确", map[string]any{"field": field, "reason": "invalid_type"})
		return
	}
	const unknownFieldPrefix = "json: unknown field "
	if strings.HasPrefix(err.Error(), unknownFieldPrefix) {
		field := strings.Trim(strings.TrimPrefix(err.Error(), unknownFieldPrefix), `"`)
		if field == "" {
			field = "body"
		}
		writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request",
			"请求包含未知字段", map[string]any{"field": field, "reason": "unknown_field"})
		return
	}
	writeLibraryError(w, r, http.StatusBadRequest, "invalid_request", "请求体不是合法的 JSON", nil)
}

func writeCollectionValidationError(w http.ResponseWriter, r *http.Request, err error) {
	writeLibraryError(w, r, http.StatusUnprocessableEntity, "invalid_request", "书架字段无效", nil)
}

func isValidSeriesName(name string) bool {
	return name != "" && utf8.RuneCountInString(name) <= 200 && !strings.ContainsRune(name, 0)
}
