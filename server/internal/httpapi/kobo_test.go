package httpapi

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"iread/server/internal/reader/epub/epubtest"
)

func TestKoboNativeClientProtocol(t *testing.T) {
	env, start := newRealIndexingTestEnv(t)
	start()
	ep, err := epubtest.Build(epubtest.Options{Version: 3})
	if err != nil {
		t.Fatal(err)
	}
	var cover bytes.Buffer
	if err := png.Encode(&cover, image.NewRGBA(image.Rect(0, 0, 320, 480))); err != nil {
		t.Fatal(err)
	}
	ep.Data = rewriteReaderSecurityEPUB(t, ep.Data, map[string][]byte{ep.CoverPath: cover.Bytes()}, nil)
	upload := env.uploadReaderFile(t, "native-reader.epub", ep.Data)
	id := *upload.BookID
	waitIndexReady(t, env, *upload.TaskID, id)
	create := env.request("POST", "/api/v1/devices", `{"name":"native","kind":"kobo-sync"}`, "application/json")
	device := readingData[struct{ ID, Endpoint, Password string }](t, create, 201)
	base, err := url.Parse(device.Endpoint)
	if err != nil || base.Host == "" || !strings.Contains(base.Path, device.Password) {
		t.Fatal("no absolute device endpoint")
	}
	if strings.Contains(env.request("GET", "/api/v1/devices", "", "").Body.String(), device.Password) {
		t.Fatal("device secret redisclosed")
	}
	call := func(method, path, body, cursor string, code int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, base.Path+path, strings.NewReader(body))
		r.Header.Set("X-Kobo-SyncToken", cursor)
		rec := httptest.NewRecorder()
		env.handler.ServeHTTP(rec, r)
		if rec.Code != code {
			t.Fatalf("%s expected %d got %d", path, code, rec.Code)
		}
		return rec
	}
	init := call("GET", "/v1/initialization", "", "", 200)
	var services struct{ Resources map[string]string }
	if json.Unmarshal(init.Body.Bytes(), &services) != nil || services.Resources["library_sync"] != device.Endpoint+"/v1/library/sync" {
		t.Fatal("initialization failed")
	}
	picture := call("GET", "/images/"+koboUUID(id)+"/125/160/false/image.jpg", "", "", 200)
	if !bytes.HasPrefix(picture.Body.Bytes(), []byte{255, 216}) {
		t.Fatal("missing cover")
	}
	const syncPath = "/v1/library/sync"
	first := call("GET", syncPath, "", "", 200)
	var results []struct {
		NewEntitlement struct {
			BookMetadata struct{ DownloadUrls []struct{ Url string } }
		}
	}
	if json.Unmarshal(first.Body.Bytes(), &results) != nil || len(results) != 1 || len(results[0].NewEntitlement.BookMetadata.DownloadUrls) == 0 {
		t.Fatal("missing entitlement")
	}
	href := results[0].NewEntitlement.BookMetadata.DownloadUrls[0].Url
	if !strings.HasPrefix(href, device.Endpoint) {
		t.Fatal("untrusted origin")
	}
	download := strings.TrimPrefix(href, device.Endpoint)
	if !bytes.Equal(call("GET", download, "", "", 200).Body.Bytes(), ep.Data) {
		t.Fatal("book changed")
	}
	token := first.Header().Get("X-Kobo-SyncToken")
	if token == "" || strings.TrimSpace(call("GET", syncPath, "", token, 200).Body.String()) != "[]" {
		t.Fatal("repeated delivery")
	}
	path := "/v1/library/" + koboUUID(id) + "/state"
	call("PUT", path, `{"ReadingStates":[{"StatusInfo":{"Status":"Reading"},"CurrentBookmark":{"ProgressPercent":44,"Location":{"Value":"chapter1","Type":"KoboSpan","Source":"Content"}}}]}`, "", 200)
	if !strings.Contains(call("GET", path, "", "", 200).Body.String(), "chapter1") {
		t.Fatal("state not stored")
	}
	updated := call("GET", syncPath, "", token, 200)
	if !strings.Contains(updated.Body.String(), "ChangedEntitlement") || !strings.Contains(updated.Body.String(), "chapter1") {
		t.Fatal("change missing")
	}
	if err := env.store.SetContentPrivacy(t.Context(), id, true); err != nil {
		t.Fatal(err)
	}
	removal := call("GET", syncPath, "", updated.Header().Get("X-Kobo-SyncToken"), 200)
	if !strings.Contains(removal.Body.String(), `"IsRemoved":true`) || strings.Contains(removal.Body.String(), "BookMetadata") {
		t.Fatal("unsafe removal")
	}
	call("GET", download, "", "", 404)
	call("GET", path, "", "", 404)
	if err := env.store.SetContentPrivacy(t.Context(), "", true); err != nil {
		t.Fatal(err)
	}
	call("GET", syncPath, "", "", 403)
	if env.request("DELETE", "/api/v1/devices/"+device.ID, "", "").Code != 204 {
		t.Fatal("revoke failed")
	}
	call("GET", syncPath, "", "", 401)
	if state, err := env.store.KoboState(t.Context(), id); err != nil || len(state) != 0 {
		t.Fatal("device state survived revoke")
	}
}

func TestDevicePathsNeverLogged(t *testing.T) {
	var log bytes.Buffer
	server := &Server{logger: slog.New(slog.NewTextHandler(&log, &slog.HandlerOptions{Level: slog.LevelDebug}))}
	middleware := server.middleware(http.NotFoundHandler())
	for _, path := range []string{"/kobo-sync/id/confidential/v1/library/sync", "/kosync/syncs/progress/confidential", "//kobo-sync/id/confidential"} {
		middleware.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", path, nil))
	}
	if strings.Contains(log.String(), "confidential") || !strings.Contains(log.String(), "redacted") {
		t.Fatal("设备敏感请求路径未脱敏")
	}
}
