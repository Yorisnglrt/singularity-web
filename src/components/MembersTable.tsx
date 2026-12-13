'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { formatMembershipMonths, LEADERBOARD_ENABLED } from '@/lib/membership';

type Member = { name: string; since: string };

const cell = { padding: '0.6rem 0.5rem', borderBottom: '1px solid rgba(0, 255, 178, 0.1)', textAlign: 'left' as const };

const PREVIEW_COUNT = 7;

export default function MembersTable() {
  return LEADERBOARD_ENABLED ? <Leaderboard /> : null;
}

function Leaderboard() {
  const [expanded, setExpanded] = useState(false);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) return;
        const res = await fetch('/api/membership/members', {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        if (!res.ok) throw new Error(String(res.status));
        setMembers((await res.json()).members);
      } catch {
        setFailed(true);
      }
    })();
  }, []);

  return (
    <section style={{ marginTop: 'var(--space-8)', overflowX: 'auto' }}>
      <h2 style={{ fontFamily: 'var(--font-heading)', fontSize: 'var(--text-2xl)', color: '#fff' }}>Leaderboard</h2>
      {failed ? (
        <p>Could not load members.</p>
      ) : !members ? (
        <p>↻ Loading...</p>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--text-sm)' }}>
          <thead>
            <tr>
              <th style={cell}>#</th>
              <th style={cell}>Name</th>
              <th style={cell}>Member since</th>
              <th style={cell}>Member for</th>
            </tr>
          </thead>
          <tbody>
            {(expanded ? members : members.slice(0, PREVIEW_COUNT)).map((m, i) => (
              <tr key={i}>
                <td style={cell}>{i + 1}</td>
                <td style={cell}>{m.name}</td>
                <td style={cell}>{new Date(m.since).toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                <td style={cell}>{formatMembershipMonths(m.since)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {members && members.length > PREVIEW_COUNT && (
        <div style={{ marginTop: '1rem', textAlign: 'center' }}>
          <button type="button" className="btn btn-primary" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
            {expanded ? 'Show less' : `Show all (${members.length})`}
          </button>
        </div>
      )}
    </section>
  );
}

export function JoinLeaderboard({ onJoin }: { onJoin: () => void }) {
  if (!LEADERBOARD_ENABLED) return null;

  return (
    <section style={{ marginTop: 'var(--space-8)', textAlign: 'center' }}>
      <h2 style={{ fontFamily: 'var(--font-heading)', fontSize: 'var(--text-2xl)', color: '#fff', marginBottom: '1rem' }}>Join the leaderboard</h2>
      <button type="button" className="btn btn-primary" onClick={onJoin}>Create Rave Pass</button>
    </section>
  );
}
