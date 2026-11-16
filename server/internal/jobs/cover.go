package jobs

import (
	"iread/server/internal/covers"
)

// 封面派生档位继续由 jobs 暴露，保持既有调用方与测试的导入路径不变；
// 实际实现位于 internal/covers，供元数据抓取复用同一套尺寸与编码规则。
const (
	CoverVariantGrid   = covers.VariantGrid
	CoverVariantDetail = covers.VariantDetail

	CoverGridWidth    = covers.GridWidth
	CoverGridHeight   = covers.GridHeight
	CoverDetailWidth  = covers.DetailWidth
	CoverDetailHeight = covers.DetailHeight
)

// CoverFilePath 返回 cache/covers/<bookId>/<indexVersion>/<variant>.jpg。
func CoverFilePath(cacheDir, bookID string, indexVersion int64, variant string) (string, error) {
	return covers.FilePath(cacheDir, bookID, indexVersion, variant)
}

// generateCoverJPEGsSafely 保证封面处理的 panic 只导致跳过封面，不拖垮整个索引任务。
func generateCoverJPEGsSafely(source []byte) (grid, detail []byte, err error) {
	return covers.GenerateJPEGsSafely(source)
}

// generateCoverJPEGs 是 covers.GenerateJPEGs 的包内别名，供既有测试使用。
func generateCoverJPEGs(source []byte) ([]byte, []byte, error) {
	return covers.GenerateJPEGs(source)
}

// writeCoverFiles 原子写入两个档位；失败时不留下半套文件。
func writeCoverFiles(cacheDir, bookID string, indexVersion int64, grid, detail []byte) error {
	return covers.WriteFiles(cacheDir, bookID, indexVersion, grid, detail)
}
