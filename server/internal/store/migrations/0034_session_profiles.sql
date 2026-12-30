-- 旧会话不回填身份。仅保存登录时验证并清理过的展示字段。
CREATE TABLE session_profiles (
  session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK(method IN ('password', 'oidc')),
  name TEXT NOT NULL DEFAULT '' CHECK(length(name) <= 256),
  preferred_username TEXT NOT NULL DEFAULT '' CHECK(length(preferred_username) <= 256),
  avatar BLOB CHECK(avatar IS NULL OR (typeof(avatar) = 'blob' AND length(avatar) BETWEEN 1 AND 131072)),
  CHECK(method = 'oidc' OR (name = '' AND preferred_username = '' AND avatar IS NULL))
);

CREATE TRIGGER clear_revoked_session_profile AFTER UPDATE OF revoked_at ON sessions
WHEN NEW.revoked_at IS NOT NULL
BEGIN
  DELETE FROM session_profiles WHERE session_id = NEW.id;
END;
