package titles

import "testing"

func TestCleanTitleStripsSourcesAndNoise(t *testing.T) {
	tests := []struct {
		name    string
		raw     string
		authors []string
		want    string
	}{
		{
			name: "z-library sk 后缀",
			raw:  "深入理解计算机系统 (z-library.sk, 1lib.sk, z-lib.sk)",
			want: "深入理解计算机系统",
		},
		{
			name: "z-lib.org 后缀",
			raw:  "The Pragmatic Programmer (z-lib.org)",
			want: "The Pragmatic Programmer",
		},
		{
			name: "前导序号",
			raw:  "03 - Clean Code",
			want: "Clean Code",
		},
		{
			name:    "结尾作者与作者匹配",
			raw:     "Designing Data-Intensive Applications (Martin Kleppmann)",
			authors: []string{"Martin Kleppmann"},
			want:    "Designing Data-Intensive Applications",
		},
		{
			name:    "结尾作者不匹配时保留",
			raw:     "SICP (Structure and Interpretation)",
			authors: []string{"Harold Abelson"},
			want:    "SICP (Structure and Interpretation)",
		},
		{
			name: "扩展名",
			raw:  "三体.epub",
			want: "三体",
		},
		{
			name: "重复空白",
			raw:  "  球状闪电    刘慈欣  ",
			want: "球状闪电 刘慈欣",
		},
		{
			name: "系列括号保留",
			raw:  "Dune (Dune Chronicles, #1)",
			want: "Dune (Dune Chronicles, #1)",
		},
		{
			name:    "中文作者括号",
			raw:     "活着（余华）",
			authors: []string{"余华"},
			want:    "活着",
		},
		{
			name: "组合噪声",
			raw:  "01_Flowers for Algernon (Daniel Keyes) (z-library.sk)",
			// authors 为空时不剥离作者括号；这里验证来源标记与前导序号仍被清理。
			want: "Flowers for Algernon (Daniel Keyes)",
		},
		{
			name:    "组合噪声与作者",
			raw:     "01_Flowers for Algernon (Daniel Keyes) (z-library.sk)",
			authors: []string{"Daniel Keyes"},
			want:    "Flowers for Algernon",
		},
		{
			name: "空值",
			raw:  "   ",
			want: "",
		},
		{
			name: "中文括号来源",
			raw:  "人类简史（z-lib.org）",
			want: "人类简史",
		},
		{
			name: "卷号前缀",
			raw:  "12-One Piece Vol 12",
			want: "One Piece Vol 12",
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := Clean(test.raw, test.authors); got != test.want {
				t.Fatalf("Clean(%q) = %q，期望 %q", test.raw, got, test.want)
			}
		})
	}
}
