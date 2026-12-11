'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import styles from './page.module.css';

interface ProfileRow {
  id: string;
  email: string | null;
  display_name: string | null;
  city: string | null;
  created_at: string | null;
  member_since: string | null;
  member_short_code: string | null;
  tier: string | null;
  points: number | null;
  rave_points: number | null;
  is_admin: boolean | null;
  marketing_consent: boolean | null;
}

type SortKey = 'created_at' | 'display_name' | 'points';

export default function AdminProfilesPage() {
  const { user, isLoading: authLoading } = useAuth();
  const router = useRouter();

  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('created_at');

  const fetchProfiles = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch('/api/admin/profiles', {
        headers: { Authorization: `Bearer ${session?.access_token || ''}` },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to fetch profiles');
      }
      setProfiles(await res.json());
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authLoading && (!user || !user.isAdmin)) {
      router.push('/');
    } else if (user?.isAdmin) {
      fetchProfiles();
    }
  }, [user, authLoading, router, fetchProfiles]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = profiles.filter(p => {
      if (!q) return true;
      return [p.display_name, p.email, p.city, p.member_short_code, p.tier]
        .some(v => (v || '').toLowerCase().includes(q));
    });
    return [...list].sort((a, b) => {
      if (sortKey === 'display_name') return (a.display_name || '').localeCompare(b.display_name || '');
      if (sortKey === 'points') return (b.points ?? 0) - (a.points ?? 0);
      return (b.created_at || '').localeCompare(a.created_at || '');
    });
  }, [profiles, search, sortKey]);

  const fmtDate = (d: string | null) => (d ? new Date(d).toLocaleDateString('nb-NO') : '–');

  if (authLoading || !user?.isAdmin) return null;

  return (
    <div className={styles.page}>
      <div className={styles.container}>
        <header className={styles.header}>
          <div>
            <Link href="/admin" className={styles.back}>← Back to Dashboard</Link>
            <h1 className={styles.title}>Profiles</h1>
          </div>
          <button onClick={fetchProfiles} className={styles.button}>Refresh Data</button>
        </header>

        {error && <div className={styles.alert}>{error}</div>}

        <div className={styles.controls}>
          <input
            type="text"
            placeholder="Search by name, email, city, member code or tier..."
            className={styles.input}
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          <select className={styles.select} value={sortKey} onChange={e => setSortKey(e.target.value as SortKey)}>
            <option value="created_at">Newest first</option>
            <option value="display_name">Name A–Z</option>
            <option value="points">Most points</option>
          </select>
        </div>

        <div className={styles.summary}>
          {loading ? 'Loading...' : `${visible.length} of ${profiles.length} profiles · ${profiles.filter(p => p.marketing_consent).length} with marketing consent`}
        </div>

        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>City</th>
                <th>Member code</th>
                <th>Tier</th>
                <th>Points</th>
                <th>RP</th>
                <th>Marketing</th>
                <th>Registered</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(p => (
                <tr key={p.id}>
                  <td>
                    <Link href={`/profile/${p.id}`} className={styles.link}>{p.display_name || '(no name)'}</Link>
                    {p.is_admin && <span className={styles.adminBadge}>ADMIN</span>}
                  </td>
                  <td>{p.email || '–'}</td>
                  <td>{p.city || '–'}</td>
                  <td className={styles.mono}>{p.member_short_code || '–'}</td>
                  <td>{p.tier || '–'}</td>
                  <td>{p.points ?? 0}</td>
                  <td>{p.rave_points ?? 0}</td>
                  <td>{p.marketing_consent ? '✓' : '×'}</td>
                  <td>{fmtDate(p.created_at)}</td>
                </tr>
              ))}
              {!loading && visible.length === 0 && (
                <tr><td colSpan={9} className={styles.empty}>No profiles match.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
