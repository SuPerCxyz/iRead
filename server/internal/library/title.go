package library

import "iread/server/internal/titles"

// CleanTitle 从文件名或原始标题中提取书名主体；实现位于 internal/titles，
// 供索引 worker 与上传服务共用同一套规则。
func CleanTitle(raw string, authors []string) string {
	return titles.Clean(raw, authors)
}
