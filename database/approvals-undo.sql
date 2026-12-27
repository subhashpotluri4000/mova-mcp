-- Takes approvals.sql out again, with every draft and the whole activity log. Changes already approved stay in MOVA.
set local lock_timeout = '5s';
drop function public.mcp_decide, public.mcp_propose, public.mcp_log, private.mcp_close, private.mcp_set_result;
drop table public.mcp_actions, public.mcp_audit;
drop function private.mcp_audit_is_final;
