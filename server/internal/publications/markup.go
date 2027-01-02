package publications

import (
	"bytes"
	"context"
	"fmt"
	_ "golang.org/x/image/webp"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"net/url"
	"strings"

	"github.com/yuin/goldmark/v2/extension"
	"github.com/yuin/goldmark/v2/parser"
	render "github.com/yuin/goldmark/v2/renderer/html"
	"golang.org/x/net/html"
)

// 剪藏保留可编辑的结构文本。忽略站点脚本、表单和嵌入式文档。
func articleMarkdown(node *html.Node, base *url.URL) string {
	var out strings.Builder
	var visit func(*html.Node)
	visit = func(n *html.Node) {
		if n.Type == html.TextNode {
			out.WriteString(n.Data)
			return
		}
		if n.Type != html.ElementNode {
			return
		}
		var before, after string
		switch n.Data {
		case "script", "noscript", "style", "nav", "aside", "form", "iframe", "template", "button", "footer", "svg", "video", "audio":
			return
		case "p", "div", "section", "figure", "figcaption":
			before = "\n\n"
			after = "\n\n"
		case "br":
			before = "  \n"
		case "li":
			before = "\n- "
		case "ul", "ol":
			before = "\n"
			after = "\n\n"
		case "blockquote":
			before = "\n\n> "
			after = "\n\n"
		case "code":
			before = "`"
			after = "`"
		case "pre":
			fence := "~~~~"
			raw := textOf(n)
			for strings.Contains(raw, fence) && len(fence) < 32 {
				fence += "~"
			}
			out.WriteString("\n\n" + fence + "\n" + raw + "\n" + fence + "\n\n")
			return
		case "table":
			out.WriteString("\n\n")
			header := true
			for row := range n.Descendants() {
				if row.Type != html.ElementNode || row.Data != "tr" {
					continue
				}
				count := 0
				for td := row.FirstChild; td != nil; td = td.NextSibling {
					if td.Data != "th" && td.Data != "td" {
						continue
					}
					out.WriteString("|" + strings.ReplaceAll(strings.Join(strings.Fields(textOf(td)), " "), "|", "\\|"))
					count++
				}
				if count == 0 {
					continue
				}
				out.WriteString("|\n")
				if header {
					out.WriteString(strings.Repeat("|---", count) + "|\n")
					header = false
				}
			}
			out.WriteString("\n")
			return
		case "strong", "b":
			before = "**"
			after = "**"
		case "h1", "h2", "h3", "h4", "h5", "h6":
			before = "\n\n" + strings.Repeat("#", int(n.Data[1]-'0')) + " "
			after = "\n\n"
		case "img":
			raw := attr(n, "data-src")
			if raw == "" {
				raw = attr(n, "src")
			}
			src := link(base, raw)
			alt := strings.ReplaceAll(attr(n, "alt"), "]", "")
			if src != "" {
				out.WriteString("\n\n![" + alt + "](<" + src + ">)\n\n")
			}
			return
		}
		out.WriteString(before)
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			visit(c)
		}
		out.WriteString(after)
	}
	visit(node)
	return strings.TrimSpace(out.String())
}

type embeddedImages struct {
	ctx      context.Context
	fetch    Fetcher
	total    int
	attempts int
	paths    map[string]string
	add      func(name, media string, body []byte)
}

func (images *embeddedImages) cache(base *url.URL, raw string) string {
	if base == nil || images.fetch == nil || images.ctx.Err() != nil {
		return ""
	}
	resolved := link(base, raw)
	u, err := url.Parse(resolved)
	if err != nil || resolved == "" || u.Host != base.Host || u.Scheme != base.Scheme {
		return ""
	}
	if path, ok := images.paths[resolved]; ok {
		return path
	}
	if images.attempts >= 32 || images.total >= 24<<20 {
		return ""
	}
	images.attempts++
	images.paths[resolved] = ""
	b, _, err := images.fetch(context.WithValue(images.ctx, imageOriginKey{}, base), resolved, min(4<<20, int64((24<<20)-images.total)))
	if err != nil {
		return ""
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(b))
	if err != nil || config.Width < 2 || config.Height < 2 || int64(config.Width)*int64(config.Height) > 24000000 {
		return ""
	}
	media := map[string]string{"png": "image/png", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp"}[format]
	if media == "" {
		return ""
	}
	images.total += len(b)
	path := fmt.Sprintf("image%d.%s", images.attempts, format)
	images.paths[resolved] = path
	images.add(path, media, b)
	return path
}

// 使用已有 Markdown 解析器，再以白名单生成 XHTML。图片只引用入包的本地资源。
func (images *embeddedImages) render(baseURL, body string) (string, error) {
	src := []byte(body)
	var buf bytes.Buffer
	root := parser.New(parser.WithExtensions(extension.GFMParser)).Parse(src)
	renderer := render.New(render.WithXHTML(), render.WithExtensions(extension.GFMHTMLRenderer))
	if err := renderer.Render(&buf, src, root); err != nil {
		return "", err
	}
	tree, err := html.Parse(&buf)
	if err != nil {
		return "", err
	}
	base, _ := url.Parse(baseURL)
	var out strings.Builder
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.TextNode {
			out.WriteString(html.EscapeString(n.Data))
			return
		}
		if n.Type != html.ElementNode {
			return
		}
		tag := ""
		switch n.Data {
		case "p", "ol", "ul", "li", "strong", "em", "del", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "td", "th", "pre", "code":
			tag = n.Data
		case "br", "hr":
			out.WriteString("<" + n.Data + "/>")
			return
		case "img":
			alt := html.EscapeString(attr(n, "alt"))
			if path := images.cache(base, attr(n, "src")); path != "" {
				out.WriteString(`<img src="` + path + `" alt="` + alt + `"/>`)
			} else {
				out.WriteString(alt)
			}
			return
		}
		if tag != "" {
			out.WriteString("<" + tag + ">")
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
		if tag != "" {
			out.WriteString("</" + tag + ">")
		}
	}
	if n := find(tree, "body"); n != nil {
		walk(n)
	}
	if out.Len() == 0 {
		return "<p>" + html.EscapeString(body) + "</p>", nil
	}
	return out.String(), nil
}
