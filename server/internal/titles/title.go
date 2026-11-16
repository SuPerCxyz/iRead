// Package titles 清洗书名 fallback：把上传文件名中常见的来源标记、作者后缀、
// 编号前缀与扩展名去掉，得到可读的书名主体。
//
// 该清洗只用于“元数据缺失时的 fallback”，即 books.display_title 与
// book_metadata.title 的初始值；用户通过 PATCH /books/{id} 修改过
// display_title 后，清洗结果不会覆盖用户值。
package titles

import (
	"path"
	"regexp"
	"strings"
	"unicode"
)

var (
	// z-library 系列站点标记，大小写不敏感，允许中英文括号与多种分隔符。
	titleSourceSuffixPattern = regexp.MustCompile(`(?i)[(\[（【]\s*(?:z-library(?:\.(?:sk|org|com|pw|se|is))?|1lib\.(?:sk|org|com)|z-lib\.(?:org|sk|com|io)|zlibrary|z-lib)\b[^)\]）】]*[)\]）】]`)
	// 前导序号：1-、01_、[3] 等；只去掉位于最前面的编号。
	titleLeadingIndexPattern = regexp.MustCompile(`^\s*(?:\[\s*\d+\s*\]|\(\s*\d+\s*\)|\d{1,4}\s*[-_.、．]\s*)\s*`)
	// 结尾的括号段，用于识别“(作者)”等可剥离内容。
	titleTrailingGroupPattern = regexp.MustCompile(`[(（\[【]([^)）\]】]{1,120})[)）\]】]\s*$`)
	// 连续空白与常见分隔符清理。
	titleWhitespacePattern = regexp.MustCompile(`\s+`)
	// 空括号配对，例如来源标记移除后残留的 "()"。
	emptyBracketPattern = regexp.MustCompile(`[(（\[【]\s*[)）\]】]`)
)

// CleanTitle 从文件名或原始标题中提取书名主体。
//
// 清洗步骤：
//  1. 去掉扩展名（仅在传入值看起来像文件名时）；
//  2. 去掉 z-library 等来源标记；
//  3. 去掉前导序号；
//  4. 去掉与 authors 匹配的结尾“(作者)”；
//  5. 合并重复空白与多余分隔符。
//
// authors 为空时不会剥离任何括号内容，避免误删书名中的括号部分。
func Clean(raw string, authors []string) string {
	title := strings.TrimSpace(strings.ReplaceAll(raw, "\x00", ""))
	if title == "" {
		return ""
	}
	// 只剥离“看起来是文件名”的扩展名，避免把 "第 1.5 章" 之类误伤。
	if ext := path.Ext(title); ext != "" && len(ext) <= 8 && isTitleBookExtension(ext) {
		title = strings.TrimSuffix(title, ext)
	}
	title = titleSourceSuffixPattern.ReplaceAllString(title, " ")
	title = titleLeadingIndexPattern.ReplaceAllString(title, "")
	title = stripTrailingAuthorGroup(title, authors)
	title = strings.TrimSpace(title)
	// 去掉残留的首尾分隔符与重复空白；括号只清理空配对，保留书名中的
	// 真实括号内容。
	title = strings.TrimSpace(strings.Trim(title, " -_—–·.、．"))
	title = emptyBracketPattern.ReplaceAllString(title, " ")
	title = titleWhitespacePattern.ReplaceAllString(title, " ")
	return strings.TrimSpace(title)
}

// isTitleBookExtension 限定可剥离的扩展名，防止把标题里的普通点号当扩展名。
func isTitleBookExtension(ext string) bool {
	switch strings.ToLower(ext) {
	case ".epub", ".pdf", ".cbz", ".cbr", ".zip", ".rar", ".azw3", ".mobi", ".txt", ".djvu":
		return true
	default:
		return false
	}
}

// stripTrailingAuthorGroup 只在结尾括号内容与某个作者匹配时剥离。
func stripTrailingAuthorGroup(title string, authors []string) string {
	if len(authors) == 0 {
		return title
	}
	normalizedAuthors := make([]string, 0, len(authors))
	for _, author := range authors {
		cleaned := normalizeTitleCompare(author)
		if cleaned != "" {
			normalizedAuthors = append(normalizedAuthors, cleaned)
		}
	}
	if len(normalizedAuthors) == 0 {
		return title
	}
	current := title
	for {
		match := titleTrailingGroupPattern.FindStringSubmatch(current)
		if len(match) < 2 {
			return current
		}
		group := normalizeTitleCompare(match[1])
		matched := false
		for _, author := range normalizedAuthors {
			// 括号中可能包含“作者/译者”等附加说明，用包含关系判定。
			if group == author || strings.Contains(group, author) || strings.Contains(author, group) {
				matched = true
				break
			}
		}
		if !matched {
			return current
		}
		current = strings.TrimSpace(current[:len(current)-len(match[0])])
	}
}

// normalizeTitleCompare 去掉标点、空白与大小写差异，便于作者/来源比对。
func normalizeTitleCompare(value string) string {
	var builder strings.Builder
	for _, char := range strings.ToLower(strings.TrimSpace(value)) {
		if unicode.IsSpace(char) || unicode.IsPunct(char) || unicode.IsSymbol(char) {
			continue
		}
		builder.WriteRune(char)
	}
	return builder.String()
}
