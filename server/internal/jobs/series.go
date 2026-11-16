package jobs

// 系列提取：EPUB 优先使用 calibre:series / belongs-to-collection，漫画按文件名
// 解析卷号。PDF 暂不提取，返回 nil 而不是猜测。系列名只做去空白与长度截断，
// 不改变书名的原始语义。

import (
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"iread/server/internal/formats"
)

const maxSeriesNameRunes = 200

var (
	// 中文“第 N 卷/册/集/部”、英文 Vol./Volume、以及 #N 三种常见命名。
	comicSeriesPattern = regexp.MustCompile(`(?i)[\(\[\s\-_]*(?:第\s*(\d+(?:\.\d+)?)\s*[卷册集部]|(?:vol(?:ume)?\.?\s*)(\d+(?:\.\d+)?)|#\s*(\d+(?:\.\d+)?))`)
	// 去除文件名中的卷号片段后，剩余部分作为系列名。
	comicSeriesTrimPattern = regexp.MustCompile(`[\(\[]?\s*(?i:第\s*\d+(?:\.\d+)?\s*[卷册集部]|vol(?:ume)?\.?\s*\d+(?:\.\d+)?|#\s*\d+(?:\.\d+)?)\s*[\)\]]?`)
)

// seriesFromEPUB 从 OPF 元数据提取系列名与序号。支持：
//   - calibre:series / calibre:series_index（<meta name= content=>）
//   - belongs-to-collection + collection-type=series + group-position
func seriesFromEPUB(pkg *epubPackage) (*string, *float64) {
	var name string
	var index *float64
	for _, meta := range pkg.Metadata.Metas {
		switch {
		case strings.EqualFold(strings.TrimSpace(meta.Name), "calibre:series"):
			if value := strings.TrimSpace(meta.Content); value != "" {
				name = value
			}
		case strings.EqualFold(strings.TrimSpace(meta.Name), "calibre:series_index"):
			if parsed, ok := parseSeriesNumber(strings.TrimSpace(meta.Content)); ok {
				index = &parsed
			}
		}
	}
	if name == "" {
		collectionName, collectionIndex := seriesFromCollectionMetas(pkg.Metadata.Metas)
		name = collectionName
		if index == nil {
			index = collectionIndex
		}
	}
	if name == "" {
		return nil, nil
	}
	trimmed := truncateSeriesName(name)
	if trimmed == "" {
		return nil, nil
	}
	return &trimmed, index
}

// seriesFromCollectionMetas 解析 EPUB3 belongs-to-collection。仅当
// collection-type 声明为 series（或缺失，兼容部分生产工具）时采用。
func seriesFromCollectionMetas(metas []epubMeta) (string, *float64) {
	name := ""
	var index *float64
	seriesIDs := make(map[string]bool)
	for _, meta := range metas {
		if strings.EqualFold(strings.TrimSpace(meta.Property), "belongs-to-collection") {
			id := strings.TrimPrefix(strings.TrimSpace(meta.ID), "#")
			value := strings.TrimSpace(meta.Value)
			if value == "" {
				continue
			}
			if name == "" {
				name = value
				if id != "" {
					seriesIDs[id] = true
				}
			}
			continue
		}
	}
	if name == "" {
		return "", nil
	}
	// 校验 collection-type；若明确声明非 series，则放弃。
	for _, meta := range metas {
		refined := strings.TrimPrefix(strings.TrimSpace(meta.Refines), "#")
		if !seriesIDs[refined] {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(meta.Property)) {
		case "collection-type":
			if !strings.EqualFold(strings.TrimSpace(meta.Value), "series") {
				return "", nil
			}
		case "group-position":
			if parsed, ok := parseSeriesNumber(strings.TrimSpace(meta.Value)); ok {
				index = &parsed
			}
		}
	}
	return name, index
}

// seriesFromComicName 按文件名解析“第 N 卷 / Vol. N / #N”并返回去掉卷号的系列名。
func seriesFromComicName(fileName string) (*string, *float64) {
	base := strings.TrimSpace(fileName)
	if base == "" {
		return nil, nil
	}
	if index := strings.LastIndexByte(base, '/'); index >= 0 {
		base = base[index+1:]
	}
	if dot := strings.LastIndexByte(base, '.'); dot > 0 {
		base = base[:dot]
	}
	match := comicSeriesPattern.FindStringSubmatch(base)
	if match == nil {
		return nil, nil
	}
	var order *float64
	for _, group := range match[1:] {
		if group == "" {
			continue
		}
		if parsed, ok := parseSeriesNumber(group); ok {
			order = &parsed
			break
		}
	}
	name := strings.TrimSpace(comicSeriesTrimPattern.ReplaceAllString(base, " "))
	name = strings.Join(strings.Fields(name), " ")
	// 纯卷号文件名没有独立系列名，宁可不聚合也不生成数字系列。
	if name == "" || isDigitsOnly(name) {
		return nil, order
	}
	trimmed := truncateSeriesName(name)
	if trimmed == "" {
		return nil, order
	}
	return &trimmed, order
}

func parseSeriesNumber(value string) (float64, bool) {
	value = strings.ReplaceAll(strings.TrimSpace(value), ",", ".")
	if value == "" {
		return 0, false
	}
	parsed, err := strconv.ParseFloat(value, 64)
	if err != nil || parsed < 0 {
		return 0, false
	}
	return parsed, true
}

func isDigitsOnly(value string) bool {
	for _, r := range value {
		if (r < '0' || r > '9') && r != '.' {
			return false
		}
	}
	return value != ""
}

func truncateSeriesName(value string) string {
	value = strings.TrimSpace(value)
	if utf8.RuneCountInString(value) <= maxSeriesNameRunes {
		return value
	}
	return strings.TrimSpace(string([]rune(value)[:maxSeriesNameRunes]))
}

// seriesFromFileName 按格式分派：漫画提取卷号，其余格式返回空。
func seriesFromFileName(format, fileName string) (*string, *float64) {
	switch strings.ToLower(strings.TrimSpace(format)) {
	case formats.FormatCBZ, formats.FormatCBR:
		return seriesFromComicName(fileName)
	default:
		return nil, nil
	}
}
