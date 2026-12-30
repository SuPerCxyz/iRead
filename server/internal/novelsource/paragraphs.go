package novelsource

import (
	"regexp"
	"strings"

	"golang.org/x/net/html"
)

// 只在链接上使用导航文字规则。“下一章”等词也可能是作者写下的独立一段。
var navigationLabel = regexp.MustCompile(`^(?:[‹«〈《<>»›》〉←→\s]*)(?:上一页|下一页|上一章|下一章|返回目录|章节目录|加入书签|投推荐票|更多精彩内容|目录|回到顶部|返回书页)(?:[‹«〈《<>»›》〉←→\s]*)$`)

func chapterDecoration(n *html.Node) bool {
	if hidden(n) || has(n, "chapter-tips", "chapter-info", "txtinfo", "read-page", "bottem", "bottom", "page-link", "navigation", "prev", "next", "adsbox", "bookname", "chapter-title", "chapter-bar",
		"reader-nav", "chapter-nav", "read-bar", "read-tools", "toolbar", "pager", "pagination", "related-books", "related-chapters", "book-recommendation", "recommend-list", "ad-container", "ad-wrapper", "ad-slot", "ad-banner", "ads-box", "chapter-ad", "chapter-ads", "reader-ad", "watermark", "water-mark", "share-tools") {
		return true
	}
	switch strings.ToLower(attr(n, "role")) {
	case "navigation", "advertisement", "toolbar":
		return true
	}
	switch n.Data {
	case "nav", "header", "h1", "img", "figure", "audio", "video", "dialog", "rt", "rp":
		return true
	case "a":
		rel := strings.Fields(strings.ToLower(attr(n, "rel")))
		for _, v := range rel {
			if v == "prev" || v == "next" || v == "sponsored" {
				return true
			}
		}
		return navigationLabel.MatchString(text(n))
	}
	return false
}

var maskedStyle = regexp.MustCompile(`(?:^|;)(?:(?:-webkit-|-moz-)?user-select:none|(?:-webkit-)?filter:[^;]*(?:blur|opacity)\(|(?:-webkit-)?clip-path:[^;]*(?:inset|circle|polygon|ellipse|path)\(|clip:rect\(|(?:color|-webkit-text-fill-color):transparent|font-size:0(?:px|em|rem|%)?(?:;|!|$))`)

func restrictedStyle(n *html.Node) bool {
	style := attr(n, "style")
	return style != "" && maskedStyle.MatchString(strings.Join(strings.Fields(strings.ToLower(style)), ""))
}

// 不在入库时猜测断句。保留原文缩进、行内空格和明确的空行，智能排版由阅读器处理。
type chapterWriter struct {
	body  strings.Builder
	line  strings.Builder
	empty int
}

func (w *chapterWriter) flush(explicit bool) error {
	line := strings.Trim(w.line.String(), "\n")
	w.line.Reset()
	value := strings.TrimSpace(line)
	if value == "" {
		if explicit && w.body.Len() > 0 {
			w.empty++
		}
		return nil
	}
	if len(value) < 160 || w.body.Len() == 0 {
		if verify.MatchString(value) {
			return ErrVerification
		}
		if denied.MatchString(value) {
			return ErrRestricted
		}
	}
	if w.body.Len() > 0 {
		if w.body.Len()+w.empty+1+len(line) > maxText {
			return ErrInvalid
		}
		w.body.WriteString(strings.Repeat("\n", w.empty+1))
	}
	w.empty = 0
	w.body.WriteString(line)
	return nil
}

func (w *chapterWriter) visit(n *html.Node) error {
	if n.Type == html.TextNode {
		if w.body.Len()+w.line.Len()+len(n.Data) > maxText {
			return ErrInvalid
		}
		if strings.TrimSpace(n.Data) == "" && strings.ContainsAny(n.Data, "\r\n") {
			return nil
		}
		w.line.WriteString(n.Data)
		return nil
	}
	if n.Type != html.ElementNode || chapterDecoration(n) {
		return nil
	}
	if restrictedStyle(n) {
		return ErrRestricted
	}
	block := false
	switch n.Data {
	case "br":
		return w.flush(true)
	case "hr":
		if err := w.flush(false); err != nil {
			return err
		}
		w.line.WriteString("***")
		return w.flush(false)
	case "div", "section", "p", "article", "li", "blockquote", "tr", "pre", "h1", "h2", "h3", "h4", "h5", "h6", "dt", "dd", "address":
		block = true
		if err := w.flush(false); err != nil {
			return err
		}
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if err := w.visit(c); err != nil {
			return err
		}
	}
	if block {
		empty := n.Data == "p" && (n.FirstChild == nil || n.FirstChild == n.LastChild && n.FirstChild.Type == html.TextNode && strings.TrimSpace(n.FirstChild.Data) == "")
		return w.flush(empty)
	}
	return nil
}

func paragraphs(root *html.Node) (string, error) {
	var w chapterWriter
	if err := w.visit(root); err != nil {
		return "", err
	}
	if err := w.flush(false); err != nil {
		return "", err
	}
	value := w.body.String()
	if strings.Trim(value, "*\n \t\r") == "" {
		return "", nil
	}
	if corrupt(value) {
		return "", ErrEncoding
	}
	return value, nil
}
