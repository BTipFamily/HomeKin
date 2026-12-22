-- ============================================================
-- Who voted for what is for the committee
-- ============================================================
--
-- 045 let the whole family read idea_votes because the page needed the count.
-- The count comes from idea_vote_counts(), which is security definer, so
-- nobody needs the rows for it. Now that the Ideas page lists voters by name
-- for the committee, everyone else reads only their own votes: enough to show
-- which ideas they picked and to take a vote back.
--
-- The family wall on this table (045) is restrictive, so it still applies.

drop policy "IdeaVotes: family can view" on idea_votes;

create policy "IdeaVotes: own votes, and the committee sees all" on idea_votes
  for select to authenticated
  using (
    member_id = (select get_my_member_id())
    or (select is_committee_role(get_my_role()))
  );
