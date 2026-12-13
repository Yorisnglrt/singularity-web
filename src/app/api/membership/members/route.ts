import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { LEADERBOARD_ENABLED } from '@/lib/membership';

export const dynamic = 'force-dynamic';

/**
 * Crew profiles left off the leaderboard (admins are excluded by is_admin).
 * Profiles have no crew flag, so they are listed by id.
 */
const CREW_PROFILE_IDS = new Set([
  'cb5abecd-7651-4cf4-8244-c2fc9d31eb07', // Yori
  '3a2b1347-b726-4bda-9690-b710ae6e3534', // Hany B
  '35f02b36-d18a-4352-87d4-e44dc8048b85', // Jakub Yaghi (Yakub)
  '226b9c52-4152-49eb-9f9a-f145f44c1db5', // Dominika
]);

/** Test accounts, also left off. */
const TEST_PROFILE_IDS = new Set([
  '5e57b72f-f3c8-46a9-a4b2-8a69b19b8995', // siri1
]);

/** Member list for signed-in members. Returns names and join dates only. */
export async function GET(req: Request) {
  if (!LEADERBOARD_ENABLED) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    process.env.SUPABASE_SERVICE_ROLE_KEY || ''
  );

  const authHeader = req.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const { data: { user }, error: authError } = await supabase.auth.getUser(authHeader.slice(7));
  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { data, error } = await supabase
    .from('profiles')
    .select('id, display_name, member_since, created_at')
    .not('is_admin', 'is', true)
    .order('member_since', { ascending: true, nullsFirst: false });

  if (error) {
    console.error('[members] query failed:', error.message);
    return NextResponse.json({ error: 'Failed to load members' }, { status: 500 });
  }

  return NextResponse.json({
    members: (data || [])
      .filter((p) => !CREW_PROFILE_IDS.has(p.id) && !TEST_PROFILE_IDS.has(p.id))
      .map((p) => ({
        name: p.display_name || 'Member',
        since: p.member_since || p.created_at,
      })),
  });
}
