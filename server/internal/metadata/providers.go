package metadata

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

const (
	googleBooksBaseURL   = "https://www.googleapis.com/books/v1/volumes"
	openLibraryBaseURL   = "https://openlibrary.org"
	openLibraryCoverBase = "https://covers.openlibrary.org/b/id"
)

// GoogleBooksProvider 使用 Google Books Volumes API。免 key 有配额，429/5xx
// 只作为该 provider 的失败，由 Registry 聚合降级。
type GoogleBooksProvider struct {
	baseURL  string
	apiKey   string
	fetcher  *Fetcher
	priority int
}

// NewGoogleBooksProvider 构造内置 provider。
func NewGoogleBooksProvider(baseURL, apiKey string, fetcher *Fetcher, priority int) *GoogleBooksProvider {
	if strings.TrimSpace(baseURL) == "" {
		baseURL = googleBooksBaseURL
	}
	return &GoogleBooksProvider{
		baseURL:  strings.TrimRight(baseURL, "/"),
		apiKey:   strings.TrimSpace(apiKey),
		fetcher:  fetcher,
		priority: priority,
	}
}

// Name 返回稳定 provider 标识。
func (p *GoogleBooksProvider) Name() string { return "google" }

// Priority 返回配置顺序。
func (p *GoogleBooksProvider) Priority() int { return p.priority }

type googleBooksResponse struct {
	Items []struct {
		VolumeInfo struct {
			Title               string   `json:"title"`
			Subtitle            string   `json:"subtitle"`
			Authors             []string `json:"authors"`
			Publisher           string   `json:"publisher"`
			PublishedDate       string   `json:"publishedDate"`
			Language            string   `json:"language"`
			IndustryIdentifiers []struct {
				Type       string `json:"type"`
				Identifier string `json:"identifier"`
			} `json:"industryIdentifiers"`
			ImageLinks struct {
				Thumbnail      string `json:"thumbnail"`
				SmallThumbnail string `json:"smallThumbnail"`
			} `json:"imageLinks"`
		} `json:"volumeInfo"`
	} `json:"items"`
}

// Search 按 ISBN 优先、否则标题/作者检索。
func (p *GoogleBooksProvider) Search(ctx context.Context, query Query) ([]Candidate, error) {
	normalized := query.Normalized()
	q := ""
	switch {
	case normalized.ISBN != "":
		q = "isbn:" + normalized.ISBN
	case normalized.Title != "" && normalized.Author != "":
		q = "intitle:" + normalized.Title + "+inauthor:" + normalized.Author
	case normalized.Title != "":
		q = "intitle:" + normalized.Title
	default:
		return nil, ErrNoResult
	}
	values := url.Values{}
	values.Set("q", q)
	values.Set("maxResults", "5")
	if p.apiKey != "" {
		values.Set("key", p.apiKey)
	}
	payload, err := p.fetcher.GetJSON(ctx, p.baseURL+"?"+values.Encode(), FetchOptions{})
	if err != nil {
		return nil, err
	}
	return parseGoogleBooks(payload)
}

// ByISBN 使用 isbn: 查询并返回首个可用候选。
func (p *GoogleBooksProvider) ByISBN(ctx context.Context, isbn string) (*Candidate, error) {
	if normalizeISBN(isbn) == "" {
		return nil, ErrNoResult
	}
	candidates, err := p.Search(ctx, Query{ISBN: isbn})
	if err != nil {
		return nil, err
	}
	if len(candidates) == 0 {
		return nil, ErrNoResult
	}
	first := candidates[0]
	return &first, nil
}

func parseGoogleBooks(payload []byte) ([]Candidate, error) {
	var response googleBooksResponse
	if err := decodeStrictJSON(payload, &response); err != nil {
		return nil, fmt.Errorf("metadata: Google Books 响应无法解析: %w", err)
	}
	candidates := make([]Candidate, 0, len(response.Items))
	for _, item := range response.Items {
		info := item.VolumeInfo
		candidate := Candidate{
			Title:       info.Title,
			Subtitle:    info.Subtitle,
			Authors:     info.Authors,
			Publisher:   info.Publisher,
			PublishedAt: info.PublishedDate,
			Language:    info.Language,
		}
		for _, identifier := range info.IndustryIdentifiers {
			if identifier.Type == "ISBN_13" || identifier.Type == "ISBN_10" {
				candidate.Identifier = identifier.Identifier
				break
			}
		}
		if info.ImageLinks.Thumbnail != "" {
			candidate.CoverURL = strings.Replace(info.ImageLinks.Thumbnail, "http://", "https://", 1)
		} else if info.ImageLinks.SmallThumbnail != "" {
			candidate.CoverURL = strings.Replace(info.ImageLinks.SmallThumbnail, "http://", "https://", 1)
		}
		candidate.Source = "google"
		candidates = append(candidates, candidate.Normalized())
	}
	if len(candidates) == 0 {
		return nil, ErrNoResult
	}
	return candidates, nil
}

// OpenLibraryProvider 使用 Open Library 搜索/ISBN 接口，完全免 key。
type OpenLibraryProvider struct {
	baseURL  string
	fetcher  *Fetcher
	priority int
}

// NewOpenLibraryProvider 构造内置 provider。
func NewOpenLibraryProvider(baseURL string, fetcher *Fetcher, priority int) *OpenLibraryProvider {
	if strings.TrimSpace(baseURL) == "" {
		baseURL = openLibraryBaseURL
	}
	return &OpenLibraryProvider{baseURL: strings.TrimRight(baseURL, "/"), fetcher: fetcher, priority: priority}
}

// Name 返回稳定 provider 标识。
func (p *OpenLibraryProvider) Name() string { return "openlibrary" }

// Priority 返回配置顺序。
func (p *OpenLibraryProvider) Priority() int { return p.priority }

type openLibrarySearchResponse struct {
	Docs []struct {
		Title            string   `json:"title"`
		Subtitle         string   `json:"subtitle"`
		AuthorName       []string `json:"author_name"`
		Publisher        []string `json:"publisher"`
		FirstPublishYear *int     `json:"first_publish_year"`
		PublishDate      []string `json:"publish_date"`
		Language         []string `json:"language"`
		ISBN             []string `json:"isbn"`
		CoverID          *int64   `json:"cover_i"`
	} `json:"docs"`
}

// Search 检索 Open Library。
func (p *OpenLibraryProvider) Search(ctx context.Context, query Query) ([]Candidate, error) {
	normalized := query.Normalized()
	values := url.Values{}
	values.Set("limit", "5")
	switch {
	case normalized.ISBN != "":
		values.Set("isbn", normalized.ISBN)
	case normalized.Title != "":
		values.Set("title", normalized.Title)
	default:
		return nil, ErrNoResult
	}
	if normalized.Author != "" {
		values.Set("author", normalized.Author)
	}
	if normalized.ISBN == "" {
		values.Set("fields", "title,subtitle,author_name,publisher,first_publish_year,publish_date,language,isbn,cover_i")
	}
	payload, err := p.fetcher.GetJSON(ctx, p.baseURL+"/search.json?"+values.Encode(), FetchOptions{})
	if err != nil {
		return nil, err
	}
	return parseOpenLibrarySearch(payload)
}

// ByISBN 优先查询 edition 接口，失败时回退到 search.json。
func (p *OpenLibraryProvider) ByISBN(ctx context.Context, isbn string) (*Candidate, error) {
	normalized := normalizeISBN(isbn)
	if normalized == "" {
		return nil, ErrNoResult
	}
	payload, err := p.fetcher.GetJSON(ctx, p.baseURL+"/isbn/"+url.PathEscape(normalized)+".json", FetchOptions{})
	if err == nil {
		if candidate, parseErr := parseOpenLibraryEdition(payload); parseErr == nil && !candidate.Empty() {
			return candidate, nil
		}
	}
	candidates, searchErr := p.Search(ctx, Query{ISBN: normalized})
	if searchErr != nil {
		if err != nil {
			return nil, errors.Join(err, searchErr)
		}
		return nil, searchErr
	}
	if len(candidates) == 0 {
		return nil, ErrNoResult
	}
	first := candidates[0]
	return &first, nil
}

type openLibraryEdition struct {
	Title       string   `json:"title"`
	Subtitle    string   `json:"subtitle"`
	Publishers  []string `json:"publishers"`
	PublishDate string   `json:"publish_date"`
	Languages   []struct {
		Key string `json:"key"`
	} `json:"languages"`
	ISBN13      []string `json:"isbn_13"`
	ISBN10      []string `json:"isbn_10"`
	Covers      []int64  `json:"covers"`
	ByStatement string   `json:"by_statement"`
}

func parseOpenLibraryEdition(payload []byte) (*Candidate, error) {
	var edition openLibraryEdition
	if err := decodeStrictJSON(payload, &edition); err != nil {
		return nil, fmt.Errorf("metadata: Open Library edition 无法解析: %w", err)
	}
	candidate := Candidate{
		Title:       edition.Title,
		Subtitle:    edition.Subtitle,
		Publisher:   firstString(edition.Publishers),
		PublishedAt: edition.PublishDate,
	}
	if len(edition.ISBN13) > 0 {
		candidate.Identifier = edition.ISBN13[0]
	} else if len(edition.ISBN10) > 0 {
		candidate.Identifier = edition.ISBN10[0]
	}
	if len(edition.Languages) > 0 {
		candidate.Language = strings.TrimPrefix(edition.Languages[0].Key, "/languages/")
	}
	if len(edition.Covers) > 0 && edition.Covers[0] > 0 {
		candidate.CoverURL = fmt.Sprintf("%s/%d-L.jpg", openLibraryCoverBase, edition.Covers[0])
	}
	candidate.Source = "openlibrary"
	cleaned := candidate.Normalized()
	return &cleaned, nil
}

func parseOpenLibrarySearch(payload []byte) ([]Candidate, error) {
	var response openLibrarySearchResponse
	if err := decodeStrictJSON(payload, &response); err != nil {
		return nil, fmt.Errorf("metadata: Open Library 响应无法解析: %w", err)
	}
	candidates := make([]Candidate, 0, len(response.Docs))
	for _, doc := range response.Docs {
		candidate := Candidate{
			Title:       doc.Title,
			Subtitle:    doc.Subtitle,
			Authors:     doc.AuthorName,
			Publisher:   firstString(doc.Publisher),
			PublishedAt: "",
			Language:    firstString(doc.Language),
		}
		if doc.FirstPublishYear != nil && *doc.FirstPublishYear > 0 {
			candidate.PublishedAt = strconv.Itoa(*doc.FirstPublishYear)
		} else if len(doc.PublishDate) > 0 {
			candidate.PublishedAt = doc.PublishDate[0]
		}
		if len(doc.ISBN) > 0 {
			candidate.Identifier = doc.ISBN[0]
		}
		if doc.CoverID != nil && *doc.CoverID > 0 {
			candidate.CoverURL = fmt.Sprintf("%s/%d-L.jpg", openLibraryCoverBase, *doc.CoverID)
		}
		candidate.Source = "openlibrary"
		cleaned := candidate.Normalized()
		if cleaned.Empty() {
			continue
		}
		candidates = append(candidates, cleaned)
	}
	if len(candidates) == 0 {
		return nil, ErrNoResult
	}
	return candidates, nil
}

func firstString(values []string) string {
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
