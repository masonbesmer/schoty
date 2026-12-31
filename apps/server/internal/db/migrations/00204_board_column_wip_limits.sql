-- +goose Up
-- ADR 0209: a board column may carry a work-in-progress limit, how many cards it should hold at most. Advisory: a move into a
-- full column is still made; the board and the move's answer say that the column is over its limit. NULL: no limit.
ALTER TABLE board_columns ADD COLUMN wip_limit integer CHECK (wip_limit BETWEEN 1 AND 999);

-- +goose Down
ALTER TABLE board_columns DROP COLUMN wip_limit;
