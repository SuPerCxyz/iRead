package novelsource

import (
	"bytes"
	"io"
	"mime"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"
)

const (
	maxPage    = 8 << 20
	maxText    = 1 << 20
	maxEntries = 20000
)

type page struct {
	nodes    []*html.Node
	metadata map[string]string
}

func decode(body []byte, contentType string) ([]byte, error) {
	if len(body) == 0 || len(body) > maxPage {
		return nil, ErrInvalid
	}
	_, params, _ := mime.ParseMediaType(contentType)
	encoding := strings.ToLower(params["charset"])
	if encoding == "" {
		_, encoding, _ = charset.DetermineEncoding(body, contentType)
		if encoding == "windows-1252" {
			encoding = "utf-8"
			if !utf8.Valid(body) {
				encoding = "gb18030"
			}
		}
	}
	switch encoding {
	case "utf8", "utf-8", "us-ascii":
		if !utf8.Valid(body) {
			return nil, ErrEncoding
		}
		return bytes.TrimPrefix(body, []byte{0xef, 0xbb, 0xbf}), nil
	case "gbk", "gb2312", "gb_2312-80", "gb18030", "x-gbk":
		encoding = "gb18030"
	case "big5", "big5-hkscs":
	default:
		return nil, ErrEncoding
	}
	r, err := charset.NewReaderLabel(encoding, bytes.NewReader(body))
	if err != nil {
		return nil, ErrEncoding
	}
	out, err := io.ReadAll(io.LimitReader(r, maxPage+1))
	if err != nil || len(out) > maxPage {
		return nil, ErrEncoding
	}
	return out, nil
}

func attr(n *html.Node, name string) string {
	for _, a := range n.Attr {
		if a.Key == name {
			return strings.TrimSpace(a.Val)
		}
	}
	return ""
}

func has(n *html.Node, names ...string) bool {
	if n == nil {
		return false
	}
	id := attr(n, "id")
	class := strings.Fields(attr(n, "class"))
	for _, name := range names {
		if id == name {
			return true
		}
		for _, token := range class {
			if token == name {
				return true
			}
		}
	}
	return false
}

func ancestor(n *html.Node, names ...string) bool {
	for ; n != nil; n = n.Parent {
		if has(n, names...) {
			return true
		}
	}
	return false
}

var invisibleStyle = regexp.MustCompile(`(?:^|;)(?:display:none|visibility:(?:hidden|collapse)|opacity:0(?:\.0+)?|content-visibility:hidden)(?:!important)?(?:;|$)`)

func hidden(n *html.Node) bool {
	switch n.Data {
	case "script", "style", "noscript", "template", "iframe", "object", "embed", "svg", "canvas", "audio", "video", "footer", "aside", "form", "button", "input", "textarea", "select":
		return true
	}
	for _, a := range n.Attr {
		switch a.Key {
		case "hidden", "inert":
			return true
		case "aria-hidden":
			if strings.EqualFold(strings.TrimSpace(a.Val), "true") {
				return true
			}
		case "style":
			style := strings.Join(strings.Fields(strings.ToLower(a.Val)), "")
			if invisibleStyle.MatchString(style) {
				return true
			}
		}
	}
	return has(n, "ad", "ads", "adsbygoogle", "advert", "advertisement", "ad-box", "banner", "reader-footer", "book-recommend", "recommend", "recommendation", "related", "comment", "comments", "footer", "copyright", "reader-setting", "hidden")
}

func parsePage(body []byte, contentType string) (page, error) {
	raw, err := decode(body, contentType)
	if err != nil {
		return page{}, err
	}
	root, err := html.Parse(bytes.NewReader(raw))
	if err != nil {
		return page{}, ErrInvalid
	}
	doc := page{metadata: make(map[string]string)}
	var inspect func(*html.Node, int) error
	inspect = func(n *html.Node, depth int) error {
		if depth > 128 || len(doc.nodes) > 160000 {
			return ErrInvalid
		}
		if n.Type == html.ElementNode {
			if has(n, "captcha", "cf-chl-running", "cf-chl-block", "cf-challenge-running", "cf-chl-widget", "verify-page", "geetest_panel", "challenge-form") {
				return ErrVerification
			}
			if has(n, "paywall", "vip-cover", "pay-wall", "subscribe-mask", "vip-mask", "chapter-pay", "need-subscribe", "login-mask", "paywall-mask", "reader-paywall") {
				return ErrRestricted
			}
			if hidden(n) {
				return nil
			}
			doc.nodes = append(doc.nodes, n)
			if n.Data == "meta" {
				key := attr(n, "property")
				if key == "" {
					key = attr(n, "name")
				}
				if key != "" {
					doc.metadata[strings.ToLower(key)] = attr(n, "content")
				}
			}
			if n.Data == "title" {
				title := strings.ToLower(text(n))
				if verify.MatchString(title) {
					return ErrVerification
				}
				if denied.MatchString(title) {
					return ErrRestricted
				}
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			if err := inspect(c, depth+1); err != nil {
				return err
			}
		}
		return nil
	}
	if err = inspect(root, 0); err != nil {
		return page{}, err
	}
	return doc, nil
}

var verify = regexp.MustCompile(`(?i)人机验证|安全验证|验证您是人类|完成验证|验证码|访问验证|captcha|just a moment|checking your browser|verify (?:that )?you are (?:a )?human|security check`)
var denied = regexp.MustCompile(`(?i)(?:请)?登录后(继续|方可|即可|才可|可)?(免费)?(阅读|查看)|请先登录|需要登录|订阅本章|请先订阅|订阅后(方可|可|继续)?(阅读|查看)|购买本章|章节未购买|付费章节|本章为(vip|付费)|解锁本章|本章已锁定|下载.{0,10}(app|客户端).{0,6}(继续|查看|阅读)|该章节已屏蔽|无权访问|访问受限`)

// IsVerificationPage 复用页面编码、验证控件及提示识别，不把脚本中的关键字当成验证。
func IsVerificationPage(prefix []byte, contentType string) bool {
	doc, err := parsePage(prefix, contentType)
	if err != nil {
		return err == ErrVerification
	}
	// 评论区也可能放置验证组件，仅在错误页将其作为拒绝访问的依据。
	for _, node := range doc.nodes {
		if has(node, "cf-turnstile", "g-recaptcha", "h-captcha") {
			return true
		}
	}
	return doc.problem() == ErrVerification
}

func (doc page) problem() error {
	for _, n := range doc.nodes {
		if n.Data != "body" {
			continue
		}
		value := text(n)
		if verify.MatchString(value) {
			return ErrVerification
		}
		if denied.MatchString(value) {
			return ErrRestricted
		}
		if corrupt(value) {
			return ErrEncoding
		}
	}
	return ErrInvalid
}

func corrupt(value string) bool {
	return strings.ContainsAny(value, "\uFFFD\x00") || strings.IndexFunc(value, func(r rune) bool { return unicode.Is(unicode.Co, r) }) >= 0
}

func text(n *html.Node) string {
	if n == nil {
		return ""
	}
	var b strings.Builder
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.TextNode {
			b.WriteString(n.Data)
			return
		}
		if n.Type != html.ElementNode || hidden(n) {
			return
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(n)
	return strings.Join(strings.Fields(b.String()), " ")
}

func first(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.Join(strings.Fields(v), " ")
		}
	}
	return ""
}

func (doc page) field(tag string, classes ...string) string {
	for _, n := range doc.nodes {
		if (tag == "" || n.Data == tag) && (len(classes) == 0 || has(n, classes...)) {
			return text(n)
		}
	}
	return ""
}

func shorten(value string, limit int) string {
	for p := range value {
		if limit == 0 {
			return value[:p]
		}
		limit--
	}
	return value
}
