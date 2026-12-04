-- +goose Up
-- V5-6 review (V56-2): tokens of sessions that merely expired were deleted only when a
-- push was attempted. A periodic job calls this to delete every device and Live Activity
-- token whose session is no longer live by the realtime rule (LockOutboxRecipient).
-- +goose StatementBegin
CREATE FUNCTION sweep_push_tokens() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
DECLARE
  devices integer;
  activities integer;
BEGIN
  DELETE FROM push_devices d WHERE NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = d.session_id AND s.user_id = d.user_id
    AND s.revoked_at IS NULL AND NOT s.mfa_pending AND LEAST(s.idle_expires_at, s.absolute_expires_at) > clock_timestamp());
  GET DIAGNOSTICS devices = ROW_COUNT;
  DELETE FROM agent_run_live_activities l WHERE NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = l.session_id AND s.user_id = l.user_id
    AND s.revoked_at IS NULL AND NOT s.mfa_pending AND LEAST(s.idle_expires_at, s.absolute_expires_at) > clock_timestamp());
  GET DIAGNOSTICS activities = ROW_COUNT;
  RETURN devices + activities;
END;
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION sweep_push_tokens() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sweep_push_tokens() TO schoty_app;

-- +goose Down
DROP FUNCTION sweep_push_tokens();
