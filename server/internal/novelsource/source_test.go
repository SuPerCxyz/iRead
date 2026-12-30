package novelsource

import (
	"errors"
	"fmt"
	"strings"
	"testing"
)

type sample struct {
	site, book, chapter, content string
}

var samples = []sample{
	{"ixdzs8", "https://ixdzs8.com/read/222/", "https://ixdzs8.com/read/222/p1.html", "page-content"},
	{"69shuba", "https://www.69shuba.com/txt/222.htm", "https://www.69shuba.com/txt/222/1.htm", "txtnav"},
	{"piaotia", "https://www.piaotia.com/html/0/222/", "https://www.piaotia.com/html/0/222/1.html", "content"},
	{"qidian", "https://www.qidian.com/book/222/", "https://www.qidian.com/chapter/222/1/", "read-content"},
	{"fanqie", "https://fanqienovel.com/page/222", "https://fanqienovel.com/reader/123", "muye-reader-content"},
	{"qimao", "https://www.qimao.com/shuku/222/", "https://www.qimao.com/shuku/222-1/", "chapter-detail-article"},
	{"zongheng", "https://www.zongheng.com/detail/222", "https://read.zongheng.com/chapter/222/1.html", "content"},
}

func TestSevenSites(t *testing.T) {
	for _, s := range samples {
		t.Run(s.site, func(t *testing.T) {
			for _, u := range []string{s.book, s.chapter} {
				site, canonical, err := Normalize(u)
				if err != nil || site != s.site || canonical != u {
					t.Fatalf("normalize %q %q %v", site, canonical, err)
				}
			}
			if !SameBook(s.site, s.book, s.chapter) || !ValidateChapter(s.site, s.chapter) || ValidateChapter(s.site, s.book) {
				t.Fatal("wrong chapter matching")
			}
			meta := `<meta property="og:novel:book_name" content="乘风入海"><meta property="og:novel:author" content="北山"><div class="intro">夏天的日记</div>`
			content := fmt.Sprintf(`<ul class="chapter-list"><li><a href="%[1]s">第一章 夏日</a></li><li><a href="%[1]s?tracking=1">不应重复</a></li></ul>`, s.chapter)
			cat, err := ParseCatalog(s.site, s.book, []byte(meta+content), "text/html")
			if err != nil || cat.Title != "乘风入海" || cat.Author != "北山" || cat.Summary != "夏天的日记" || len(cat.Chapters) != 1 || cat.Chapters[0].Title != "第一章 夏日" || cat.Chapters[0].URL != s.chapter {
				t.Fatalf("catalog %#v %v", cat, err)
			}
			src := fmt.Sprintf(`<a href="%s">返回作品</a><h2 class="chapter-title">第一章 夏日</h2><div class="%s"><p>渔帆<span>穿过海峡。</span></p><p class="ads">广告</p>第二行<br>第三行<a href="2.html">下一章</a><script>private()</script><div hidden>隐藏</div></div>`, s.book, s.content)
			book, err := BookURL(s.site, s.chapter, []byte(src), "text/html")
			if err != nil || book != s.book {
				t.Fatalf("book %q %v", book, err)
			}
			page, err := ParseChapter(s.site, s.chapter, []byte(src), "text/html")
			if err != nil || page.Title != "第一章 夏日" || page.Text != "渔帆穿过海峡。\n第二行\n第三行" || page.NextURL != "" {
				t.Fatalf("chapter %#v %v", page, err)
			}
		})
	}
}

func TestURLBoundaries(t *testing.T) {
	for _, u := range []string{
		"http://www.qidian.com/book/2/", "https://www.qidian.com.evil.example/book/2/", "https://name@www.qidian.com/book/2/", "https://www.qidian.com:443/book/2/", "https://www.qidian.com/book/2/?token=secret", "https://www.qidian.com/book/2/#abc", "https://www.qidian.com/book/%32/", "https://www.qidian.com/book/../book/2/", "https://www.qidian.com/other/2/", "https://127.0.0.1/", "file:///tmp/page",
	} {
		if _, _, err := Normalize(u); err == nil {
			t.Fatalf("accepted %q", u)
		}
	}
	if _, _, err := Normalize("https://fanqienovel.com/"); !errors.Is(err, ErrHomepage) {
		t.Fatal(err)
	}
	if SameBook("ixdzs8", samples[0].book, "https://ixdzs8.com/read/223/p1.html") || SameBook("qimao", samples[5].book, samples[4].chapter) {
		t.Fatal("accepted unrelated chapter")
	}
	for _, pair := range [][2]string{{"https://www.69shuba.com/book/222.htm", "https://www.69shuba.com/book/222/"}, {"https://www.piaotia.com/bookinfo/0/222.html", "https://www.piaotia.com/html/0/222/"}, {"https://www.zongheng.com/detail/222", "https://www.zongheng.com/showchapter/222.html"}} {
		site, raw, err := Normalize(pair[0])
		if err != nil || CatalogURL(site, raw) != pair[1] || CatalogURL(site, pair[1]) != "" {
			t.Fatalf("catalog %v", pair)
		}
	}
}

func TestCatalogOrderAndRestrictions(t *testing.T) {
	s := samples[4]
	data := `<h1>云上</h1><div class="info-last"><a href="/reader/3">新章</a></div><span class="author-name-text">许林</span>
 <div class="chapter"><div class="chapter-item"><a href="/reader/1">第1章 一</a></div>
 <div class="chapter-item"><a href="/reader/2">第1章 一</a><i class="chapter-item-lock"></i></div>
 <a href="/reader/3">第2章 二</a><a href="https://example.com/reader/4">外链</a></div>`
	cat, err := ParseCatalog(s.site, s.book, []byte(data), "")
	if err != nil || len(cat.Chapters) != 3 || !cat.Chapters[1].Locked || cat.Chapters[0].URL != "https://fanqienovel.com/reader/1" || cat.Partial {
		t.Fatalf("%#v %v", cat, err)
	}
	q := samples[5]
	cat, err = ParseCatalog(q.site, q.book, []byte(`<div class="book-detail-info"><div class="title"><span>夏日</span><small>连载中</small></div></div><span class="update-chapter-title"><a href="/shuku/222-8/">第八章</a></span>`), "")
	if err != nil || !cat.Partial || cat.Title != "夏日" || len(cat.Chapters) != 1 {
		t.Fatalf("%#v %v", cat, err)
	}
	if _, err := ParseChapter(q.site, q.chapter, []byte(`<div class="chapter-detail-article"></div><div class="book-recommend"><div class="chapter-detail-article">其他书籍的正文</div></div>`), ""); err == nil {
		t.Fatal("misidentified recommendation")
	}
}

func TestBlockedOrUnreadable(t *testing.T) {
	s := samples[4]
	for _, pair := range []struct {
		raw  string
		want error
	}{
		{"<title>安全验证</title>", ErrVerification}, {"<form id=challenge-form></form>", ErrVerification},
		{"<div id=content>请先登录</div>", ErrRestricted}, {"<div id=content>本章为VIP</div>", ErrRestricted},
		{"<div class=muye-reader-content>海浪\ue031</div>", ErrEncoding}, {"<div id=content>坏\xff</div>", ErrEncoding},
		{"<div id=content><script>irrelevant()</script></div>", ErrInvalid},
		{"<div id=content>" + strings.Repeat("x", maxText+1) + "</div>", ErrInvalid},
	} {
		page, err := ParseChapter(s.site, s.chapter, []byte(pair.raw), "text/html; charset=utf-8")
		if !errors.Is(err, pair.want) || page.Text != "" {
			t.Fatalf("got %v, want %v", err, pair.want)
		}
	}
}

func TestPiaotiaLegacyAndPagination(t *testing.T) {
	s := samples[2]
	// GB2312 编码的“中文”和“测试”，并保留重号但 URL 不同的两章。
	cat, err := ParseCatalog(s.site, s.book, []byte("<h1>\xd6\xd0\xce\xc4</h1><a href=1.html>525</a><a href=2.html>525</a>"), "text/html;charset=gbk")
	if err != nil || cat.Title != "中文" || len(cat.Chapters) != 2 {
		t.Fatalf("%#v %v", cat, err)
	}
	page, err := ParseChapter(s.site, s.chapter, []byte("<head><meta charset=gb2312><div id=content>\xd6\xd0\xce\xc4<br>\xb2\xe2\xca\xd4<br></div><a href=1_2.html>\xcf\xc2\xd2\xbb\xd2\xb3</a>"), "")
	if err != nil || page.Text != "中文\n测试" || page.NextURL != "https://www.piaotia.com/html/0/222/1_2.html" {
		t.Fatalf("%#v %v", page, err)
	}
}

func TestNoPreviewOrHiddenText(t *testing.T) {
	s := samples[2]
	for _, gate := range []string{`<div class="paywall"></div>`, `<p>订阅后继续阅读</p>`, `<div class="vip-cover"></div>`} {
		if _, err := ParseChapter(s.site, s.chapter, []byte("<div id=content>试读</div>"+gate), ""); !errors.Is(err, ErrRestricted) {
			t.Fatal(err)
		}
	}
	page, err := ParseChapter(s.site, s.chapter, []byte(`<div id="content"><span aria-hidden=true>隐藏</span><span style="opacity: 0 !important;">隐藏</span><span style="opacity:0.5">正文</span></div>`), "")
	if err != nil || page.Text != "正文" {
		t.Fatalf("%#v %v", page, err)
	}
	page, err = ParseChapter(s.site, s.chapter, []byte(`<head><title>夏日</title><h1>第一章</h1>云起<br>暮色<br><a href="index.html">下一章</a>`), "")
	if err != nil || page.Text != "云起\n暮色" || page.NextURL != "" {
		t.Fatalf("%#v %v", page, err)
	}
}

func TestFanqieScope(t *testing.T) {
	s := samples[4]
	html := `<h1>夏天</h1><a href="/reader/123">其他作品推荐</a><div class="chapter-list"><div class="chapter-item"><a>加载中</a></div></div>`
	for i, extra := range []string{"", `<div class=chapter-list><a href="/reader/11">第一章</a><a href="/reader/12">第二章</a></div>`} {
		c, err := ParseCatalog(s.site, s.book, []byte(html+extra), "")
		if err != nil || !c.Partial || len(c.Chapters) != 2*i {
			t.Fatalf("%#v %v", c, err)
		}
	}
}

func TestLatestAndColumns(t *testing.T) {
	s := samples[0]
	doc := `<h1>夏天</h1><p class=pintro>夏天的日记</p><div class=n-text><a href="p520.html">第520章</a></div>
	<p class=book-prog><a href="p1.html">〈第一章</a></p>
	<ul class=u-chapter><li><a href="p520.html">第520章</a></li><li><a href="p519.html">第519章</a></li></ul>
	<ul class=u-chapter><li><a href="p4.html">第四章</a></li><li><a href="p2.html">第二章</a></li></ul>`
	c, err := ParseCatalog(s.site, s.book, []byte(doc), "")
	if err != nil || c.Summary != "夏天的日记" || len(c.Chapters) != 5 || c.Chapters[0].Title != "第一章" || c.Chapters[1].Title != "第二章" || c.Chapters[4].Title != "第520章" || !c.Partial {
		t.Fatalf("%#v %v", c, err)
	}
}

func TestShubaChapterRoutes(t *testing.T) {
	const chapter = "https://www.69shuba.com/txt/90460/41009708"
	const index = "https://www.69shuba.com/book/90460/"
	catalog, err := BookURL("69shuba", chapter, nil, "")
	if err != nil || catalog != index || CatalogURL("69shuba", catalog) != "" || !SameBook("69shuba", index, chapter) || ValidateChapter("69shuba", chapter+"/extra") {
		t.Fatalf("catalog=%v err=%v", catalog, err)
	}
}

func TestShubaOrder(t *testing.T) {
	const doc = `<h1>夏日最新章节</h1><div id=catalog><ul><li><a href="/txt/12/89">第三章</a></li><li><a href="/txt/12/61">第二章</a></li><li><a href="/txt/12/41">第一章</a></li></ul></div>`
	c, err := ParseCatalog("69shuba", "https://www.69shuba.com/book/12/", []byte(doc), "")
	if err != nil || c.Title != "夏日" || len(c.Chapters) != 3 || c.Chapters[0].Title != "第一章" || c.Partial {
		t.Fatalf("%#v %v", c, err)
	}
}
