-- 087: payouts has had RLS enabled since 001 but never a single policy — every current read goes
-- through the service-role client, so this has been harmless, but it's an undocumented footgun: a
-- future anon/authenticated query would silently get zero rows instead of an explicit error.
-- Mirrors the promoter_payouts policy shape (organiser reads own; admin manages all).

DROP POLICY IF EXISTS "Organisers read own payouts" ON public.payouts;
CREATE POLICY "Organisers read own payouts" ON public.payouts
  FOR SELECT USING (
    organiser_id IN (SELECT id FROM public.organiser_profiles WHERE user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Admins manage payouts" ON public.payouts;
CREATE POLICY "Admins manage payouts" ON public.payouts
  FOR ALL USING (
    EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin')
  );
