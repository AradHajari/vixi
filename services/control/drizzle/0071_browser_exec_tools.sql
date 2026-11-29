-- hermes-agent v0.23.0 removed the classic browser tools (browser_navigate/snapshot/click/type/scroll/back/press/
-- get_images/vision/console): browser automation is browser_exec only. Teammates and delegations that listed any of
-- them get browser_exec instead (first-occurrence order kept, no duplicates); everything else in the list is untouched.
UPDATE "agents" SET "tools" = (
  SELECT array_agg(t ORDER BY first_ord) FROM (
    SELECT t, min(ord) AS first_ord FROM (
      SELECT CASE WHEN x IN ('browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type', 'browser_scroll',
                             'browser_back', 'browser_press', 'browser_get_images', 'browser_vision', 'browser_console')
                  THEN 'browser_exec' ELSE x END AS t, ord
      FROM unnest("tools") WITH ORDINALITY AS u(x, ord)) mapped
    GROUP BY t) deduped)
WHERE "tools" && ARRAY['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type', 'browser_scroll',
                       'browser_back', 'browser_press', 'browser_get_images', 'browser_vision', 'browser_console']::text[];--> statement-breakpoint
UPDATE "delegations" SET "tools" = (
  SELECT array_agg(t ORDER BY first_ord) FROM (
    SELECT t, min(ord) AS first_ord FROM (
      SELECT CASE WHEN x IN ('browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type', 'browser_scroll',
                             'browser_back', 'browser_press', 'browser_get_images', 'browser_vision', 'browser_console')
                  THEN 'browser_exec' ELSE x END AS t, ord
      FROM unnest("tools") WITH ORDINALITY AS u(x, ord)) mapped
    GROUP BY t) deduped)
WHERE "tools" && ARRAY['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type', 'browser_scroll',
                       'browser_back', 'browser_press', 'browser_get_images', 'browser_vision', 'browser_console']::text[];
