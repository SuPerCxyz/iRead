package httpapi

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestProviderProbeIsolationAndErrors(t *testing.T) {
	var sent atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent.Add(1)
		if r.Method != "GET" || r.URL.RawQuery != "title=iRead-connection-test" || r.Header.Get("X-Test-Key") != "fixture-auth" || r.Header.Get("Cookie") != "" {
			t.Error("unexpected provider test request")
		}
		switch r.URL.Path {
		case "/ok/search":
			io.WriteString(w, `{"results":[]}`)
		case "/nonempty/search":
			io.WriteString(w, `{"results":[{"title":"do-not-return"}]}`)
		case "/broken/search":
			io.WriteString(w, `{"hidden":"do-not-return"}`)
		case "/redirect/search":
			http.Redirect(w, r, "/unexpected", http.StatusFound)
		case "/denied/search":
			http.Error(w, "do-not-return", 401)
		default:
			t.Error("unexpected provider route")
			http.Error(w, "unexpected", 400)
		}
	}))
	defer upstream.Close()
	env := newMetadataHTTPEnv(t, upstream)
	private := strings.Repeat("d", 32)
	env.insertBook(private, "private-title")
	if err := env.store.SetContentPrivacy(t.Context(), private, true); err != nil {
		t.Fatal(err)
	}
	create := func(name string, enabled bool) string {
		p := readingData[struct{ ID string }](t, env.request("POST", "/api/v1/metadata-providers", map[string]any{"name": name, "baseUrl": upstream.URL + "/" + name, "authHeader": "X-Test-Key", "authValue": "fixture-auth", "enabled": enabled, "allowPrivate": true}), 201)
		return "/api/v1/metadata-providers/" + p.ID + "/test"
	}
	path := create("ok", true)
	test := func(path string, code int) int {
		t.Helper()
		res := env.request("POST", path, map[string]any{})
		if strings.Contains(res.Body.String(), "fixture-auth") || strings.Contains(res.Body.String(), "private-title") || strings.Contains(res.Body.String(), "do-not-return") || strings.Contains(res.Body.String(), upstream.URL) {
			t.Fatal("leaked test details")
		}
		got := readingData[struct {
			OK      bool
			Matches int
		}](t, res, code)
		if got.OK != (code == 200) {
			t.Fatalf("wrong status %d", res.Code)
		}
		return got.Matches
	}
	test(create("disabled", false), 409)
	readingData[any](t, env.request("POST", path, map[string]string{"title": "private-title"}), 422)
	if err := env.store.SetContentPrivacy(t.Context(), "", true); err != nil {
		t.Fatal(err)
	}
	test(path, 403)
	if sent.Load() != 0 {
		t.Fatal("probe without permission")
	}
	if err := env.store.SetContentPrivacy(t.Context(), "", false); err != nil {
		t.Fatal(err)
	}
	if test(path, 200) != 0 || test(create("nonempty", true), 200) != 1 {
		t.Fatal("unexpected result count")
	}
	for _, name := range []string{"broken", "redirect", "denied"} {
		test(create(name, true), 502)
	}
	if sent.Load() != 5 {
		t.Fatal("probe redirect or fallback")
	}
	for _, auth := range []bool{false, true} {
		var guard Middleware
		if auth {
			guard = allowAllMiddleware
		}
		h, err := NewMetadataHandlers(env.service, guard, nil)
		if err != nil {
			t.Fatal(err)
		}
		mux := http.NewServeMux()
		h.RegisterMetadataRoutes(mux)
		rr := httptest.NewRecorder()
		mux.ServeHTTP(rr, httptest.NewRequest("POST", path, strings.NewReader("{}")))
		if !auth && rr.Code != 401 || auth && rr.Code != 403 || sent.Load() != 5 {
			t.Fatal("auth or CSRF gate")
		}
	}
}
