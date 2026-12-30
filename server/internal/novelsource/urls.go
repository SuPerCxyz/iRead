// Package novelsource parses public novel pages. It performs no I/O and never
// evaluates scripts, follows redirects, or decodes protected fonts.
package novelsource

import (
	"errors"
	"net/url"
	"regexp"
	"strings"
)

var (
	ErrHomepage     = errors.New("请从站点首页进入具体作品，再复制作品或章节地址")
	ErrInvalid      = errors.New("无法识别作品地址或页面内容")
	ErrEncoding     = errors.New("正文编码异常或使用了专用字形，无法可靠显示")
	ErrVerification = errors.New("站点要求人工验证，请在原站处理")
	ErrRestricted   = errors.New("此内容需要登录、订阅或在原站阅读")
)

// Paths are intentionally anchored. The first group contains the work ID
// (including its directory on Piaotia), except for opaque chapter URLs.
type siteRule struct {
	host, chapterHost string
	book, chapter     *regexp.Regexp
}

func path(pattern string) *regexp.Regexp {
	return regexp.MustCompile("^" + strings.ReplaceAll(pattern, "N", "[0-9]{1,24}") + "$")
}

var sites = map[string]siteRule{
	"ixdzs8":   {"ixdzs8.com", "", path(`/read/(N)(?:/|/index\.html)?`), path(`/read/(N)/p?N(?:_N)?\.html`)},
	"69shuba":  {"www.69shuba.com", "", path(`/(?:book|txt)/(N)(?:/|\.html?|/index\.html)?`), path(`/txt/(N)/N(?:_N)?(?:\.html?)?`)},
	"piaotia":  {"www.piaotia.com", "", path(`/(?:html/(N/N)(?:/|/index\.html)?|bookinfo/(N/N)\.html)`), path(`/html/(N/N)/N(?:_N)?\.html`)},
	"qidian":   {"www.qidian.com", "read.qidian.com", path(`/book/(N)(?:/|/catalog/?)?`), path(`/chapter/(N)/N/?`)},
	"fanqie":   {"fanqienovel.com", "", path(`/page/(N)/?`), path(`/reader/N/?`)},
	"qimao":    {"www.qimao.com", "", path(`/shuku/(N)/?`), path(`/shuku/(N)-N/?`)},
	"zongheng": {"www.zongheng.com", "read.zongheng.com", path(`/(?:detail|showchapter)/(N)(?:\.html|/)?`), path(`/chapter/(N)/N\.html`)},
}

type address struct {
	site, raw, id string
	chapter       bool
}

func identify(raw string) (address, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "https" || u.User != nil || u.Host == "" || u.Opaque != "" || u.RawPath != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || len(raw) > 1024 {
		return address{}, ErrInvalid
	}
	u.Host = strings.ToLower(u.Host)
	for site, r := range sites {
		if u.Host != r.host && u.Host != r.chapterHost {
			continue
		}
		if u.Path == "" || u.Path == "/" || u.Path == "/index.html" {
			return address{site: site}, ErrHomepage
		}
		if u.Host == r.host {
			if m := r.book.FindStringSubmatch(u.Path); m != nil {
				id := strings.Join(m[1:], "")
				if site == "ixdzs8" || site == "qidian" || site == "qimao" {
					u.Path = strings.TrimSuffix(strings.TrimSuffix(u.Path, "index.html"), "/") + "/"
				}
				if site == "69shuba" && !strings.Contains(u.Path, ".") {
					u.Path = strings.TrimSuffix(u.Path, "/") + "/"
				}
				if site == "fanqie" || site == "zongheng" {
					u.Path = strings.TrimSuffix(u.Path, "/")
				}
				if site == "piaotia" && strings.HasPrefix(u.Path, "/html/") {
					u.Path = "/html/" + id + "/"
				}
				return address{site, u.String(), id, false}, nil
			}
		}
		if m := r.chapter.FindStringSubmatch(u.Path); m != nil {
			if site == "qidian" || site == "qimao" {
				u.Path = strings.TrimSuffix(u.Path, "/") + "/"
			}
			if site == "fanqie" {
				u.Path = strings.TrimSuffix(u.Path, "/")
			}
			return address{site, u.String(), strings.Join(m[1:], ""), true}, nil
		}
	}
	return address{}, ErrInvalid
}

func Normalize(raw string) (site, canonical string, err error) {
	a, err := identify(raw)
	return a.site, a.raw, err
}

func ValidateChapter(site, raw string) bool {
	a, err := identify(raw)
	return err == nil && a.site == site && a.chapter
}

// SameBook checks all work identifiers present in the URL. Fanqie uses
// opaque chapter IDs: the caller must still enforce catalog membership.
func SameBook(site, canonical, chapterURL string) bool {
	a, err := identify(canonical)
	b, other := identify(chapterURL)
	return err == nil && other == nil && b.chapter && a.site == site && b.site == site && (site == "fanqie" || a.id == b.id)
}

func CatalogURL(site, canonical string) string {
	a, err := identify(canonical)
	if err != nil || a.site != site || a.chapter {
		return ""
	}
	switch site {
	case "69shuba":
		if strings.HasPrefix(a.raw, "https://www.69shuba.com/book/") && !strings.HasSuffix(a.raw, "/") {
			return "https://www.69shuba.com/book/" + a.id + "/"
		}
	case "piaotia":
		if strings.Contains(a.raw, "/bookinfo/") {
			return "https://www.piaotia.com/html/" + a.id + "/"
		}
	case "zongheng":
		if strings.Contains(a.raw, "/detail/") {
			return "https://www.zongheng.com/showchapter/" + a.id + ".html"
		}
	}
	return ""
}

func BookURL(site, baseURL string, body []byte, contentType string) (string, error) {
	a, err := identify(baseURL)
	if err != nil || site != a.site {
		return "", ErrInvalid
	}
	if !a.chapter {
		return a.raw, nil
	}
	switch site {
	case "ixdzs8":
		return "https://ixdzs8.com/read/" + a.id + "/", nil
	case "69shuba":
		if !strings.HasSuffix(a.raw, ".htm") && !strings.HasSuffix(a.raw, ".html") {
			return "https://www.69shuba.com/book/" + a.id + "/", nil
		}
		return "https://www.69shuba.com/txt/" + a.id + ".htm", nil
	case "piaotia":
		return "https://www.piaotia.com/html/" + a.id + "/", nil
	case "qidian":
		return "https://www.qidian.com/book/" + a.id + "/", nil
	case "qimao":
		return "https://www.qimao.com/shuku/" + a.id + "/", nil
	case "zongheng":
		return "https://www.zongheng.com/detail/" + a.id, nil
	}
	doc, err := parsePage(body, contentType)
	if err != nil {
		return "", err
	}
	var parent string
	for _, node := range doc.nodes {
		if node.Data != "a" {
			continue
		}
		b, e := identify(resolve(baseURL, attr(node, "href")))
		if e != nil || b.chapter || b.site != site {
			continue
		}
		if parent != "" && parent != b.raw {
			return "", ErrInvalid
		}
		parent = b.raw
	}
	if parent == "" {
		return "", ErrInvalid
	}
	return parent, nil
}

func resolve(base, href string) string {
	if href == "" || len(href) > 1024 || strings.ContainsAny(href, "\\\r\n\t") {
		return ""
	}
	b, err := url.Parse(base)
	if err != nil {
		return ""
	}
	u, err := b.Parse(href)
	if err != nil || u.User != nil || u.RawPath != "" {
		return ""
	}
	// Discard tracking data. It is never used for fetching or persistence.
	u.Fragment = ""
	u.RawFragment = ""
	u.RawQuery = ""
	u.ForceQuery = false
	return u.String()
}
