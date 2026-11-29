-- AI teammates: assigning a Space is the grant (CONTRACT §1.3). agents.space_ids keeps narrowing; each assigned
-- non-company Space now also holds a reader row for the agent user. Backfill: only Spaces the teammate's owner holds
-- the space key for (direct row, a group incl. parents, or the org row for non-guests); the rest leave space_ids so
-- access never widens beyond the owner. Upload documents carry the Space audience in acl_users, so the new readers are
-- stamped onto them here (what the space-acl job would do), with no manual step.
-- An empty space_ids means "no narrowing" (org-wide Spaces), so a teammate whose every assigned Space is dropped would
-- widen; spaces_none marks that state ("reads no Spaces") instead, here and whenever the server trims a teammate's list.
ALTER TABLE "agents" ADD COLUMN "spaces_none" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE TEMP TABLE _agent_space AS
SELECT a.user_id AS agent_id, sid AS space_id, s.kind,
  (s.kind <> 'personal'
   AND EXISTS (SELECT 1 FROM memberships ow WHERE ow.org_id = a.org_id AND ow.user_id = a.owner_id AND ow.status = 'active')
   AND EXISTS (
    SELECT 1 FROM space_members m
     WHERE m.space_id = sid AND (
       (m.principal_type = 'user' AND m.principal_id = a.owner_id)
       OR (m.principal_type = 'group' AND m.principal_id IN (
         WITH RECURSIVE mine AS (
           SELECT g.id, g.parent_id FROM groups g JOIN group_members gm ON gm.group_id = g.id WHERE gm.user_id = a.owner_id AND g.org_id = a.org_id
           UNION SELECT p.id, p.parent_id FROM groups p JOIN mine ON p.id = mine.parent_id
         ) SELECT id FROM mine))
       OR (m.principal_type = 'org' AND m.principal_id = a.org_id AND EXISTS (
         SELECT 1 FROM memberships om WHERE om.org_id = a.org_id AND om.user_id = a.owner_id AND om.status = 'active' AND om.role NOT IN ('guest', 'guardian')))))
  ) AS owner_reads
FROM agents a CROSS JOIN LATERAL unnest(a.space_ids) AS sid
JOIN spaces s ON s.id = sid AND s.org_id = a.org_id
WHERE a.stage <> 'retired';--> statement-breakpoint
UPDATE agents a SET space_ids = k.ids, spaces_none = cardinality(k.ids) = 0
FROM (SELECT b.user_id, coalesce((
  SELECT array_agg(x ORDER BY ord) FROM unnest(b.space_ids) WITH ORDINALITY AS u(x, ord)
   WHERE EXISTS (SELECT 1 FROM _agent_space t WHERE t.agent_id = b.user_id AND t.space_id = x AND t.owner_reads)), '{}') AS ids
  FROM agents b WHERE b.stage <> 'retired' AND cardinality(b.space_ids) > 0) k
WHERE a.user_id = k.user_id AND k.ids IS DISTINCT FROM a.space_ids;--> statement-breakpoint
CREATE TEMP TABLE _agent_grant (space_id uuid NOT NULL, ids uuid[] NOT NULL);--> statement-breakpoint
WITH ins AS (
  INSERT INTO space_members (space_id, principal_type, principal_id, role)
  SELECT space_id, 'user', agent_id, 'reader' FROM _agent_space WHERE owner_reads AND kind <> 'company'
  ON CONFLICT DO NOTHING RETURNING space_id, principal_id
) INSERT INTO _agent_grant SELECT space_id, array_agg(principal_id) FROM ins GROUP BY space_id;--> statement-breakpoint
UPDATE documents d SET
  acl_users = ARRAY(SELECT DISTINCT x FROM unnest(d.acl_users || g.ids) x ORDER BY x),
  source_acl = CASE WHEN d.source_acl IS NULL THEN NULL ELSE jsonb_set(d.source_acl, '{userIds}',
    to_jsonb(ARRAY(SELECT DISTINCT x FROM unnest(ARRAY(SELECT jsonb_array_elements_text(coalesce(d.source_acl->'userIds', '[]'::jsonb)))::uuid[] || g.ids) x ORDER BY x))) END
FROM _agent_grant g, sources src
WHERE src.id = d.source_id AND src.provider = 'upload' AND src.space_id = g.space_id AND d.deleted_at IS NULL;--> statement-breakpoint
UPDATE chunks c SET acl_users = d.acl_users
FROM documents d, sources src, _agent_grant g
WHERE c.document_id = d.id AND src.id = d.source_id AND src.provider = 'upload' AND src.space_id = g.space_id AND d.deleted_at IS NULL;--> statement-breakpoint
DROP TABLE _agent_space;--> statement-breakpoint
DROP TABLE _agent_grant;
