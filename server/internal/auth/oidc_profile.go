package auth

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"io"
	"mime"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/image/draw"
)

// OIDCProfile 仅用于展示。不要保存令牌、原始图片地址或 Subject。
type OIDCProfile struct {
	Name              string
	PreferredUsername string
	Avatar            []byte
}

const (
	maxAvatarBytes = 1 << 20
	maxAvatarEdge  = 2048
	avatarSize     = 128
	avatarTimeout  = 1500 * time.Millisecond
)

var pocketIDSubject = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)

func displayText(value any) string {
	text, _ := value.(string)
	var out strings.Builder
	for _, r := range text {
		if unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
			continue
		}
		out.WriteRune(r)
		if out.Len() >= 256 {
			break
		}
	}
	return strings.TrimSpace(out.String())
}

func (a *OIDC) profile(ctx context.Context, token *oidc.IDToken) OIDCProfile {
	// Pocket ID 将 profile 声明直接放入签名 ID Token，无需将访问令牌转发到其他端点。
	var claims struct {
		Name     any `json:"name"`
		Username any `json:"preferred_username"`
		Picture  any `json:"picture"`
	}
	if token.Claims(&claims) != nil {
		return OIDCProfile{}
	}
	profile := OIDCProfile{Name: displayText(claims.Name), PreferredUsername: displayText(claims.Username)}
	picture, _ := claims.Picture.(string)
	if picture != "" && pocketIDSubject.MatchString(token.Subject) {
		expected := strings.TrimRight(a.config.Issuer, "/") + "/api/users/" + token.Subject + "/profile-picture.png"
		if picture == expected {
			profile.Avatar = a.fetchAvatar(ctx, expected)
		}
	}
	return profile
}

func (a *OIDC) fetchAvatar(ctx context.Context, endpoint string) []byte {
	ctx, cancel := context.WithTimeout(ctx, avatarTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil
	}
	// 公开图片路径只接受新建的无凭据请求，沿用禁止重定向和响应上限的客户端。
	req.Header.Set("Accept", "image/png")
	res, err := a.client.Do(req)
	if err != nil {
		return nil
	}
	defer res.Body.Close()
	media, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if res.StatusCode != http.StatusOK || media != "image/png" || res.ContentLength > maxAvatarBytes {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxAvatarBytes+1))
	if err != nil || len(data) > maxAvatarBytes {
		return nil
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width > maxAvatarEdge || cfg.Height > maxAvatarEdge {
		return nil
	}
	src, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return nil
	}
	side := min(cfg.Width, cfg.Height)
	left, top := (cfg.Width-side)/2, (cfg.Height-side)/2
	size := min(avatarSize, side)
	dst := image.NewRGBA(image.Rect(0, 0, size, size))
	draw.ApproxBiLinear.Scale(dst, dst.Bounds(), src, image.Rect(left, top, left+side, top+side), draw.Src, nil)
	var out bytes.Buffer
	if png.Encode(&out, dst) != nil {
		return nil
	}
	return out.Bytes()
}
