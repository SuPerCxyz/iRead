package document

import (
	"bytes"
	"context"
	"encoding/xml"
	stdhtml "html"
	"io"
	"strconv"
	"strings"

	"github.com/yuin/goldmark/v2/ast"
	"github.com/yuin/goldmark/v2/extension"
	"github.com/yuin/goldmark/v2/parser"
	"github.com/yuin/goldmark/v2/renderer/html"
	"github.com/yuin/goldmark/v2/text"
	"github.com/yuin/goldmark/v2/util"
)

type markupSpan struct{ first, last, textLine int }

type boundedMarkup struct{ buffer *bytes.Buffer }

func (m boundedMarkup) Write(content []byte) (int, error) {
	if m.buffer.Len()+len(content) > maxMarkdownSize {
		return 0, ErrTextCache
	}
	return m.buffer.Write(content)
}

func spanAt(lines []uint32, start, end int) markupSpan {
	first := max(1, sourceLine(lines, start))
	return markupSpan{first, max(first, sourceLine(lines, end)), first}
}

func markMarkdownPositions(block ast.Node, lines []uint32, span markupSpan) (codes []markupSpan) {
	_ = ast.Walk(block, func(node ast.Node, entering bool) (ast.WalkStatus, error) {
		start := node.Pos()
		if !entering || start < 0 {
			return ast.WalkContinue, nil
		}
		markup := markupSpan{sourceLine(lines, start), span.last, 0}
		switch item := node.(type) {
		case *ast.CodeBlock:
			markup.textLine = markup.first
			if segments := item.Value.Segments(); len(segments) > 0 {
				markup.textLine = sourceLine(lines, segments[0].Start)
				markup.last = max(markup.textLine, sourceLine(lines, segments[len(segments)-1].Stop-1))
			}
			codes = append(codes, markup)
		case ast.BlockNode:
			if segments := item.Source(); len(segments) > 0 {
				markup.last = max(markup.first, sourceLine(lines, segments[len(segments)-1].Stop-1))
			} else if next := node.NextSibling(); next != nil && next.Pos() > start {
				markup.last = max(markup.first, sourceLine(lines, next.Pos())-1)
			}
			node.SetAttribute("data-source-first-line", text.NewMultiLineValueFromString(strconv.Itoa(markup.first), nil))
			node.SetAttribute("data-source-last-line", text.NewMultiLineValueFromString(strconv.Itoa(markup.last), nil))
		}
		return ast.WalkContinue, nil
	})
	return codes
}

func markdownTextWindows(ctx context.Context, source []byte, lines []uint32, out io.Writer) ([]textRecord, error) {
	if len(source) == 0 {
		return []textRecord{{}}, nil
	}
	// Parser offsets stay aligned with the normalized original used for excerpts.
	source = bytes.ReplaceAll(source, []byte{'\f'}, []byte{' '})
	for i, value := range source {
		if value == '\r' && (i+1 == len(source) || source[i+1] != '\n') {
			source[i] = '\n'
		}
	}
	p := parser.New(parser.WithExtensions(extension.GFMParser))
	root := p.Parse(source)
	render := html.New(html.WithXHTML(), html.WithExtensions(extension.GFMHTMLRenderer))
	var markup strings.Builder
	var records []textRecord
	var first, last, offset int
	flush := func() error {
		if offset+markup.Len() > maxMarkdownSize || len(records) >= maxTextRecords {
			return ErrTextCache
		}
		size, err := io.WriteString(out, markup.String())
		if err != nil {
			return err
		}
		records = append(records, textRecord{uint32(offset), uint32(size), uint32(first), uint32(last)})
		offset += size
		markup.Reset()
		return nil
	}
	appendFragment := func(fragment string, start, end int) error {
		if markup.Len()+len(fragment) > textWindowBytes {
			if err := flush(); err != nil {
				return err
			}
		}
		if markup.Len() == 0 {
			first = start
		}
		last = max(last, end)
		markup.WriteString(fragment)
		return nil
	}
	var raw bytes.Buffer
	writer := util.NewErrorBufWriter(boundedMarkup{&raw})
	for block := root.FirstChild(); block != nil; block = block.NextSibling() {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if block.Kind() == ast.KindLinkReferenceDefinition || block.Kind() == ast.KindHTMLBlock {
			continue
		}
		span := spanAt(lines, block.Pos(), len(source))
		if next := block.NextSibling(); next != nil && next.Pos() > block.Pos() {
			span.last = max(span.first, sourceLine(lines, next.Pos())-1)
		}
		codes := markMarkdownPositions(block, lines, span)
		raw.Reset()
		if err := render.Render(writer, source, block); err != nil {
			return nil, err
		}
		if err := splitMarkdownMarkup(ctx, &raw, span, codes, appendFragment); err != nil {
			return nil, err
		}
	}
	if len(records) == 0 || markup.Len() != 0 {
		first, last = max(first, 1), len(lines)
		if err := flush(); err != nil {
			return nil, err
		}
	}
	return records, nil
}

type markupTag struct {
	name, open, close string
	span              markupSpan
}

// Only the renderer's known output enters the document DOM. Raw HTML, image/input
// elements and unrestricted attributes never pass this boundary.
func safeMarkupTag(element xml.StartElement, code markupSpan) markupTag {
	name := element.Name.Local
	switch name {
	case "a", "em", "strong", "code", "pre", "p", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "br", "blockquote", "ol", "ul", "li", "table", "thead", "tbody", "tr", "th", "td", "del":
	default:
		return markupTag{}
	}
	var attributes strings.Builder
	add := func(name, value string) {
		attributes.WriteString(` ` + name + `="` + stdhtml.EscapeString(value) + `"`)
	}
	span := code
	var href string
	for _, attribute := range element.Attr {
		key, value := attribute.Name.Local, attribute.Value
		switch key {
		case "data-source-first-line":
			span.first, _ = strconv.Atoi(value)
		case "data-source-last-line":
			span.last, _ = strconv.Atoi(value)
		case "href":
			if name == "a" && len(value) <= 2048 {
				lower := strings.ToLower(value)
				if strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "mailto:") {
					href = value
				}
			}
		case "start":
			if _, err := strconv.Atoi(value); name == "ol" && err == nil {
				add(key, value)
			}
		case "align", "style":
			align := strings.TrimSuffix(strings.TrimPrefix(value, "text-align:"), ";")
			if (name == "td" || name == "th") && (align == "left" || align == "center" || align == "right") {
				add("style", "text-align:"+align)
			}
		case "title":
			if name == "a" && len(value) <= 256 {
				add(key, value)
			}
		}
	}
	if span.first > 0 {
		add("data-source-first-line", strconv.Itoa(span.first))
		add("data-source-last-line", strconv.Itoa(max(span.first, span.last)))
	}
	if span.textLine > 0 {
		add("data-source-text-line", strconv.Itoa(span.textLine))
	}
	if name == "a" {
		if href == "" {
			name = "span"
		} else {
			add("href", href)
			add("target", "_blank")
			add("rel", "noreferrer noopener")
		}
	}
	if name == "hr" || name == "br" {
		return markupTag{name: element.Name.Local, open: "<" + name + attributes.String() + ">"}
	}
	tag := markupTag{element.Name.Local, "<" + name + attributes.String() + ">", "</" + name + ">", span}
	if name == "table" {
		tag.open = `<div class="iread-document-preview__table">` + tag.open
		tag.close += "</div>"
	}
	return tag
}

// A large block is split into balanced fragments. Inline styles and ancestor
// structure remain around the visible data, while only bounded markup is sent.
func splitMarkdownMarkup(ctx context.Context, raw io.Reader, span markupSpan, codes []markupSpan, output func(string, int, int) error) error {
	decoder := xml.NewDecoder(raw)
	decoder.Entity = xml.HTMLEntity
	var stack []markupTag
	var out strings.Builder
	line, first, last, closing := span.first, span.first, span.first, 0
	flush := func() error {
		for i := len(stack) - 1; i >= 0; i-- {
			out.WriteString(stack[i].close)
		}
		if err := output(out.String(), first, last); err != nil {
			return err
		}
		out.Reset()
		for _, tag := range stack {
			if tag.span.textLine > 0 {
				original := `data-source-text-line="` + strconv.Itoa(tag.span.textLine) + `"`
				actual := `data-source-text-line="` + strconv.Itoa(line) + `"`
				out.WriteString(strings.Replace(tag.open, original, actual, 1))
			} else {
				out.WriteString(tag.open)
			}
		}
		first = line
		return nil
	}
	appendMarkup := func(value string, extraClosing int) error {
		if out.Len()+len(value)+closing+extraClosing > textWindowBytes {
			if err := flush(); err != nil {
				return err
			}
		}
		if out.Len()+len(value)+closing+extraClosing > textWindowBytes {
			return ErrTextCache
		}
		last = max(last, line)
		out.WriteString(value)
		return nil
	}
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		switch value := token.(type) {
		case xml.StartElement:
			var code markupSpan
			if value.Name.Local == "pre" && len(codes) > 0 {
				code, codes = codes[0], codes[1:]
			}
			tag := safeMarkupTag(value, code)
			if tag.open == "" {
				continue
			}
			line = max(line, min(tag.span.first, span.last))
			if err := appendMarkup(tag.open, len(tag.close)); err != nil {
				return err
			}
			if tag.close != "" {
				stack = append(stack, tag)
				closing += len(tag.close)
			}
			line = max(line, min(tag.span.textLine, span.last))
		case xml.EndElement:
			if count := len(stack); count > 0 && stack[count-1].name == value.Name.Local {
				tag := stack[count-1]
				stack = stack[:count-1]
				closing -= len(tag.close)
				out.WriteString(tag.close)
			}
		case xml.CharData:
			if len(stack) == 0 && len(bytes.TrimSpace(value)) == 0 {
				continue
			}
			textEnd := 0
			for i := len(stack) - 1; i >= 0; i-- {
				tag := stack[i]
				if tag.name == "pre" || tag.name == "p" {
					textEnd = min(span.last, tag.span.last)
					break
				}
			}
			for len(value) > 0 {
				end := textBoundary(value, min(len(value), 1536))
				if err := appendMarkup(stdhtml.EscapeString(string(value[:end])), 0); err != nil {
					return err
				}
				if textEnd > line {
					line = min(textEnd, line+bytes.Count(value[:end], []byte{'\n'}))
					last = max(last, line)
				}
				value = value[end:]
			}
		}
	}
	if out.Len() != 0 {
		return output(out.String(), first, span.last)
	}
	return nil
}
