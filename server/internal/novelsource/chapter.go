package novelsource

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"golang.org/x/net/html"
)

type Chapter struct{ Title, Text, NextURL string }

func chapterNode(doc page, site string) *html.Node {
	siteNames := map[string][]string{
		"ixdzs8":   {"chapter-content", "page-content", "article-content"},
		"69shuba":  {"txtnav", "txt-content"},
		"piaotia":  {"content", "chaptercontent"},
		"qidian":   {"read-content", "chapter-content", "read-content-wrapper"},
		"fanqie":   {"muye-reader-content"},
		"qimao":    {"chapter-detail-article"},
		"zongheng": {"content", "contentbox", "read-content"},
	}
	for _, n := range doc.nodes {
		if has(n, siteNames[site]...) {
			return n
		}
	}
	for _, n := range doc.nodes {
		if n.Data == "article" || has(n, "content", "chapter-content", "chapterContent", "articlecontent", "chaptercontent") {
			return n
		}
	}
	// 有些飘天页面的正文直接位于表格单元格或 body。只接受有明确
	// 标题、连续换行和章节导航的文本块，不把整页导航作为正文。
	if site == "piaotia" {
		return legacyChapter(doc)
	}
	return nil
}

func legacyChapter(doc page) *html.Node {
	parents := map[*html.Node]int{}
	var best *html.Node
	hasNavigation := false
	for _, n := range doc.nodes {
		if n.Data == "a" && (text(n) == "下一章" || text(n) == "上一章" || text(n) == "返回目录") {
			hasNavigation = true
		}
		if n.Data != "br" || n.Parent == nil {
			continue
		}
		parents[n.Parent]++
		if parents[n.Parent] >= 2 && (best == nil || parents[n.Parent] > parents[best]) {
			best = n.Parent
		}
	}
	if !hasNavigation || best == nil || first(doc.field("h1"), doc.field("h2"), doc.field("title")) == "" {
		return nil
	}
	body := &html.Node{Type: html.ElementNode, Data: "div"}
	for child := best.FirstChild; child != nil; child = child.NextSibling {
		if child.Type == html.TextNode || child.Type == html.ElementNode && child.Data == "br" {
			body.AppendChild(&html.Node{Type: child.Type, Data: child.Data})
		}
	}
	return body
}

var noise = regexp.MustCompile(`^(?:上一页|下一页|上一章|下一章|返回目录|章节目录|加入书签|投推荐票|本章完|更多精彩内容|请收藏本站.*|请记住本站.*|手机用户请浏览.*|天才一秒记住本站.*|本章未完.*下一页.*|\(本章完\)|（本章完）)$`)

func paragraphs(root *html.Node, title string) (string, error) {
	var line, body strings.Builder
	var problem error
	flush := func() {
		s := strings.Join(strings.Fields(line.String()), " ")
		line.Reset()
		if s == "" || noise.MatchString(s) || (s == title && body.Len() == 0) {
			return
		}
		if (len(s) < 160 || body.Len() == 0) && (denied.MatchString(s) || verify.MatchString(s)) {
			if verify.MatchString(s) {
				problem = ErrVerification
			} else {
				problem = ErrRestricted
			}
			return
		}
		if body.Len() > 0 {
			body.WriteByte('\n')
		}
		body.WriteString(s)
	}
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if problem != nil {
			return
		}
		if n.Type == html.TextNode {
			if body.Len()+line.Len()+len(n.Data) > maxText {
				problem = ErrInvalid
				return
			}
			line.WriteString(n.Data)
			return
		}
		if n.Type != html.ElementNode || hidden(n) || has(n, "chapter-tips", "chapter-info", "author", "txtinfo", "read-page", "bottem", "bottom", "page-link", "navigation", "prev", "next", "adsbox", "bookname", "chapter-title", "chapter-bar") {
			return
		}
		block := false
		switch n.Data {
		case "nav", "header", "h1", "h2", "h3", "h4", "h5", "h6", "img", "figure", "figcaption", "audio", "video":
			return
		case "a":
			if noise.MatchString(text(n)) {
				return
			}
		case "br":
			flush()
			return
		case "div", "section", "p", "article", "li", "blockquote", "tr", "hr":
			block = true
			flush()
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
		if block {
			flush()
		}
	}
	walk(root)
	flush()
	if problem != nil {
		return "", problem
	}
	if corrupt(body.String()) {
		return "", ErrEncoding
	}
	return body.String(), nil
}

var partPattern = regexp.MustCompile(`^(.*?)(?:_([0-9]{1,3}))?(\.html?)$`)

func nextPage(site, baseURL string, doc page) string {
	base, _ := url.Parse(baseURL)
	m := partPattern.FindStringSubmatch(base.Path)
	if m == nil {
		return ""
	}
	for _, n := range doc.nodes {
		if n.Data != "a" || text(n) != "下一页" {
			continue
		}
		next := resolve(baseURL, attr(n, "href"))
		if next == baseURL || !SameBook(site, baseURL, next) {
			continue
		}
		dest, _ := url.Parse(next)
		part := partPattern.FindStringSubmatch(dest.Path)
		if part != nil && part[1] == m[1] && part[2] != "" && part[3] == m[3] {
			from, _ := strconv.Atoi(m[2])
			to, _ := strconv.Atoi(part[2])
			if to == max(1, from)+1 {
				return next
			}
		}
	}
	return ""
}

func ParseChapter(site, baseURL string, body []byte, contentType string) (Chapter, error) {
	if !ValidateChapter(site, baseURL) {
		return Chapter{}, ErrInvalid
	}
	doc, err := parsePage(body, contentType)
	if err != nil {
		return Chapter{}, err
	}
	// 限制提示可能在试读正文之外，不能把前几段试读误作整章。
	for _, n := range doc.nodes {
		if n.Data == "body" && denied.MatchString(text(n)) {
			return Chapter{}, ErrRestricted
		}
	}
	node := chapterNode(doc, site)
	if node == nil {
		return Chapter{}, doc.problem()
	}
	title := first(doc.field("", "muye-reader-title", "chapter-title", "j_chapterName", "txtname"), doc.field("h1"), doc.field("h2"))
	if corrupt(title) {
		return Chapter{}, ErrEncoding
	}
	value, err := paragraphs(node, title)
	if err != nil {
		return Chapter{}, err
	}
	if value == "" {
		return Chapter{}, doc.problem()
	}
	return Chapter{Title: shorten(title, 256), Text: value, NextURL: nextPage(site, baseURL, doc)}, nil
}
