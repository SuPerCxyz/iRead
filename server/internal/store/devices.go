package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

type Device struct {
	Kind      string `json:"kind"`
	BookID    string `json:"bookId,omitempty"`
	ExpiresAt string `json:"expiresAt,omitempty"`
	ID        string `json:"id"`
	Name      string `json:"name"`
	CreatedAt string `json:"createdAt"`
}

func (s *Store) Devices(ctx context.Context) ([]Device, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT id,name,created_at,kind,coalesce(book_id,''),coalesce(expires_at,'') FROM reading_devices ORDER BY created_at DESC,id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	devices := []Device{}
	for rows.Next() {
		var d Device
		if err := rows.Scan(&d.ID, &d.Name, &d.CreatedAt, &d.Kind, &d.BookID, &d.ExpiresAt); err != nil {
			return nil, err
		}
		devices = append(devices, d)
	}
	return devices, rows.Err()
}
func (s *Store) CreateDevice(ctx context.Context, d Device, digest string) error {
	_, err := s.db.ExecContext(ctx, "INSERT INTO reading_devices(id,name,created_at,token_digest,kind,book_id,expires_at) VALUES(?,?,?,?,?,nullif(?,''),nullif(?,''))", d.ID, d.Name, d.CreatedAt, digest, d.Kind, d.BookID, d.ExpiresAt)
	return err
}
func (s *Store) DeleteDevice(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, "DELETE FROM reading_devices WHERE id=?", id)
	return err
}
func (s *Store) DeviceDigest(ctx context.Context, id, kind string) (string, error) {
	var digest string
	err := s.db.QueryRowContext(ctx, "SELECT token_digest FROM reading_devices WHERE id=? AND kind=?", id, kind).Scan(&digest)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return digest, err
}

func (s *Store) HiddenFromDevice(ctx context.Context, bookID string) (bool, error) {
	var hidden bool
	err := s.db.QueryRowContext(ctx, `SELECT NOT EXISTS(SELECT 1 FROM active_books b WHERE b.id=? AND b.status='ready' AND NOT EXISTS(SELECT 1 FROM private_books p WHERE p.book_id=b.id))`, bookID).Scan(&hidden)
	return hidden, err
}

func (s *Store) SaveKOProgress(ctx context.Context, owner, document string, body []byte, now int64) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO kosync_progress(owner_id,document,body,updated_at)
 VALUES(?,?,?,?) ON CONFLICT(owner_id,document) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at`, owner, document, string(body), now)
	return err
}
func (s *Store) KOProgress(ctx context.Context, owner, document string) ([]json.RawMessage, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT body FROM kosync_progress WHERE owner_id=? AND (?='' OR document=?) ORDER BY updated_at DESC,document LIMIT 100", owner, document, document)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []json.RawMessage{}
	for rows.Next() {
		var body []byte
		if err := rows.Scan(&body); err != nil {
			return nil, err
		}
		items = append(items, json.RawMessage(body))
	}
	return items, rows.Err()
}
func (s *Store) KoboFormat(ctx context.Context, id string) (string, error) {
	var format string
	err := s.db.QueryRowContext(ctx, "SELECT format FROM active_books WHERE id=?", id).Scan(&format)
	return format, err
}
func (s *Store) RedeemKobo(ctx context.Context, digest, now string) (string, error) {
	var id string
	err := s.db.QueryRowContext(ctx, "DELETE FROM reading_devices WHERE kind='kobo' AND token_digest=? AND expires_at>? RETURNING book_id", digest, now).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}
