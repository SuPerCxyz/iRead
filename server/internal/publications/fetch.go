// Package publications 提取公开网页与静态目录，不执行网页脚本。
package publications

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"
	"io"
	"iread/server/internal/metadata"
	"iread/server/internal/store"
	"net/http"
	"net/url"
	"strings"
	"time"
)

var ErrSource = errors.New("来源不可访问或未找到可读内容，请检查地址和选择器")

type Fetcher func(context.Context, string, int64) ([]byte, *url.URL, error)

type imageOriginKey struct{}

func redirectPolicy(ctx context.Context, req *http.Request, via []*http.Request) error {
	if len(via) > 3 {
		return ErrSource
	}
	if base, ok := ctx.Value(imageOriginKey{}).(*url.URL); ok && (req.URL.Scheme != base.Scheme || !strings.EqualFold(req.URL.Host, base.Host)) {
		return ErrSource
	}
	return metadata.CheckURL(req.URL.String(), false)
}
func Fetch(ctx context.Context, raw string, maxSize int64) ([]byte, *url.URL, error) {
	if len(raw) > 4096 || metadata.CheckURL(raw, false) != nil {
		return nil, nil, ErrSource
	}
	client := metadata.NewSafeClient(false, 12*time.Second)
	tr := client.Transport.(*http.Transport)
	tr.Proxy = nil
	defer tr.CloseIdleConnections()
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		return redirectPolicy(ctx, req, via)
	}
	req, err := http.NewRequestWithContext(ctx, "GET", raw, nil)
	if err != nil {
		return nil, nil, ErrSource
	}
	req.Header.Set("User-Agent", "iRead/1.0 (personal reader)")
	res, err := client.Do(req)
	if err != nil {
		return nil, nil, ErrSource
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, nil, ErrSource
	}
	var body io.Reader = res.Body
	if strings.Contains(res.Header.Get("Content-Type"), "text/html") {
		body, err = charset.NewReader(body, res.Header.Get("Content-Type"))
		if err != nil {
			return nil, nil, ErrSource
		}
	}
	buf, err := io.ReadAll(io.LimitReader(body, maxSize+1))
	if err != nil || int64(len(buf)) > maxSize || len(buf) == 0 {
		return nil, nil, ErrSource
	}
	return buf, res.Request.URL, nil
}
func attr(n *html.Node, key string) string {
	for _, a := range n.Attr {
		if a.Key == key {
			return a.Val
		}
	}
	return ""
}
func match(n *html.Node, sel string) bool {
	if sel == "" {
		return false
	}
	switch sel[0] {
	case '#':
		return attr(n, "id") == sel[1:]
	case '.':
		for _, v := range strings.Fields(attr(n, "class")) {
			if v == sel[1:] {
				return true
			}
		}
		return false
	}
	return n.Data == sel
}
func find(root *html.Node, sel string) *html.Node {
	for _, s := range strings.Split(sel, ",") {
		for n := range root.Descendants() {
			if n.Type == html.ElementNode && match(n, strings.TrimSpace(s)) {
				return n
			}
		}
	}
	return nil
}
func textOf(n *html.Node) string {
	var b strings.Builder
	var walk func(*html.Node)
	walk = func(x *html.Node) {
		if x.Type == html.TextNode {
			b.WriteString(x.Data)
			return
		}
		switch x.Data {
		case "style", "script", "noscript", "iframe", "footer", "nav", "aside", "svg", "form", "template", "button":
			return
		case "br", "p", "div", "li", "pre", "tr", "h1", "h2", "h3", "h4", "section":
			b.WriteString("\n")
		case "td", "th":
			b.WriteString("\t")
		}
		for c := x.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
		switch x.Data {
		case "p", "div", "li", "pre", "h1", "h2", "h3":
			b.WriteString("\n")
		}
	}
	if n != nil {
		walk(n)
	}
	return strings.TrimSpace(b.String())
}
func link(base *url.URL, raw string) string {
	if raw == "" || strings.HasPrefix(raw, "#") || len(raw) > 4096 {
		return ""
	}
	u, e := base.Parse(raw)
	if e != nil || u.User != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	u.Fragment = ""
	return u.String()
}
func Parse(data []byte, base *url.URL, sel string, mode string) (string, []store.Part, error) {
	root, err := html.Parse(bytes.NewReader(data))
	if err != nil {
		return "", nil, ErrSource
	}
	title := textOf(find(root, "h1,title"))
	if sel == "" {
		switch mode {
		case "article", "comic-images":
			sel = "article,main,#content,body"
		case "docs":
			sel = ".sidebar,aside,nav,main,body"
		default:
			sel = "main,body"
		}
	}
	node := find(root, sel)
	if node == nil {
		return "", nil, ErrSource
	}
	if mode == "article" {
		body := articleMarkdown(node, base)
		if body == "" {
			return "", nil, ErrSource
		}
		return title, []store.Part{{URL: base.String(), Title: title, Body: body}}, nil
	}
	parts := []store.Part{}
	seen := map[string]bool{}
	for n := range node.Descendants() {
		if n.Type != html.ElementNode {
			continue
		}
		var raw, name string
		if mode == "comic-images" && n.Data == "img" {
			raw = attr(n, "data-src")
			if raw == "" {
				raw = attr(n, "src")
			}
		} else if mode != "comic-images" && n.Data == "a" {
			raw = attr(n, "href")
			name = textOf(n)
			if name == "" || len(name) > 1024 {
				continue
			}
		} else {
			continue
		}
		u := link(base, raw)
		if u == "" || seen[u] {
			continue
		}
		if mode == "docs" {
			parsed, _ := url.Parse(u)
			if parsed.Host != base.Host {
				continue
			}
		}
		seen[u] = true
		parts = append(parts, store.Part{URL: u, Title: name})
		if len(parts) >= 3000 {
			break
		}
	}
	if len(parts) == 0 {
		return "", nil, ErrSource
	}
	return title, parts, nil
}
func (fetch Fetcher) Text(ctx context.Context, raw, sel string) (store.Part, error) {
	data, base, err := fetch(ctx, raw, 3<<20)
	if err != nil {
		return store.Part{}, err
	}
	if strings.HasSuffix(strings.ToLower(base.Path), ".md") || strings.HasSuffix(strings.ToLower(base.Path), ".markdown") {
		return store.Part{Title: base.Path[strings.LastIndex(base.Path, "/")+1:], Body: string(data), URL: raw}, nil
	}
	_, parts, err := Parse(data, base, sel, "article")
	if err != nil {
		return store.Part{}, err
	}
	parts[0].URL = raw
	return parts[0], nil
}
func (fetch Fetcher) Directory(ctx context.Context, p store.Publication) (string, []store.Part, error) {
	if p.Kind == "article" || (p.Kind == "docs" && (strings.HasSuffix(p.URL, ".md") || strings.HasSuffix(p.URL, ".markdown"))) {
		c, err := fetch.Text(ctx, p.URL, p.BodySelector)
		return c.Title, []store.Part{c}, err
	}
	if u, err := url.Parse(p.URL); err == nil && u.Host == "github.com" && p.Kind == "docs" {
		pieces := strings.Split(strings.Trim(u.Path, "/"), "/")
		if len(pieces) == 2 {
			repo := pieces[0] + "/" + pieces[1]
			data, _, e := fetch(ctx, "https://api.github.com/repos/"+repo+"/git/trees/HEAD?recursive=1", 5<<20)
			if e != nil {
				return "", nil, e
			}
			var tree struct{ Tree []struct{ Path string } }
			if json.Unmarshal(data, &tree) != nil {
				return "", nil, ErrSource
			}
			var parts []store.Part
			for _, f := range tree.Tree {
				if strings.HasSuffix(strings.ToLower(f.Path), ".md") && len(parts) < 3000 {
					raw := url.URL{Scheme: "https", Host: "raw.githubusercontent.com", Path: "/" + repo + "/HEAD/" + f.Path}
					parts = append(parts, store.Part{Title: f.Path, URL: raw.String()})
				}
			}
			if len(parts) == 0 {
				return "", nil, ErrSource
			}
			return repo, parts, nil
		}
	}
	data, base, err := fetch(ctx, p.URL, 4<<20)
	if err != nil {
		return "", nil, err
	}
	return Parse(data, base, p.Selector, p.Kind)
}
