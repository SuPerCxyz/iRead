package httpapi

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func TestReaderFontsRoute(t *testing.T) {
	env := newReaderAPIEnv(t)
	dir := filepath.Join(t.TempDir(), "fonts")
	newMux := func() *http.ServeMux {
		t.Helper()
		handlers, err := NewReaderDataHandlers(ReaderDataOptions{
			Store: env.store, RequireAuth: readerTestAuth, RequireCSRF: readerTestCSRF,
			ReaderFontsDir: dir,
		})
		if err != nil {
			t.Fatal(err)
		}
		mux := http.NewServeMux()
		handlers.RegisterReaderDataRoutes(mux)
		return mux
	}
	env.mux = newMux()

	// 所需的 SFNT 表头及边界；实际可渲染的字体另见浏览器验收。
	font := make([]byte, 32)
	font[1] = 1
	binary.BigEndian.PutUint16(font[4:6], 1)
	copy(font[12:16], "test")
	binary.BigEndian.PutUint32(font[20:24], 28)
	binary.BigEndian.PutUint32(font[24:28], 4)
	copy(font[28:], "data")

	const route = "/api/v1/reader-fonts"
	upload := func(name string, data []byte, auth, csrf bool) (int, []byte) {
		t.Helper()
		var body bytes.Buffer
		writer := multipart.NewWriter(&body)
		part, err := writer.CreateFormFile("font", name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := part.Write(data); err != nil {
			t.Fatal(err)
		}
		if err := writer.Close(); err != nil {
			t.Fatal(err)
		}
		resp := env.request(http.MethodPost, route, body.String(), auth, csrf, func(r *http.Request) {
			r.Header.Set("Content-Type", writer.FormDataContentType())
		})
		return resp.Code, resp.Body.Bytes()
	}

	for _, check := range []struct {
		name       string
		data       []byte
		auth, csrf bool
		status     int
	}{
		{name: "测试字体.ttf", data: font, status: 401},
		{name: "测试字体.ttf", data: font, auth: true, status: 403},
		{name: "图片.ttf", data: []byte("This is not a font"), auth: true, csrf: true, status: 400},
		{name: "后缀不符.woff2", data: font, auth: true, csrf: true, status: 400},
	} {
		if status, _ := upload(check.name, check.data, check.auth, check.csrf); status != check.status {
			t.Errorf("上传 %q = %d，期望 %d", check.name, status, check.status)
		}
	}
	status, data := upload("测试字体.ttf", font, true, true)
	var uploaded struct {
		Data struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"data"`
	}
	if status != 200 || json.Unmarshal(data, &uploaded) != nil || len(uploaded.Data.ID) != 64 || uploaded.Data.Name != "测试字体" {
		t.Fatalf("上传失败: %d %s", status, data)
	}
	if status, data := upload("重试.ttf", font, true, true); status != 200 || !bytes.Contains(data, []byte(uploaded.Data.ID)) {
		t.Fatalf("上传重试改变字体身份: %d %s", status, data)
	}
	files, err := os.ReadDir(dir)
	if err != nil || len(files) != 1 {
		t.Fatalf("重复占用或残留临时文件: %d %v", len(files), err)
	}

	env.mux = newMux()
	item := route + "/" + uploaded.Data.ID
	if listed := env.request(http.MethodGet, route, "", true, false, nil); listed.Code != 200 || !bytes.Contains(listed.Body.Bytes(), []byte(uploaded.Data.ID)) {
		t.Fatalf("重建处理器后字体未恢复: %s", listed.Body.String())
	}
	file := env.request(http.MethodGet, item, "", true, false, nil)
	if file.Code != 200 || file.Header().Get("Content-Type") != "font/ttf" ||
		file.Header().Get("X-Content-Type-Options") != "nosniff" || !bytes.Equal(file.Body.Bytes(), font) {
		t.Fatalf("返回字体错误: status=%d, content-type=%s", file.Code, file.Header().Get("Content-Type"))
	}
	if status := env.request(http.MethodGet, item, "", false, false, nil).Code; status != 401 {
		t.Errorf("未认证字体读取 = %d", status)
	}
	if status := env.request(http.MethodDelete, item, "", true, false, nil).Code; status != 403 {
		t.Errorf("未校验 CSRF 的删除 = %d", status)
	}
	for i := 0; i < 2; i++ {
		if status := env.request(http.MethodDelete, item, "", true, true, nil).Code; status != 204 {
			t.Errorf("重复删除 = %d", status)
		}
	}
	if status := env.request(http.MethodGet, item, "", true, false, nil).Code; status != 404 {
		t.Errorf("已删除字体读取 = %d", status)
	}
}
