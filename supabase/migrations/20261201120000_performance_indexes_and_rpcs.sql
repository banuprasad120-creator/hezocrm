-- =========================================================
-- PERFORMANCE INDEXES & AGGREGATE RPCS (HEZO CRM)
-- =========================================================

-- 1. High-impact composite indexes for 38k+ leads & 14k+ call_history rows
CREATE INDEX IF NOT EXISTS idx_call_history_company_called
  ON public.call_history (company_id, called_at DESC);

CREATE INDEX IF NOT EXISTS idx_call_history_company_result_called
  ON public.call_history (company_id, call_result, called_at DESC);

CREATE INDEX IF NOT EXISTS idx_leads_company_folder_created
  ON public.leads (company_id, folder_date, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_leads_company_created_desc
  ON public.leads (company_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_leads_assigned_order
  ON public.leads (assigned_to, assigned_at DESC NULLS LAST, folder_date DESC);

CREATE INDEX IF NOT EXISTS idx_leads_company_folder_status
  ON public.leads (company_id, folder_date, status);

CREATE INDEX IF NOT EXISTS idx_follow_ups_emp_done_date
  ON public.follow_ups (employee_id, is_done, follow_up_date);

CREATE INDEX IF NOT EXISTS idx_user_roles_company_role
  ON public.user_roles (company_id, role, user_id);

-- 2. Single-query Daily Folder Stats RPC (replaces 6 separate count queries every 5s)
CREATE OR REPLACE FUNCTION public.get_daily_folder_stats(
  p_company_id uuid,
  p_folder_date date
)
RETURNS TABLE (
  total bigint,
  assigned bigint,
  unassigned bigint,
  called bigint,
  pending bigint,
  high_waiting bigint,
  med_waiting bigint,
  low_waiting bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    COUNT(*)::bigint AS total,
    COUNT(*) FILTER (WHERE l.assigned_to IS NOT NULL)::bigint AS assigned,
    COUNT(*) FILTER (WHERE l.assigned_to IS NULL)::bigint AS unassigned,
    COUNT(*) FILTER (WHERE l.status NOT IN ('New', 'Assigned'))::bigint AS called,
    COUNT(*) FILTER (WHERE l.status IN ('New', 'Assigned'))::bigint AS pending,
    COUNT(*) FILTER (WHERE l.assigned_to IS NULL AND l.status = 'New' AND l.priority = 'HIGH')::bigint AS high_waiting,
    COUNT(*) FILTER (WHERE l.assigned_to IS NULL AND l.status = 'New' AND l.priority = 'MEDIUM')::bigint AS med_waiting,
    COUNT(*) FILTER (WHERE l.assigned_to IS NULL AND l.status = 'New' AND l.priority = 'LOW')::bigint AS low_waiting
  FROM public.leads l
  WHERE l.company_id = p_company_id
    AND l.folder_date = p_folder_date
    AND (auth.uid() IS NULL OR private.is_super_admin() OR p_company_id = private.current_company_id());
$$;

REVOKE ALL ON FUNCTION public.get_daily_folder_stats(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_daily_folder_stats(uuid, date) TO authenticated, service_role;

-- 3. Single-query Folder Overview RPC (replaces N+1 count queries on /folders)
CREATE OR REPLACE FUNCTION public.get_folder_overview(
  p_company_id uuid,
  p_limit integer DEFAULT 24
)
RETURNS TABLE (
  folder_date date,
  lead_count bigint,
  assigned_count bigint,
  called_count bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    l.folder_date,
    COUNT(*)::bigint AS lead_count,
    COUNT(*) FILTER (WHERE l.assigned_to IS NOT NULL)::bigint AS assigned_count,
    COUNT(*) FILTER (WHERE l.status NOT IN ('New', 'Assigned'))::bigint AS called_count
  FROM public.leads l
  WHERE l.company_id = p_company_id
    AND l.folder_date IS NOT NULL
    AND (auth.uid() IS NULL OR private.is_super_admin() OR p_company_id = private.current_company_id())
  GROUP BY l.folder_date
  ORDER BY l.folder_date DESC
  LIMIT GREATEST(1, COALESCE(p_limit, 24));
$$;

REVOKE ALL ON FUNCTION public.get_folder_overview(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_folder_overview(uuid, integer) TO authenticated, service_role;

ANALYZE public.leads;
ANALYZE public.call_history;
ANALYZE public.follow_ups;
ANALYZE public.user_roles;
