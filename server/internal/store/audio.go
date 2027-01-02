package store

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"math"
	"time"
)

const chunkSize = 512 << 10

type Track struct {
	ID       int64   `json:"id"`
	Album    string  `json:"album"`
	Title    string  `json:"title"`
	Media    string  `json:"media"`
	Bytes    int64   `json:"bytes"`
	Seconds  float64 `json:"seconds"`
	Touched  int64   `json:"touched"`
	Archived bool    `json:"archived"`
}

func (s *Store) Tracks(ctx context.Context) ([]Track, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT id,album,title,media,bytes,seconds,touched,archived FROM audio_tracks ORDER BY album,id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	tracks := []Track{}
	for rows.Next() {
		var t Track
		if err = rows.Scan(&t.ID, &t.Album, &t.Title, &t.Media, &t.Bytes, &t.Seconds, &t.Touched, &t.Archived); err != nil {
			return nil, err
		}
		tracks = append(tracks, t)
	}
	return tracks, rows.Err()
}
func (s *Store) AddTrack(ctx context.Context, album, title, media string, r io.Reader) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var id int64
	if err = tx.QueryRowContext(ctx, "INSERT INTO audio_tracks(album,title,media) VALUES(?,?,?) RETURNING id", album, title, media).Scan(&id); err != nil {
		return err
	}
	b := make([]byte, chunkSize)
	size := 0
	for i := 0; ; i++ {
		n, e := io.ReadFull(r, b)
		if e == io.EOF {
			break
		}
		if e != nil && e != io.ErrUnexpectedEOF {
			return e
		}
		if _, err = tx.ExecContext(ctx, "INSERT INTO audio_chunks VALUES (?,?,?)", id, i, b[:n]); err != nil {
			return err
		}
		size += n
	}
	if size < 16 {
		return io.ErrUnexpectedEOF
	}
	if _, err = tx.ExecContext(ctx, "UPDATE audio_tracks SET bytes=? WHERE id=?", size, id); err != nil {
		return err
	}
	return tx.Commit()
}
func (s *Store) ChangeTrack(ctx context.Context, t Track, action string) error {
	var err error
	var result sql.Result
	switch action {
	case "seek":
		if t.Seconds < 0 || t.Seconds > 1e7 || math.IsNaN(t.Seconds) {
			return ErrHubInput
		}
		result, err = s.db.ExecContext(ctx, "UPDATE audio_tracks SET seconds=?,touched=? WHERE id=? AND archived=0", t.Seconds, time.Now().UnixMilli(), t.ID)
	case "archive":
		result, err = s.db.ExecContext(ctx, "UPDATE audio_tracks SET archived=? WHERE id=?", t.Archived, t.ID)
	case "rename":
		if t.Album == "" || t.Title == "" || len(t.Album)+len(t.Title) > 1024 {
			return ErrHubInput
		}
		result, err = s.db.ExecContext(ctx, "UPDATE audio_tracks SET title=?,album=? WHERE id=?", t.Title, t.Album, t.ID)
	default:
		return ErrHubInput
	}
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if n != 1 {
		return ErrHubInput
	}
	return err
}

type TrackReader struct {
	ctx  context.Context
	s    *Store
	id   int64
	buf  []byte
	part int64
}

func (s *Store) Audio(ctx context.Context, id int64) (*io.SectionReader, string, error) {
	var size int64
	var media string
	if err := s.db.QueryRowContext(ctx, "SELECT bytes,media FROM audio_tracks WHERE id=? AND archived=0", id).Scan(&size, &media); err != nil {
		return nil, "", err
	}
	return io.NewSectionReader(&TrackReader{ctx: ctx, s: s, id: id, part: -1}, 0, size), media, nil
}
func (t *TrackReader) ReadAt(b []byte, off int64) (int, error) {
	n := 0
	for n < len(b) {
		idx := off / chunkSize
		if t.part != idx {
			if err := t.s.db.QueryRowContext(t.ctx, "SELECT data FROM audio_chunks WHERE track=? AND part=?", t.id, idx).Scan(&t.buf); err != nil {
				return n, err
			}
			t.part = idx
		}
		if int64(len(t.buf)) <= off%chunkSize {
			return n, errors.New("invalid audio chunk")
		}
		m := copy(b[n:], t.buf[off%chunkSize:])
		off += int64(m)
		n += m
	}
	return n, nil
}
