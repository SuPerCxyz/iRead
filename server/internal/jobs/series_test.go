package jobs

import (
	"testing"

	"iread/server/internal/store"
)

func TestSeriesFromEPUBCalibreMeta(t *testing.T) {
	metas := []epubMeta{
		{Name: "calibre:series", Content: "银河帝国"},
		{Name: "calibre:series_index", Content: "3"},
	}
	pkg := &epubPackage{}
	pkg.Metadata.Metas = metas
	name, index := seriesFromEPUB(pkg)
	if name == nil || *name != "银河帝国" {
		t.Fatalf("series = %v", name)
	}
	if index == nil || *index != 3 {
		t.Fatalf("series_index = %v", index)
	}
}

func TestSeriesFromEPUBCollectionMeta(t *testing.T) {
	pkg := &epubPackage{}
	pkg.Metadata.Metas = []epubMeta{
		{ID: "c01", Property: "belongs-to-collection", Value: "Foundation"},
		{Property: "collection-type", Refines: "#c01", Value: "series"},
		{Property: "group-position", Refines: "#c01", Value: "2.5"},
	}
	name, index := seriesFromEPUB(pkg)
	if name == nil || *name != "Foundation" || index == nil || *index != 2.5 {
		t.Fatalf("collection series = %v/%v", name, index)
	}

	// collection-type 明确非 series 时放弃。
	pkg.Metadata.Metas[1].Value = "set"
	if name, _ := seriesFromEPUB(pkg); name != nil {
		t.Fatalf("非 series 集合不应成为系列，得到 %v", name)
	}
}

func TestSeriesFromComicFileName(t *testing.T) {
	cases := []struct {
		fileName string
		name     string
		index    float64
		hasName  bool
	}{
		{"银河帝国 第3卷.cbz", "银河帝国", 3, true},
		{"Foundation Vol. 2.cbz", "Foundation", 2, true},
		{"Saga #007.cbr", "Saga", 7, true},
		{"One Piece 第12册.cbz", "One Piece", 12, true},
		// 纯卷号文件名不生成数字系列。
		{"第3卷.cbz", "", 3, false},
		{"普通书名.cbz", "", 0, false},
	}
	for _, item := range cases {
		t.Run(item.fileName, func(t *testing.T) {
			name, index := seriesFromComicName(item.fileName)
			if item.hasName {
				if name == nil || *name != item.name {
					t.Fatalf("name = %v，期望 %q", name, item.name)
				}
			} else if name != nil {
				t.Fatalf("name = %v，期望 nil", *name)
			}
			if item.index == 0 {
				if index != nil {
					t.Fatalf("index = %v，期望 nil", *index)
				}
				return
			}
			if index == nil || *index != item.index {
				t.Fatalf("index = %v，期望 %v", index, item.index)
			}
		})
	}
}

func TestSeriesFromFileNameOnlyComics(t *testing.T) {
	for _, format := range []string{"epub", "pdf"} {
		if name, index := seriesFromFileName(format, "银河帝国 第3卷.epub"); name != nil || index != nil {
			t.Fatalf("%s 不应按文件名解析系列，得到 %v/%v", format, name, index)
		}
	}
	if name, index := seriesFromFileName("cbz", "银河帝国 第3卷.cbz"); name == nil || *name != "银河帝国" || index == nil {
		t.Fatalf("cbz 系列 = %v/%v", name, index)
	}
}

// TestManagerWritesSeriesForEPUBAndCBZ 覆盖真实索引链路：EPUB 使用 calibre 元数据，
// CBZ 使用文件名解析，最终写入 book_metadata.series/series_index。
func TestManagerWritesSeriesForEPUBAndCBZ(t *testing.T) {
	env := newJobsEnv(t)
	epub := buildEPUB(t, epubSampleOptions{
		nav:         true,
		series:      "银河帝国",
		seriesIndex: "2",
	})
	epubID, epubTask := env.insertBook("epub", "Foundation", epub)
	env.startManager(env.manager(1))
	env.waitTask(epubTask, store.TaskStateSucceeded)

	cbz := buildCBZ(t, []pngOptions{{width: 200, height: 300}})
	cbzID, cbzTask := env.insertBook("cbz", "海贼王 第12卷", cbz)
	env.waitTask(cbzTask, store.TaskStateSucceeded)

	var series string
	var seriesIndex float64
	if err := env.db.QueryRow(`SELECT series, series_index FROM book_metadata WHERE book_id = ?`, epubID).
		Scan(&series, &seriesIndex); err != nil {
		t.Fatal(err)
	}
	if series != "银河帝国" || seriesIndex != 2 {
		t.Fatalf("EPUB series = %q/%v", series, seriesIndex)
	}
	if err := env.db.QueryRow(`SELECT series, series_index FROM book_metadata WHERE book_id = ?`, cbzID).
		Scan(&series, &seriesIndex); err != nil {
		t.Fatal(err)
	}
	if series != "海贼王" || seriesIndex != 12 {
		t.Fatalf("CBZ series = %q/%v", series, seriesIndex)
	}
}
