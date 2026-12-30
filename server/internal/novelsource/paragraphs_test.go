package novelsource

import (
	"fmt"
	"testing"
)

func TestChapterStructure(t *testing.T) {
	const article = `<p>　　春  潮<span>起</span>。</p>
    <section><h3>第二幕</h3>“到了吗？”<br><br>“没有。”<hr>
        <div>风吹
过石桥。</div><p>&nbsp;</p><p>上一章</p><p>请收藏本站，是他刻在木牌上的字。</p></section>
 <p>作者的话：远航还会继续。</p><p>（本章完）</p>
 <p>Sea <em>and</em>  sky</p>`
	const want = "　　春  潮起。\n第二幕\n“到了吗？”\n\n“没有。”\n***\n风吹\n过石桥。\n\n上一章\n请收藏本站，是他刻在木牌上的字。\n作者的话：远航还会继续。\n（本章完）\nSea and  sky"
	const junk = `<header>工具栏</header><span aria-hidden="TRUE">隐藏</span><a rel=next>下页</a>
 <a href="next">下一章 ›</a><div class="related-books">书单</div><span class=ad-slot>广告</span>
 <div role=navigation>翻页</div><script>document.write(1)</script><style>p{}</style><div class=watermark>水印</div>`
	for _, s := range samples {
		t.Run(s.site, func(t *testing.T) {
			html := fmt.Sprintf(`<h1>风</h1><div class="%s">%s%s</div>`, s.content, article, junk)
			got, err := ParseChapter(s.site, s.chapter, []byte(html), "text/html;charset=utf-8")
			if err != nil || got.Text != want {
				t.Fatalf("text=%q, err=%v", got.Text, err)
			}
		})
	}
}

func TestLegacyChapterKeepsInlineText(t *testing.T) {
	const body = `<title>信</title><h1>离岸</h1>雨<em>还在</em>下。<br><br><i>停了。</i><span hidden>水印</span><hr>灯亮。<a href="next">下一章</a>`
	s := samples[2]
	got, err := ParseChapter(s.site, s.chapter, []byte(body), "")
	if err != nil || got.Text != "雨还在下。\n\n停了。\n***\n灯亮。" {
		t.Fatalf("%q %v", got.Text, err)
	}
}

func TestChapterRejectsEmptyAndNestedPromotions(t *testing.T) {
	s := samples[0]
	nested := fmt.Sprintf(`<div class="ad-slot"><article>广告</article><div class="%s">假正文</div></div>`, s.content)
	for _, input := range []string{nested, nested + "<article><hr><br><hr></article>"} {
		if _, err := ParseChapter(s.site, s.chapter, []byte(input), ""); err == nil {
			t.Fatal("expected missing chapter")
		}
	}
	got, err := ParseChapter(s.site, s.chapter, []byte(nested+"<article>离岸。</article>"), "")
	if err != nil || got.Text != "离岸。" {
		t.Fatalf("%q %v", got.Text, err)
	}
}

func TestChapterAmbiguityAndMaskedText(t *testing.T) {
	s := samples[0]
	for _, html := range []string{
		"<article>前章</article><article>本章</article>",
		"<div id=content><div class=chaptercontent>前章</div><div class=chaptercontent>本章</div></div>",
		fmt.Sprintf("<div class='%s'>前章</div><div class='%s'>本章</div>", s.content, s.content),
		"<section style='-webkit-user-select: none'><article>样文</article></section>",
		"<article><span style='filter: blur(5px)'>样文</span></article>",
		"<article style='clip-path: inset(0 0 100%)'>样文</article>",
	} {
		if _, err := ParseChapter(s.site, s.chapter, []byte(html), ""); err == nil {
			t.Fatal("expected an unavailable or ambiguous chapter")
		}
	}
	input := "<article>推荐</article><div id='content'>样文</div>"
	if got, err := ParseChapter(s.site, s.chapter, []byte(input), ""); err != nil || got.Text != "样文" {
		t.Fatalf("%q %v", got.Text, err)
	}
}
