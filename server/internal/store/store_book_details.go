package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

type PersonalBookReview struct {
	Rating *int64  `json:"rating"`
	Review *string `json:"review"`
}

type PersonalBookReviewPatch struct {
	PersonalBookReview
	RatingSupplied bool
	ReviewSupplied bool
}

type BookCompletionEvidence struct {
	At     time.Time
	Source string
}

type BookDetailsActivity struct {
	TotalSeconds   int64
	LastCompletion *BookCompletionEvidence
}

func (s *Store) GetBookDetailsActivity(ctx context.Context, bookID string) (PersonalBookReview, BookDetailsActivity, error) {
	var activity BookDetailsActivity
	var rating sql.NullInt64
	var review, completedAt, source sql.NullString
	err := s.db.QueryRowContext(ctx, `
		SELECT r.rating, r.review, c.completed_at, c.source, (
			SELECT COALESCE(SUM(duration_seconds), 0) FROM reading_sessions WHERE book_id = b.id
		)
		FROM books b
		LEFT JOIN book_reviews r ON r.book_id = b.id
		LEFT JOIN reading_completions c ON c.id = (
			SELECT id FROM reading_completions WHERE book_id = b.id
			ORDER BY completed_at DESC, id DESC LIMIT 1
		)
		WHERE b.id = ?`, bookID).Scan(&rating, &review, &completedAt, &source, &activity.TotalSeconds)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrBookNotFound
	}
	if err != nil {
		return PersonalBookReview{}, BookDetailsActivity{}, err
	}
	if completedAt.Valid {
		at, err := parseStoreTime(completedAt.String)
		if err != nil {
			return PersonalBookReview{}, BookDetailsActivity{}, err
		}
		activity.LastCompletion = &BookCompletionEvidence{At: at, Source: source.String}
	}
	return PersonalBookReview{Rating: int64Ptr(rating), Review: stringPtr(review)}, activity, nil
}

func (s *Store) PatchPersonalBookReview(ctx context.Context, bookID string, patch PersonalBookReviewPatch) (PersonalBookReview, error) {
	var rating sql.NullInt64
	var review sql.NullString
	err := s.db.QueryRowContext(ctx, `
		INSERT INTO book_reviews (book_id, rating, review)
		SELECT id, ?, ? FROM books WHERE id = ?
		ON CONFLICT(book_id) DO UPDATE SET
			rating = CASE WHEN ? THEN excluded.rating ELSE book_reviews.rating END,
			review = CASE WHEN ? THEN excluded.review ELSE book_reviews.review END
		RETURNING rating, review`,
		patch.Rating, patch.Review, bookID, patch.RatingSupplied, patch.ReviewSupplied).Scan(&rating, &review)
	if errors.Is(err, sql.ErrNoRows) {
		return PersonalBookReview{}, ErrBookNotFound
	}
	return PersonalBookReview{Rating: int64Ptr(rating), Review: stringPtr(review)}, err
}

type ReadingLogCursor struct {
	EndedAt   time.Time
	SessionID string
}

func (s *Store) ListBookReadingLog(ctx context.Context, bookID string, after *ReadingLogCursor, limit int) ([]ReadingSession, error) {
	query := `SELECT ` + readingSessionColumns + ` FROM reading_sessions WHERE book_id = ?`
	args := []any{bookID}
	if after != nil {
		query += ` AND (ended_at, session_id) < (?, ?)`
		args = append(args, formatStoreTime(after.EndedAt), after.SessionID)
	}
	query += ` ORDER BY ended_at DESC, session_id DESC LIMIT ?`
	rows, err := s.db.QueryContext(ctx, query, append(args, limit)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	sessions := make([]ReadingSession, 0, limit)
	for rows.Next() {
		session, err := scanReadingSession(rows)
		if err != nil {
			return nil, err
		}
		sessions = append(sessions, session)
	}
	return sessions, rows.Err()
}

type RelatedBook struct {
	BookID          string
	Title           string
	IndexVersion    int64
	CoverResourceID *string
	Reasons         []string
}

func (s *Store) ListRelatedBooks(ctx context.Context, bookID string) ([]RelatedBook, error) {
	rows, err := s.db.QueryContext(ctx, `
		WITH source AS (
			SELECT b.id, trim(COALESCE(m.series, '')) AS series, m.authors_json AS authors
			FROM books b LEFT JOIN book_metadata m ON m.book_id = b.id WHERE b.id = ?
		), shared_shelves AS (
			SELECT DISTINCT others.book_id FROM collection_books own
			JOIN collection_books others ON others.collection_id = own.collection_id
			WHERE own.book_id = (SELECT id FROM source)
		), matches AS (
			SELECT b.id, b.display_title, b.index_version, m.cover_resource_id,
				source.series <> '' AND lower(trim(COALESCE(m.series, ''))) = lower(source.series) AS same_series,
				EXISTS (
					SELECT 1 FROM json_each(source.authors) a JOIN json_each(m.authors_json) other
						ON lower(trim(a.value)) = lower(trim(other.value))
					WHERE a.type = 'text' AND other.type = 'text' AND trim(a.value) <> ''
				) AS same_author,
				b.id IN (SELECT book_id FROM shared_shelves) AS same_shelf
			FROM active_books b LEFT JOIN book_metadata m ON m.book_id = b.id CROSS JOIN source
			WHERE b.id <> source.id
		)
		SELECT id, display_title, index_version, cover_resource_id, same_series, same_author, same_shelf
		FROM matches WHERE same_series OR same_author OR same_shelf
		ORDER BY same_series DESC, same_author DESC, same_shelf DESC, display_title COLLATE NOCASE, id
		LIMIT 6`, bookID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]RelatedBook, 0, 6)
	for rows.Next() {
		var book RelatedBook
		var cover sql.NullString
		var series, author, shelf bool
		if err := rows.Scan(&book.BookID, &book.Title, &book.IndexVersion, &cover, &series, &author, &shelf); err != nil {
			return nil, err
		}
		book.CoverResourceID = stringPtr(cover)
		if series {
			book.Reasons = append(book.Reasons, "series")
		}
		if author {
			book.Reasons = append(book.Reasons, "author")
		}
		if shelf {
			book.Reasons = append(book.Reasons, "shelf")
		}
		items = append(items, book)
	}
	return items, rows.Err()
}
