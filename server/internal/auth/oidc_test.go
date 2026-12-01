package auth

import "testing"

func TestOIDCCallbackURLOmitsOnlyDefaultPort(t *testing.T) {
	for _, test := range []struct {
		origin   string
		expected string
	}{
		{"https://read.example.invalid:443", "https://read.example.invalid"},
		{"https://read.example.invalid:8443", "https://read.example.invalid:8443"},
		{"https://[::1]:443", "https://[::1]"},
		{"http://[::1]:80", "http://[::1]"},
		{"http://[::1]:8180", "http://[::1]:8180"},
	} {
		t.Run(test.origin, func(t *testing.T) {
			app, err := NewOIDC(OIDCConfig{
				Issuer: "https://id.example.invalid", ClientID: "client", ClientSecret: "synthetic", Subject: "subject",
			}, test.origin, true)
			if err != nil {
				t.Fatal(err)
			}
			if app.redirectURL != test.expected+OIDCCallbackPath {
				t.Fatalf("回调 URL = %q", app.redirectURL)
			}
		})
	}
}
