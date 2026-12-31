-- Keep the immutable flock ledger and original name; hide removed test/mistaken flocks from operations.
ALTER TABLE farm.flocks ADD COLUMN IF NOT EXISTS removed_at timestamptz,
  ADD COLUMN IF NOT EXISTS removed_name varchar(60), ADD COLUMN IF NOT EXISTS removed_reason varchar(300), ADD COLUMN IF NOT EXISTS removed_by integer;
