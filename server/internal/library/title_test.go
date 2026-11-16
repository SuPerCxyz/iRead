package library

import "testing"

func TestDisplayTitleForFallsBackToCleanTitle(t *testing.T) {
	if got := displayTitleFor("some book (z-library.sk).epub", "", nil); got != "some book" {
		t.Fatalf("displayTitleFor() = %q", got)
	}
	// 已提取元数据时优先使用提取值，不做文件名清洗。
	if got := displayTitleFor("file.epub", "Real Title", nil); got != "Real Title" {
		t.Fatalf("提取标题应优先，得到 %q", got)
	}
	if got := displayTitleFor(".epub", "", nil); got != "未命名图书" {
		t.Fatalf("空标题应回退，得到 %q", got)
	}
	// 作者已知时剥离匹配的结尾括号。
	if got := displayTitleFor("活着（余华）.epub", "", []string{"余华"}); got != "活着" {
		t.Fatalf("作者括号应被剥离，得到 %q", got)
	}
}
