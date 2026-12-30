package httpapi

import (
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

var escapedPathSeparator = regexp.MustCompile(`(?i)%(25)*(2f|5c)`)

func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		writeJSON(w, http.StatusMethodNotAllowed, errorEnvelope{Error: errorPayload{
			Code:      "invalid_request",
			Message:   "请求方法不支持",
			RequestID: requestIDFromRequest(r),
			Details:   struct{}{},
		}})
		return
	}

	if isKnownClientPath(r.URL.EscapedPath()) {
		s.serveIndex(w, r, http.StatusOK)
		return
	}

	urlPath := path.Clean(r.URL.Path)
	if !strings.HasPrefix(urlPath, "/") {
		urlPath = "/" + urlPath
	}
	if s.serveStaticFile(w, r, urlPath) {
		return
	}

	if urlPath == "/assets" || strings.HasPrefix(urlPath, "/assets/") || path.Ext(urlPath) != "" {
		s.staticNotFound(w, r)
		return
	}

	// 未知客户端路径：返回 index.html 但保持 404，由前端渲染 404 页面。
	s.serveIndex(w, r, http.StatusNotFound)
}

// 固定路由段按原始路径匹配，与 Web 路由和登录回跳的约定一致。
func isKnownClientPath(escaped string) bool {
	if !strings.HasPrefix(escaped, "/") || strings.HasPrefix(escaped, "//") {
		return false
	}
	escaped = strings.TrimRight(escaped, "/")
	switch escaped {
	case "", "/library", "/novels", "/excerpts", "/settings", "/settings/metadata-sources":
		return true
	}

	parts := strings.Split(escaped, "/")
	if len(parts) < 3 || !isClientPathID(parts[2]) {
		return false
	}
	switch parts[1] {
	case "books":
		return len(parts) == 3 || (len(parts) == 4 && parts[3] == "preview")
	case "novels":
		return len(parts) == 3 || (len(parts) == 4 && parts[3] == "read")
	case "read":
		return len(parts) == 3
	default:
		return false
	}
}

func isClientPathID(segment string) bool {
	id, err := url.PathUnescape(segment)
	if err != nil || id == "" || id == "." || id == ".." || !utf8.ValidString(id) ||
		strings.ContainsAny(id, "/\\") || escapedPathSeparator.MatchString(id) {
		return false
	}
	for _, ch := range id {
		if ch <= 0x1f || ch == 0x7f {
			return false
		}
	}
	return true
}

func (s *Server) serveStaticFile(w http.ResponseWriter, r *http.Request, urlPath string) bool {
	relative := strings.TrimPrefix(urlPath, "/")
	if relative == "" {
		return false
	}

	root, err := os.OpenRoot(s.webDir)
	if err != nil {
		return false
	}
	defer root.Close()

	file, err := root.Open(filepath.FromSlash(relative))
	if err != nil {
		return false
	}
	defer file.Close()

	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	if info.Size() == 0 && urlPath == "/index.html" {
		return false
	}

	switch {
	case strings.HasSuffix(urlPath, ".webmanifest"):
		w.Header().Set("Content-Type", "application/manifest+json")
	case strings.HasSuffix(urlPath, ".js"):
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	}
	if urlPath == "/sw.js" {
		w.Header().Set("Service-Worker-Allowed", "/")
	}
	w.Header().Set("Cache-Control", staticCacheControl(urlPath))

	http.ServeContent(w, r, info.Name(), info.ModTime(), file)
	return true
}

func (s *Server) serveIndex(w http.ResponseWriter, r *http.Request, status int) {
	root, err := os.OpenRoot(s.webDir)
	if err != nil {
		s.staticNotFound(w, r)
		return
	}
	defer root.Close()

	file, err := root.Open("index.html")
	if err != nil {
		s.staticNotFound(w, r)
		return
	}
	defer file.Close()

	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		s.staticNotFound(w, r)
		return
	}

	cacheControl := "no-cache"
	if status != http.StatusOK {
		cacheControl = "no-store"
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	w.WriteHeader(status)
	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, file)
	}
}

func (s *Server) staticNotFound(w http.ResponseWriter, r *http.Request) {
	const body = "404 page not found\n"
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(http.StatusNotFound)
	if r.Method != http.MethodHead {
		_, _ = io.WriteString(w, body)
	}
}

func staticCacheControl(urlPath string) string {
	base := strings.ToLower(path.Base(urlPath))
	if urlPath == "/sw.js" ||
		urlPath == "/manifest.webmanifest" ||
		urlPath == "/index.html" ||
		strings.HasPrefix(urlPath, "/icons/") ||
		strings.HasPrefix(base, "favicon") ||
		strings.HasPrefix(base, "apple-touch") {
		return "no-cache"
	}
	if strings.HasPrefix(urlPath, "/assets/") {
		return "public, max-age=31536000, immutable"
	}
	return "no-cache"
}
