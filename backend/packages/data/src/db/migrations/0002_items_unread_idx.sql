-- The live items without `read: true`. Counting the unread mail reads only these instead of decompressing the
-- properties of every email; a statement uses the index only when it repeats this predicate.
CREATE INDEX items_unread_idx ON public.items USING btree (tenant_id, database_id, id)
  WHERE deleted_at IS NULL AND NOT COALESCE(properties -> 'read' = 'true'::jsonb, false);
