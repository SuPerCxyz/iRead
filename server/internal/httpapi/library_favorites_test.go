package httpapi

import (
	"net/http"
	"strings"
	"testing"
)

func TestBookFavoritesLifecycleAndFilters(t *testing.T) {
	env := newLibraryHTTPEnv(t, readableTestValidator(), allowAllMiddleware, allowAllMiddleware)
	epub := *env.upload("alpha.epub", []byte("favorite-epub")).BookID
	pdf := *env.upload("beta.pdf", []byte("favorite-pdf")).BookID
	env.upload("gamma.epub", []byte("unfavorited-epub"))
	api := "/api/v1/books"
	first := api + "/" + epub

	initial := env.getList(t, api+"?favorites=true")
	if len(initial.Data) != 0 || initial.Meta.Total == nil || *initial.Meta.Total != 0 {
		t.Fatalf("初始收藏列表 = %+v", initial)
	}

	collection := decodeLibraryData[collectionDTO](t, env.request(http.MethodPost, "/api/v1/collections",
		[]byte("{\"name\":\"保留手动书架\"}"), "application/json"))
	members := []byte("{\"collectionIds\":[\"" + collection.CollectionID + "\"]}")
	if response := env.request(http.MethodPut, first+"/collections", members, "application/json"); response.Code != http.StatusOK {
		t.Fatalf("初始书架归属失败: %d %s", response.Code, response.Body)
	}

	setFavorite := func(id, body string, want bool) {
		t.Helper()
		response := env.request(http.MethodPut, api+"/"+id+"/favorite", []byte(body), "application/json")
		if response.Code != http.StatusOK {
			t.Fatalf("写入收藏失败: %d %s", response.Code, response.Body)
		}
		got := decodeLibraryData[bookFavoriteDTO](t, response)
		if got.BookID != id || got.Favorite != want {
			t.Fatalf("收藏状态 = %+v", got)
		}
	}
	setFavorite(epub, "{\"favorite\":true}", true)
	setFavorite(epub, "{\"favorite\":true}", true)
	setFavorite(pdf, "{\"favorite\":true}", true)

	shelves := decodeLibraryData[shelvesDTO](t, env.request(http.MethodGet, "/api/v1/shelves", nil, ""))
	if shelves.FavoritesCount != 2 || len(shelves.Collections) != 1 || shelves.Collections[0].BookCount != 1 {
		t.Fatalf("收藏与书架计数不符: %+v", shelves)
	}
	if detail := decodeLibraryData[bookDetailDTO](t, env.request(http.MethodGet, first, nil, "")); !detail.Favorite {
		t.Fatal("详情未返回已收藏状态")
	}

	favoriteURL := api + "?favorites=true&sort=title&limit=1"
	page := env.getList(t, favoriteURL)
	if len(page.Data) != 1 || !page.Data[0].Favorite || page.Meta.NextCursor == nil || page.Meta.Total == nil || *page.Meta.Total != 2 {
		t.Fatalf("收藏列表首页无有效分页: %+v", page)
	}
	next := env.getList(t, favoriteURL+"&cursor="+*page.Meta.NextCursor)
	if len(next.Data) != 1 || !next.Data[0].Favorite || page.Data[0].BookID == next.Data[0].BookID {
		t.Fatalf("收藏列表第二页不符: %+v", next)
	}
	if response := env.request(http.MethodGet, api+"?sort=title&limit=1&cursor="+*page.Meta.NextCursor, nil, ""); response.Code != http.StatusBadRequest {
		t.Fatalf("修改收藏筛选使用原游标: %d", response.Code)
	}

	regular := env.getList(t, api+"?sort=title&limit=1")
	if regular.Meta.NextCursor == nil {
		t.Fatal("普通列表缺少兼容游标")
	}
	_ = env.getList(t, api+"?sort=title&limit=1&favorites=false&cursor="+*regular.Meta.NextCursor)
	if response := env.request(http.MethodGet, favoriteURL+"&cursor="+*regular.Meta.NextCursor, nil, ""); response.Code != http.StatusBadRequest {
		t.Fatalf("普通游标应拒绝收藏过滤: %d", response.Code)
	}
	filtered := env.getList(t, api+"?favorites=true&format=epub&q=alpha")
	if len(filtered.Data) != 1 || filtered.Data[0].BookID != epub {
		t.Fatalf("收藏组合筛选不符: %+v", filtered.Data)
	}

	setFavorite(epub, "{\"favorite\":false}", false)
	setFavorite(epub, "{\"favorite\":false}", false)
	last := env.getList(t, api+"?favorites=true")
	if len(last.Data) != 1 || last.Data[0].BookID != pdf {
		t.Fatalf("取消收藏后列表 = %+v", last.Data)
	}
	shelves = decodeLibraryData[shelvesDTO](t, env.request(http.MethodGet, "/api/v1/shelves", nil, ""))
	if shelves.FavoritesCount != 1 || len(shelves.Collections) != 1 || shelves.Collections[0].BookCount != 1 {
		t.Fatalf("取消收藏改变了书架归属: %+v", shelves)
	}
	oldShelf := env.getList(t, api+"?collection="+collection.CollectionID)
	if len(oldShelf.Data) != 1 || oldShelf.Data[0].BookID != epub || oldShelf.Data[0].Favorite {
		t.Fatalf("旧书架筛选或取消状态不符: %+v", oldShelf.Data)
	}
}

func TestBookFavoriteRequestGuards(t *testing.T) {
	target := "/api/v1/books/" + strings.Repeat("a", 32) + "/favorite"
	for _, tc := range []struct {
		name       string
		auth, csrf Middleware
		body       string
		status     int
	}{
		{"未认证", denyAuthMiddleware, allowAllMiddleware, "{\"favorite\":true}", http.StatusUnauthorized},
		{"缺 CSRF", allowAllMiddleware, denyCSRFMiddleware, "{\"favorite\":true}", http.StatusForbidden},
		{"未知书籍", allowAllMiddleware, allowAllMiddleware, "{\"favorite\":true}", http.StatusNotFound},
		{"未知书籍取消", allowAllMiddleware, allowAllMiddleware, "{\"favorite\":false}", http.StatusNotFound},
		{"缺少字段", allowAllMiddleware, allowAllMiddleware, "{}", http.StatusUnprocessableEntity},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := newLibraryHTTPEnv(t, readableTestValidator(), tc.auth, tc.csrf)
			response := env.request(http.MethodPut, target, []byte(tc.body), "application/json")
			if response.Code != tc.status {
				t.Fatalf("status = %d，期望 %d: %s", response.Code, tc.status, response.Body)
			}
		})
	}
}
