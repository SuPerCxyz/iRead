package httpapi

import (
	"crypto/sha256"
	"encoding/base64"
	"html"
	"io"
	"net/http"
)

const koboCSS = `body{max-width:28rem;margin:8vh auto;padding:0 1rem;font:1.1rem/1.6 sans-serif;color:#181818;background:white}input,button{box-sizing:border-box;display:block;width:100%;margin:.6rem 0 1rem;padding:.65rem;font:inherit;border:2px solid currentColor;border-radius:.3rem}button{background:#181818;color:white}input:focus,button:focus{outline:3px solid #444;outline-offset:3px}[role=alert]{padding:.7rem;border:2px solid;font-weight:bold}`

var koboPolicy = func() string {
	hash := sha256.Sum256([]byte(koboCSS))
	return "default-src 'none'; style-src 'sha256-" + base64.StdEncoding.EncodeToString(hash[:]) + "'; form-action 'self'; frame-ancestors 'none'"
}()

func writeKoboForm(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	notice := ""
	if message != "" {
		notice = `<p role="alert">` + html.EscapeString(message) + "</p>"
	}
	_, _ = io.WriteString(w, `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>iRead 配送</title><style>`+koboCSS+`</style></head><body><main><h1>iRead 取书</h1>`+notice+`<form action="/kobo" method="post"><label for="code">单书下载码</label><input id="code" name="code" type="password" maxlength="16" autocomplete="off" required><button>下载原件</button></form><p>在 iRead 的图书详情中找到「Kobo 浏览器取书」，生成一次性取书码。</p><p>15 分钟内有效，使用后失效。下载中断时请重新生成。</p></main></body></html>`)
}
