package publications

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"html"
	"iread/server/internal/store"
	"net/http"
	"strings"
)

func (fetch Fetcher) EPUB(ctx context.Context, title string, parts []store.Part) ([]byte, error) {
	if len(parts) == 0 {
		return nil, ErrSource
	}
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	var err error
	add := func(name, body string) {
		if err != nil {
			return
		}
		f, e := z.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
		if e != nil {
			err = e
			return
		}
		_, err = f.Write([]byte(body))
	}
	add("mimetype", "application/epub+zip")
	add("META-INF/container.xml", `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`)
	add("style.css", "p,pre { white-space:pre-wrap; overflow-wrap:anywhere; } img { max-width:100%; height:auto; } table {border-collapse: collapse;} td,th {padding:.3em;border:1px solid currentColor;}")
	var manifest, spine, toc strings.Builder
	images := embeddedImages{ctx: ctx, fetch: fetch, paths: map[string]string{}, add: func(name, media string, data []byte) {
		fmt.Fprintf(&manifest, `<item id="%s" href="%s" media-type="%s"/>`, name, name, media)
		add(name, string(data))
	}}
	for i, c := range parts {
		id := fmt.Sprintf("c%d", i)
		heading := html.EscapeString(c.Title)
		fmt.Fprintf(&manifest, `<item id="%s" href="%s.xhtml" media-type="application/xhtml+xml"/>`, id, id)
		fmt.Fprintf(&spine, `<itemref idref="%s"/>`, id)
		fmt.Fprintf(&toc, `<li><a href="%s.xhtml">%s</a></li>`, id, heading)
		body, e := images.render(c.URL, c.Body)
		if e != nil {
			return nil, e
		}
		add(id+".xhtml", `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>`+heading+`</title><link rel="stylesheet" href="style.css" type="text/css"/></head><body><h1>`+heading+`</h1>`+body+`</body></html>`)
	}
	add("toc.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol>`+toc.String()+`</ol></nav></body></html>`)
	add("book.opf", `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">`+fmt.Sprintf("urn:sha256:%x", sha256.Sum256([]byte(parts[0].URL+title)))+`</dc:identifier><dc:title>`+html.EscapeString(title)+`</dc:title><dc:language>zh</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="style" href="style.css" media-type="text/css"/><item id="toc" properties="nav" href="toc.xhtml" media-type="application/xhtml+xml"/>`+manifest.String()+`</manifest><spine>`+spine.String()+`</spine></package>`)
	if err != nil {
		return nil, err
	}
	if err = z.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
func (fetch Fetcher) Comic(ctx context.Context, raw, sel string) ([]byte, error) {
	data, u, err := fetch(ctx, raw, 3<<20)
	if err != nil {
		return nil, err
	}
	_, parts, err := Parse(data, u, sel, "comic-images")
	if err != nil || len(parts) > 250 {
		return nil, ErrSource
	}
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	for i, p := range parts {
		image, _, err := fetch(ctx, p.URL, 8<<20)
		if err != nil || buf.Len()+len(image) > 80<<20 {
			return nil, ErrSource
		}
		ext := map[string]string{"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif"}[http.DetectContentType(image)]
		if ext == "" {
			return nil, ErrSource
		}
		f, err := z.CreateHeader(&zip.FileHeader{Name: fmt.Sprintf("%04d.%s", i+1, ext), Method: zip.Store})
		if err != nil {
			return nil, err
		}
		if _, err = f.Write(image); err != nil {
			return nil, err
		}
	}
	if err = z.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
