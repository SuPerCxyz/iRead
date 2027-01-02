package httpapi

import (
	"bufio"
	"io"
	"iread/server/internal/store"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

func (s *Server) audioAPI(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	w.Header().Set("Cache-Control", "private, no-store")
	fail := func(msg string) { s.writeAPIError(w, r, 400, "invalid_request", msg, nil) }
	if r.Method == "GET" || r.Method == "HEAD" {
		if r.PathValue("track") != "" {
			id, _ := strconv.ParseInt(r.PathValue("track"), 10, 64)
			reader, media, err := s.store.Audio(ctx, id)
			if err != nil {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", media)
			w.Header().Set("X-Content-Type-Options", "nosniff")
			control := http.NewResponseController(w)
			_ = control.SetWriteDeadline(time.Now().Add(2 * time.Hour))
			defer control.SetWriteDeadline(time.Time{})
			http.ServeContent(w, r, "audio", time.Time{}, reader)
			return
		}
		tracks, err := s.store.Tracks(ctx)
		if err != nil {
			s.internalError(w, r, "读取失败", err)
			return
		}
		s.writeData(w, 200, tracks)
		return
	}
	if r.Method != "POST" {
		fail("不支持此操作")
		return
	}
	if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data") {
		const maxSize = 512 << 20
		if r.ContentLength <= 0 || r.ContentLength > maxSize+(1<<20) {
			fail("文件过大或大小未知")
			return
		}
		for _, dir := range s.storageDirs {
			if disk := cacheDisk(dir); disk != nil && disk.AvailableBytes < uint64(r.ContentLength)*4+(256<<20) {
				fail("空间不足，需保留上传、数据库日志和备份余量")
				return
			}
		}
		deadline := time.Now().Add(20 * time.Minute)
		control := http.NewResponseController(w)
		_ = control.SetReadDeadline(deadline)
		_ = control.SetWriteDeadline(deadline)
		defer control.SetWriteDeadline(time.Time{})
		defer control.SetReadDeadline(time.Time{})
		r.Body = http.MaxBytesReader(w, r.Body, maxSize+(1<<20))
		files, err := r.MultipartReader()
		if err != nil {
			fail("上传格式无效")
			return
		}
		file, err := files.NextPart()
		if err != nil {
			fail("请选择音频文件")
			return
		}
		album := strings.TrimSpace(r.URL.Query().Get("album"))
		title := file.FileName()
		if album == "" || title == "" || len(album)+len(title) > 1024 {
			fail("请填写专辑和章节名")
			return
		}
		body := bufio.NewReader(file)
		b, _ := body.Peek(32)
		media := ""
		if len(b) >= 16 {
			if string(b[:3]) == "ID3" || b[0] == 255 && b[1]&224 == 224 {
				media = "audio/mpeg"
			}
			if string(b[4:8]) == "ftyp" {
				media = "audio/mp4"
			}
			if string(b[:4]) == "RIFF" && string(b[8:12]) == "WAVE" {
				media = "audio/wav"
			}
			if string(b[:4]) == "OggS" {
				media = "audio/ogg"
			}
		}
		if media == "" {
			fail("请使用 MP3、M4A、M4B、OGG 或 WAV 文件")
			return
		}
		// 先接收完整文件，避免慢速上传占用数据库写锁。
		temp, e := os.CreateTemp(s.cacheDir, "audio-*.part")
		if e != nil {
			fail("暂存空间不可用")
			return
		}
		defer os.Remove(temp.Name())
		defer temp.Close()
		if n, e := io.Copy(temp, io.LimitReader(body, maxSize+1)); e != nil || n > maxSize {
			fail("文件过大或传输中断")
			return
		}
		if _, e = temp.Seek(0, io.SeekStart); e != nil {
			fail("无法读取暂存文件")
			return
		}
		if err = s.store.AddTrack(ctx, album, title, media, temp); err != nil {
			fail("上传失败，请检查网络、大小和同名章节")
			return
		}
	} else {
		var a struct {
			Action string      `json:"action"`
			Track  store.Track `json:"track"`
		}
		if !readToolJSON(w, r, &a) {
			return
		}
		if s.store.ChangeTrack(ctx, a.Track, a.Action) != nil {
			fail("更新失败，请检查章节名称与播放位置")
			return
		}
	}
	s.writeData(w, 200, true)
}
