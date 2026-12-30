package novelsource

import (
	"net/url"
	"regexp"
	"strconv"

	"golang.org/x/net/html"
)

type Chapter struct{ Title, Text, NextURL string }

// 跳过嵌在广告和导航里的同名容器。按父子顺序缓存判断，避免重复扫描整条祖先链。
func chapterNodes(doc page) []*html.Node {
	excluded := make(map[*html.Node]bool)
	nodes := make([]*html.Node, 0, len(doc.nodes))
	for _, n := range doc.nodes {
		if excluded[n.Parent] || chapterDecoration(n) {
			excluded[n] = true
			continue
		}
		nodes = append(nodes, n)
	}
	return nodes
}

// 页面可能连续展示多章，不能将相邻章节错误关联到当前 URL。
func chapterCandidate(nodes []*html.Node, names ...string) (*html.Node, bool) {
	var root, first *html.Node
	for _, n := range nodes {
		if len(names) == 0 && n.Data != "article" || len(names) > 0 && !has(n, names...) {
			continue
		}
		if root == nil {
			root, first = n, n
			continue
		}
		parent := n.Parent
		for parent != nil && parent != root {
			parent = parent.Parent
		}
		if parent == nil {
			return nil, true
		}
		root = n
	}
	return first, first != nil
}

func chapterNode(doc page, site string) *html.Node {
	nodes := chapterNodes(doc)
	siteNames := map[string][]string{
		"ixdzs8":   {"chapter-content", "page-content", "article-content"},
		"69shuba":  {"txtnav", "txt-content"},
		"piaotia":  {"content", "chaptercontent"},
		"qidian":   {"read-content", "chapter-content", "read-content-wrapper"},
		"fanqie":   {"muye-reader-content"},
		"qimao":    {"chapter-detail-article"},
		"zongheng": {"content", "contentbox", "read-content"},
	}
	for _, names := range [][]string{siteNames[site], {"content", "chapter-content", "chapterContent", "articlecontent", "chaptercontent"}, nil} {
		if n, matched := chapterCandidate(nodes, names...); matched {
			return n
		}
	}
	// 有些飘天页面的正文直接位于表格单元格或 body。只接受有明确
	// 标题、连续换行和章节导航的文本块，不把整页导航作为正文。
	if site == "piaotia" {
		return legacyChapter(doc, nodes)
	}
	return nil
}

func legacyChapter(doc page, nodes []*html.Node) *html.Node {
	parents := map[*html.Node]int{}
	var best *html.Node
	hasNavigation := false
	for _, n := range doc.nodes {
		if n.Data == "a" && (text(n) == "下一章" || text(n) == "上一章" || text(n) == "返回目录") {
			hasNavigation = true
			break
		}
	}
	for _, n := range nodes {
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
	// 仅保留正文所在节点的直接文本和行内标记，不把相邻导航框加入正文。
	body := &html.Node{Type: html.ElementNode, Data: "div", Parent: best}
	for child := best.FirstChild; child != nil; {
		next := child.NextSibling
		if child.Type == html.TextNode || legacyInline(child) {
			best.RemoveChild(child)
			body.AppendChild(child)
		}
		child = next
	}
	return body
}

func legacyInline(n *html.Node) bool {
	if n.Type != html.ElementNode {
		return false
	}
	switch n.Data {
	case "br", "hr", "b", "i", "u", "em", "strong", "span", "font", "ruby", "sup", "sub", "small":
		return true
	}
	return false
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
	for p := node.Parent; p != nil; p = p.Parent {
		if restrictedStyle(p) {
			return Chapter{}, ErrRestricted
		}
	}
	title := first(doc.field("", "muye-reader-title", "chapter-title", "j_chapterName", "txtname"), doc.field("h1"), doc.field("h2"))
	if corrupt(title) {
		return Chapter{}, ErrEncoding
	}
	value, err := paragraphs(node)
	if err != nil {
		return Chapter{}, err
	}
	if value == "" {
		return Chapter{}, doc.problem()
	}
	return Chapter{Title: shorten(title, 256), Text: value, NextURL: nextPage(site, baseURL, doc)}, nil
}
