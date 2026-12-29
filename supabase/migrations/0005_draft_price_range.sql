-- A draft may briefly hold a high price below the low price while someone is
-- typing. Autosave must not fail on that, so the rule moves out of the table:
-- validateIntake reports it as a blocking issue and submission refuses it.
alter table public.proposal_line_items drop constraint if exists proposal_line_items_check;
