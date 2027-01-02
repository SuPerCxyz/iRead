package publications

import (
	"archive/zip"
	"bytes"
	"context"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestExtract(t *testing.T) {
	u, _ := url.Parse("https://example.com/book")
	html := []byte(`<html><h1>示例</h1><article>正文<script>bad</script><nav>bad</nav></article><aside id="list"><a href="1">第一章</a><a href="javascript:void(0)">下一页</a></aside></html>`)
	title, parts, e := Parse(html, u, "", "article")
	if e != nil || title != "示例" || len(parts) != 1 || strings.Contains(parts[0].Body, "bad") {
		t.Fatal(parts, e)
	}
	_, parts, e = Parse(html, u, "#list", "novel")
	if e != nil || len(parts) != 1 || parts[0].URL != "https://example.com/1" {
		t.Fatal(parts, e)
	}
}

func TestArticleStructuresAndImages(t *testing.T) {
	base, _ := url.Parse("https://example.com/tutorial")
	_, parts, err := Parse([]byte(`<article><h2>安装</h2><p>示例</p><script>bad()</script><table><tr><th>选项</th></tr><tr><td>测试</td></tr></table><img src="image.png" onerror="bad()"><img src="https://tracking.invalid/image.png"><pre><code>if x &lt; 3 { return }</code></pre></article>`), base, "", "article")
	if err != nil {
		t.Fatal(err)
	}
	var img bytes.Buffer
	if err = png.Encode(&img, image.NewRGBA(image.Rect(0, 0, 16, 16))); err != nil {
		t.Fatal(err)
	}
	calls := 0
	fetch := Fetcher(func(ctx context.Context, raw string, limit int64) ([]byte, *url.URL, error) {
		calls++
		if ctx.Value(imageOriginKey{}) == nil {
			t.Fatal("image origin not enforced")
		}
		req, _ := http.NewRequest("GET", "https://other.invalid/p.png", nil)
		if redirectPolicy(ctx, req, nil) != ErrSource {
			t.Fatal("cross-origin redirect must fail before DNS")
		}
		if raw != "https://example.com/image.png" || limit > 4<<20 {
			t.Fatalf("unexpected resource %s", raw)
		}
		return img.Bytes(), base, nil
	})
	book, err := fetch.EPUB(t.Context(), "教程", parts)
	if err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(book), int64(len(book)))
	if err != nil {
		t.Fatal(err)
	}
	if calls != 1 {
		t.Fatal(calls)
	}
	for _, name := range []string{"image1.png", "c0.xhtml"} {
		f, err := z.Open(name)
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(f)
		f.Close()
		if err != nil {
			t.Fatal(err)
		}
		if name == "c0.xhtml" {
			text := string(data)
			for _, needle := range []string{"<h2>", "<table>", "<pre><code>", "x &lt; 3", `src="image1.png"`} {
				if !strings.Contains(text, needle) {
					t.Fatal(needle, text)
				}
			}
			if strings.Contains(text, "tracking") || strings.Contains(text, "bad()") {
				t.Fatal(text)
			}
		}
	}
}
