-- +goose Up
-- Instance administrators can discover every organization (and then join one, which is audited).
-- Pre-scope SELECT only; an organization scope still takes precedence, as for member_discovery.
CREATE POLICY admin_discovery ON organizations FOR SELECT TO schoty_app USING (
  NULLIF(current_setting('schoty.org_id', true), '') IS NULL
  AND EXISTS (SELECT FROM users u WHERE u.id = NULLIF(current_setting('schoty.user_id', true), '')::uuid
              AND u.is_instance_admin AND u.status = 'active')
);

-- +goose Down
DROP POLICY admin_discovery ON organizations;
