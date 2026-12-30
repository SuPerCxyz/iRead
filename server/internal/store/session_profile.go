package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// SessionProfile 仅供展示，不参与认证。Avatar 只在专用请求中读取。
type SessionProfile struct {
	Method            string
	Name              string
	PreferredUsername string
	HasAvatar         bool
	Avatar            []byte
}

func (s *Store) GetSessionProfile(ctx context.Context, id string, now time.Time, includeAvatar bool) (SessionProfile, error) {
	var p SessionProfile
	stamp := formatAuthTime(now)
	err := s.db.QueryRowContext(ctx, `
 SELECT p.method, p.name, p.preferred_username, p.avatar IS NOT NULL,
        CASE WHEN ? THEN p.avatar END
 FROM session_profiles p JOIN sessions s ON s.id=p.session_id
 WHERE s.id=? AND s.revoked_at IS NULL AND s.idle_expires_at>? AND s.absolute_expires_at>?`,
		includeAvatar, id, stamp, stamp).Scan(&p.Method, &p.Name, &p.PreferredUsername, &p.HasAvatar, &p.Avatar)
	if errors.Is(err, sql.ErrNoRows) {
		return SessionProfile{}, nil
	}
	if err != nil {
		return SessionProfile{}, fmt.Errorf("读取会话资料失败: %w", err)
	}
	return p, nil
}

// DeleteExpiredSessionProfiles 仅处理过期或已撤销的资料，保留会话记录。
// 请求路径限定单个会话，只有启动和周期清理传空 ID。
func (s *Store) DeleteExpiredSessionProfiles(ctx context.Context, now time.Time, id string) error {
	stamp := formatAuthTime(now)
	query := `DELETE FROM session_profiles WHERE EXISTS (
 SELECT 1 FROM sessions s WHERE s.id=session_profiles.session_id AND
 (s.revoked_at IS NOT NULL OR s.idle_expires_at<=? OR s.absolute_expires_at<=?))`
	if id != "" {
		_, err := s.db.ExecContext(ctx, query+" AND session_id=?", stamp, stamp, id)
		return err
	}
	_, err := s.db.ExecContext(ctx, query, stamp, stamp)
	return err
}
