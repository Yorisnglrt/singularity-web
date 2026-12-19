'use client';

import { createContext, useContext, useState, useEffect, useCallback, useRef, ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';

import { User } from '@/data/profiles';
export type { User };
import { normalizeProfile } from '@/lib/data-normalization';

export interface EventInteraction {
  eventId: string;
  action: 'like' | 'interested' | 'attending';
}

interface AuthContextType {
  user: User | null;
  interactions: EventInteraction[];
  login: (email: string, password: string) => Promise<{ error?: string }>;
  register: (email: string, password: string, displayName: string, marketingConsent: boolean) => Promise<{ error?: string }>;
  logout: () => void;
  toggleInteraction: (eventId: string, action: EventInteraction['action'], eventLegacyId?: string) => Promise<void>;
  hasInteraction: (eventId: string, action: EventInteraction['action']) => boolean;
  isLoading: boolean;
  showAuthModal: boolean;
  setShowAuthModal: (show: boolean) => void;
  openAuthModal: () => void;
  forgotPassword: (email: string) => Promise<{ error?: string }>;
  updateProfile: (data: Partial<User>) => Promise<{ error?: string }>;
  refreshProfile: () => Promise<void>;
  claimStartingPoints: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

// Minimum gap between two refreshProfile() calls. Guards against any effect that
// calls refreshProfile on every render from hammering Supabase.
const REFRESH_MIN_INTERVAL_MS = 5000;
// Auth events (tab refocus, INITIAL_SESSION, ...) for the same user within this
// window do not trigger another profile fetch.
const PROFILE_DEDUPE_MS = 10000;

// Supabase handles interactions and counting.

export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [interactions, setInteractions] = useState<EventInteraction[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showAuthModal, setShowAuthModal] = useState(false);

  // Latest user, readable from stable callbacks without making them depend on `user`.
  const userRef = useRef<User | null>(null);
  const lastProfileFetchAtRef = useRef(0);
  const lastRefreshAtRef = useRef(0);
  // User ids for which the starting-points claim was already attempted in this page load.
  const claimAttemptedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const openAuthModal = () => setShowAuthModal(true);

  // NOTE: fetchProfile / refreshProfile / claimStartingPoints must keep a stable identity.
  // Pages list them as useEffect dependencies; if they change on every render the
  // effects re-run endlessly (fetchProfile -> setUser -> re-render -> new identity -> ...).
  const fetchProfile = useCallback(async (id: string, email: string) => {
    lastProfileFetchAtRef.current = Date.now();
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', id)
        .single();

      if (error) {
        console.error('Error fetching profile', {
          message: error?.message,
          code: error?.code,
          details: error?.details,
          hint: error?.hint,
          error
        });
        // If profile doesn't exist, we might want to handle it (but signup should create it)
        return;
      }

      if (data) {
        const userData = normalizeProfile(data, email);
        setUser(userData);

        // Load interactions from Supabase
        const { data: interactionsData } = await supabase
          .from('event_reactions')
          .select('event_id, event_id_legacy, action')
          .eq('user_id', data.id);
        
        if (interactionsData) {
          setInteractions(interactionsData.map(i => ({
            eventId: (i.event_id || i.event_id_legacy) as string,
            action: i.action as EventInteraction['action']
          })));
        }
      }
    } catch (e) {
      console.error('Failed to fetch profile:', e);
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    const current = userRef.current;
    if (!current?.id) return;

    const now = Date.now();
    if (now - lastRefreshAtRef.current < REFRESH_MIN_INTERVAL_MS) return;
    lastRefreshAtRef.current = now;

    await fetchProfile(current.id, current.email);
  }, [fetchProfile]);

  const claimStartingPoints = useCallback(async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      // Attempt the claim at most once per user per page load. The result is
      // idempotent server-side, so repeating it only burns requests.
      const uid = session.user?.id;
      if (uid) {
        if (claimAttemptedRef.current.has(uid)) return;
        claimAttemptedRef.current.add(uid);
      }

      const res = await fetch('/api/membership/claim-starting-points', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.access_token}`
        }
      });

      if (res.ok) {
        const data = await res.json();
        const status = typeof data === 'string' ? data : data?.status;
        
        if (status === 'CLAIMED') {
          console.log('[AuthContext] Starting points claimed successfully.');
          // Force a fresh profile (not throttled) so the new points show up.
          const current = userRef.current;
          if (current?.id) {
            await fetchProfile(current.id, current.email);
          }
        }
      }
    } catch (err) {
      // Log error but don't show to user as per requirements
      console.error('[AuthContext] Failed to claim starting points:', err);
    }
  }, [fetchProfile]);

  // Load session and listen for auth changes
  useEffect(() => {
    const initAuth = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) {
        if (typeof document !== 'undefined' && session.access_token) {
          document.cookie = `sb-access-token=${session.access_token}; path=/; max-age=604800; SameSite=Lax`;
        }
        await fetchProfile(session.user.id, session.user.email || '');
        claimStartingPoints();
      }
      setIsLoading(false);
    };

    initAuth();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event: string, session: any) => {
      if (session?.user) {
        if (typeof document !== 'undefined' && session.access_token) {
          document.cookie = `sb-access-token=${session.access_token}; path=/; max-age=604800; SameSite=Lax`;
        }

        // Supabase re-emits SIGNED_IN / INITIAL_SESSION for the same session (e.g. when the
        // tab regains focus). Do not refetch everything if we just loaded this user.
        const sameUser = userRef.current?.id === session.user.id;
        const fetchedRecently = Date.now() - lastProfileFetchAtRef.current < PROFILE_DEDUPE_MS;
        if (sameUser && fetchedRecently) {
          setIsLoading(false);
          return;
        }

        // Fetch profile asynchronously to not block the main auth loop
        fetchProfile(session.user.id, session.user.email || '').finally(() => {
          setIsLoading(false);
          // Automatically try to claim starting points on sign in
          if (event === 'SIGNED_IN') {
            claimStartingPoints();
          }
        });
      } else {
        if (typeof document !== 'undefined') {
          document.cookie = 'sb-access-token=; path=/; max-age=0; SameSite=Lax';
        }
        setUser(null);
        setInteractions([]);
        setIsLoading(false);
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [fetchProfile, claimStartingPoints]);

  const register = async (
    email: string, 
    password: string, 
    displayName: string, 
    marketingConsent: boolean
  ): Promise<{ error?: string }> => {
    try {
      console.log('REGISTER START', { email, displayName, marketingConsent });

      // 1. Sign up user in Supabase Auth
      const { data: authData, error: authError } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            display_name: displayName,
          },
        },
      });

      console.log('SIGNUP RESULT', authData);
      console.log('SIGNUP ERROR', authError);

      if (authError) return { error: authError.message };
      if (!authData.user) return { error: 'Registration failed - no user returned.' };

      // 2. Explicitly create or upsert a profile row in the profiles table
      // We don't set points: 0 here to allow DB triggers to award retroactive points from guest orders
      const { error: profileError } = await supabase
        .from('profiles')
        .upsert({
          id: authData.user.id,
          email: authData.user.email,
          display_name: displayName || '',
          marketing_consent: marketingConsent,
        });

      if (profileError) {
        console.error('Profile creation error:', profileError);
        return { error: 'Auth successful, but profile creation failed: ' + profileError.message };
      }

      // 3. Trigger guest order linking and retroactive points award
      // This is also handled by a DB trigger, but calling it here ensures immediate update
      try {
        await supabase.rpc('link_guest_orders_for_current_user');
      } catch (rpcErr) {
        console.error('Error calling guest linking RPC:', rpcErr);
      }

      return {};
    } catch (err: any) {
      console.error('Signup exception:', err);
      return { error: err.message || 'An unexpected error occurred during signup.' };
    }
  };

  const login = async (email: string, password: string): Promise<{ error?: string }> => {
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) return { error: error.message };
      return {};
    } catch (err: any) {
      console.error('Login exception:', err);
      return { error: err.message || 'An unexpected error occurred during login.' };
    }
  };

  const forgotPassword = async (email: string): Promise<{ error?: string }> => {
    try {
      const siteUrl = typeof window !== 'undefined' ? window.location.origin : 'https://www.singularity-oslo.no';
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${siteUrl}/reset-password`,
      });
      if (error) return { error: error.message };
      return {};
    } catch (err: any) {
      console.error('Forgot password exception:', err);
      return { error: err.message || 'An unexpected error occurred.' };
    }
  };

  const logout = async () => {
    await supabase.auth.signOut();
    setUser(null);
    setInteractions([]);
    router.push('/');
    router.refresh();
  };

  const toggleInteraction = async (
    eventId: string, 
    action: EventInteraction['action'],
    eventLegacyId?: string
  ) => {
    if (!user) return;
    
    // Check if it exists in local state
    const exists = interactions.some(i => i.eventId === eventId && i.action === action);
    
    // Optimistic UI update
    const previous = interactions;
    const updated = exists
      ? interactions.filter(i => !(i.eventId === eventId && i.action === action))
      : [...interactions, { eventId, action }];
    
    setInteractions(updated);

    try {
      if (exists) {
        // For deletion, we try to match either column to be safe
        const match: any = { user_id: user.id, action: action };
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(eventId);
        
        if (isUuid) {
          match.event_id = eventId;
        } else {
          match.event_id_legacy = eventId;
        }

        await supabase
          .from('event_reactions')
          .delete()
          .match(match);
      } else {
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(eventId);
        const payload: any = { 
          user_id: user.id, 
          action: action,
          event_id_legacy: eventLegacyId || eventId // Must be provided as it's NOT NULL
        };
        
        if (isUuid) {
          payload.event_id = eventId;
        }

        await supabase
          .from('event_reactions')
          .insert(payload);
      }
    } catch (e) {
      console.error('Failed to toggle interaction in Supabase:', e);
      // Rollback on failure
      setInteractions(previous);
    }
  };

  const updateProfile = async (data: Partial<User>): Promise<{ error?: string }> => {
    if (!user) return { error: 'Not authenticated' };

    try {
      // Map camelCase TS fields back to underscore DB fields
      const dbUpdate: any = {};
      if (data.displayName !== undefined) dbUpdate.display_name = data.displayName;
      if (data.avatarUrl !== undefined) dbUpdate.avatar_url = data.avatarUrl;
      if (data.bio !== undefined) dbUpdate.bio = data.bio;
      if (data.favoriteProducer !== undefined) dbUpdate.favorite_producer = data.favoriteProducer;
      if (data.favoriteTrack !== undefined) dbUpdate.favorite_track = data.favoriteTrack;
      if (data.favoriteVenue !== undefined) dbUpdate.favorite_venue = data.favoriteVenue;
      if (data.favoriteFestival !== undefined) dbUpdate.favorite_festival = data.favoriteFestival;
      if (data.city !== undefined) dbUpdate.city = data.city;
      if (data.favoriteSubgenre !== undefined) dbUpdate.favorite_subgenre = data.favoriteSubgenre;
      if (data.marketingConsent !== undefined) dbUpdate.marketing_consent = data.marketingConsent;
      if (data.marketingConsentAt !== undefined) dbUpdate.marketing_consent_at = data.marketingConsentAt;
      if (data.marketingUnsubscribedAt !== undefined) dbUpdate.marketing_unsubscribed_at = data.marketingUnsubscribedAt;

      const { error } = await supabase
        .from('profiles')
        .update(dbUpdate)
        .eq('id', user.id);

      if (error) return { error: error.message };

      // Refresh full profile from DB to get server-managed audit timestamps
      await fetchProfile(user.id, user.email);
      return {};
    } catch (err: any) {
      console.error('Update profile exception:', err);
      return { error: err.message || 'An unexpected error occurred.' };
    }
  };

  const hasInteraction = (eventId: string, action: EventInteraction['action']) => {
    return interactions.some(i => i.eventId === eventId && i.action === action);
  };

  return (
    <AuthContext.Provider value={{ 
      user, 
      interactions, 
      login, 
      register, 
      logout, 
      toggleInteraction, 
      hasInteraction, 
      isLoading,
      showAuthModal,
      setShowAuthModal,
      openAuthModal,
      forgotPassword,
      updateProfile,
      refreshProfile,
      claimStartingPoints
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
