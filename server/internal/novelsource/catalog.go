package novelsource

import (
	"regexp"
	"slices"
	"strconv"
	"strings"

	"golang.org/x/net/html"
)

type Catalog struct {
	Title, Author, Summary string
	Chapters               []Entry
	Partial                bool
}
type Entry struct {
	Title, URL string
	Locked     bool
}

var authorLabel = regexp.MustCompile(`^\s*(?:作者|作\s*者|作家)\s*[：:]?\s*`)
var titleSuffix = regexp.MustCompile(`\s*(?:最新章节(?:列表)?|章节目录|全文阅读|免费阅读|目录|[＿_|】-]).*$`)
var volumePrefix = regexp.MustCompile(`^(?:正文|作品相关|最新章节|全部章节|开始阅读|立即阅读|点击阅读|去阅读|继续阅读|首章试读|阅读更多|免费阅读|上一章|下一章|首页|末页|返回目录)$`)

func metadata(doc page, site string) Catalog {
	m := doc.metadata
	title := first(m["og:novel:book_name"], m["og:book_name"], doc.field("", "bookname", "book-name", "book-info--title", "info-name"))
	if title == "" && site == "qimao" {
		for _, n := range doc.nodes {
			if has(n, "title") && ancestor(n, "book-detail-info") {
				for c := n.FirstChild; c != nil; c = c.NextSibling {
					if c.Type == html.TextNode {
						title = strings.TrimSpace(c.Data)
					} else {
						title = text(c)
					}
					if title != "" {
						break
					}
				}
				break
			}
		}
	}
	if title == "" {
		for _, candidate := range []string{doc.field("h1"), m["og:title"], doc.field("title")} {
			title = strings.TrimSpace(titleSuffix.ReplaceAllString(candidate, ""))
			if title != "" {
				break
			}
		}
	}
	author := first(m["og:novel:author"], m["author"], doc.field("", "author-name-text", "author-name", "author-info--name"), doc.field("", "author"))
	if author == "" {
		for _, n := range doc.nodes {
			if n.Data == "a" && ancestor(n, "bmeta", "book-meta") || n.Data == "p" && ancestor(n, "info") && authorLabel.MatchString(text(n)) {
				author = text(n)
				break
			}
		}
	}
	author = authorLabel.ReplaceAllString(author, "")
	introduction := first(m["og:description"], doc.field("", "page-abstract-content", "intro", "description", "book-intro", "intro-info", "summary", "pintro"), m["description"])
	if corrupt(author) {
		author = ""
	}
	if corrupt(introduction) {
		introduction = ""
	}
	return Catalog{Title: shorten(strings.TrimSpace(title), 256), Author: shorten(author, 128), Summary: shorten(introduction, 4096), Chapters: []Entry{}}
}

type candidates struct {
	rows []Entry
	seen map[string]bool
}

func (c *candidates) add(e Entry) error {
	if c.seen[e.URL] {
		return nil
	}
	if len(c.rows) >= maxEntries {
		return ErrInvalid
	}
	if corrupt(e.Title) {
		return ErrEncoding
	}
	if c.seen == nil {
		c.seen = map[string]bool{}
	}
	c.rows = append(c.rows, e)
	c.seen[e.URL] = true
	return nil
}

func locked(n *html.Node) bool {
	if has(n, "vip", "locked", "lock", "chapter-item-lock", "icon-lock", "book-info--chapter-name-vip", "iconfont-lock") {
		return true
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if c.Type == html.ElementNode && locked(c) {
			return true
		}
	}
	return false
}

func hasChapterLink(n *html.Node) bool {
	if n.Data == "a" && attr(n, "href") != "" {
		return true
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if c.Type == html.ElementNode && !hidden(c) && hasChapterLink(c) {
			return true
		}
	}
	return false
}

// 爱下的首末章、最近更新和多列目录混排，p 后的数字才是站内顺序。
func orderReadLinks(c *Catalog) {
	order := make(map[string]int, len(c.Chapters))
	for _, e := range c.Chapters {
		slug := e.URL[strings.LastIndexByte(e.URL, '/')+1:]
		n, err := strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(slug, "p"), ".html"))
		if err != nil || !strings.HasPrefix(slug, "p") || n < 1 {
			c.Partial = true
			return
		}
		order[e.URL] = n
	}
	slices.SortStableFunc(c.Chapters, func(a, b Entry) int { return order[a.URL] - order[b.URL] })
	for i, e := range c.Chapters {
		if order[e.URL] != i+1 {
			c.Partial = true
			return
		}
	}
}

// 69 书吧当前目录按更新倒序，只有首末地址能确认方向时才反转。
// 旧版带后缀的页面继续按文档顺序，避免将章节 ID 当成通用章号。
func orderShuba(rows []Entry) {
	if len(rows) < 2 {
		return
	}
	number := func(link string) int {
		n, _ := strconv.Atoi(link[strings.LastIndexByte(link, '/')+1:])
		return n
	}
	if start, end := number(rows[0].URL), number(rows[len(rows)-1].URL); end > 0 && start > end {
		slices.Reverse(rows)
	}
}

func ParseCatalog(site, baseURL string, body []byte, contentType string) (Catalog, error) {
	a, err := identify(baseURL)
	if err != nil || a.site != site || a.chapter {
		return Catalog{}, ErrInvalid
	}
	doc, err := parsePage(body, contentType)
	if err != nil {
		return Catalog{}, err
	}
	cat := metadata(doc, site)
	var ordered, updates candidates
	for _, n := range doc.nodes {
		// 番茄章节地址不含作品 ID，不能把推荐书或其他列表里的章节混入目录。
		if site == "fanqie" {
			if n.Data != "a" && !has(n, "chapter-item") {
				continue
			}
			if has(n, "chapter-item") && !hasChapterLink(n) {
				cat.Partial = true
			}
			if !ancestor(n, "chapter-item", "chapter-list", "chapter", "info-last") {
				continue
			}
		}
		if n.Data != "a" {
			continue
		}
		href := resolve(a.raw, attr(n, "href"))
		target, e := identify(href)
		if e != nil || target.site != site || (site != "fanqie" && target.id != a.id) || !target.chapter {
			continue
		}
		title := first(text(n), attr(n, "title"))
		if site == "ixdzs8" {
			title = strings.TrimSpace(strings.Trim(title, "〈〉"))
		}
		if title == "" || volumePrefix.MatchString(title) {
			continue
		}
		group := &ordered
		if ancestor(n, "latest", "newchapter", "latest-chapters", "info-last", "update-chapter-title", "book-info--chapter", "lastchapter", "book-info--chapter-name") {
			group = &updates
		}
		row := n
		if n.Parent.Data == "li" || n.Parent.Data == "dd" || has(n.Parent, "chapter-item") {
			row = n.Parent
		}
		if err := group.add(Entry{Title: shorten(title, 256), URL: target.raw, Locked: locked(row)}); err != nil {
			return Catalog{}, err
		}
	}
	cat.Chapters = ordered.rows
	if len(cat.Chapters) == 0 {
		cat.Chapters = updates.rows
		cat.Partial = true
	}
	if len(cat.Chapters) == 0 {
		if e := doc.problem(); e != ErrInvalid || cat.Title == "" {
			return Catalog{}, e
		}
		cat.Chapters = []Entry{}
	}
	if cat.Title == "" {
		return Catalog{}, ErrInvalid
	}
	if corrupt(cat.Title) {
		return Catalog{}, ErrEncoding
	}
	if site == "69shuba" {
		orderShuba(cat.Chapters)
		if strings.Contains(a.raw, "/book/") && !strings.HasSuffix(a.raw, "/") {
			cat.Partial = true
		}
	}
	if site == "ixdzs8" {
		orderReadLinks(&cat)
	}
	if len(cat.Chapters) == 1 || (site == "zongheng" && strings.Contains(a.raw, "/detail/")) {
		cat.Partial = true
	}
	return cat, nil
}
