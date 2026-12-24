-- Requires V2 (elders.exit_date), V7 (institution fields) and V8 (profiles).
-- Adds one RPC. Does not delete data, alter tables or change existing RLS.
BEGIN;
CREATE OR REPLACE FUNCTION public.discharge_elder(p_elder_id text)
RETURNS public.elders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_org uuid;
  v_elder public.elders;
BEGIN
  SELECT p.org_id INTO v_org
  FROM public.profiles AS p
  WHERE p.id = auth.uid() AND p.role = 'admin';
  IF v_org IS NULL THEN
    RAISE EXCEPTION '仅机构管理员可办理出院' USING ERRCODE = '42501';
  END IF;

  UPDATE public.elders AS e
  SET exit_date = CURRENT_DATE, room = NULL, room_no = NULL, bed_no = NULL,
      updated_at = now()
  WHERE e.id = p_elder_id AND e.org_id = v_org AND e.exit_date IS NULL
    AND COALESCE(e.living_type, e.living) = '机构养老'
  RETURNING e.* INTO v_elder;

  IF NOT FOUND THEN
    RAISE EXCEPTION '老人不在本机构、未入住或已出院';
  END IF;
  RETURN v_elder;
END;
$$;
REVOKE ALL ON FUNCTION public.discharge_elder(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.discharge_elder(text) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
