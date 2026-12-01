package metadata

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

const MaxBookTextRunes = 10_000

// NormalizeBookText 校验简介和书评的多行纯文本。
func NormalizeBookText(value string) (string, bool) {
	value = strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(value, "\r\n", "\n"), "\r", "\n"))
	if value == "" || !utf8.ValidString(value) || utf8.RuneCountInString(value) > MaxBookTextRunes {
		return "", false
	}
	if strings.ContainsFunc(value, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }) {
		return "", false
	}
	return value, true
}
