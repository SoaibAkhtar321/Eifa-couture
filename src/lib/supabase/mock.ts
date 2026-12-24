import type { SupabaseClient } from '@supabase/supabase-js';

const NOT_CONFIGURED_ERROR = {
  name: 'AuthApiError',
  message: 'Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.',
  code: 'NOT_CONFIGURED',
  status: 503,
};

let warned = false;
export function warnSupabaseNotConfigured() {
  if (!warned) {
    warned = true;
    console.warn(
      '[AI Studio] Supabase environment variables not set — using offline fallback client. ' +
        'Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in your environment to connect.'
    );
  }
}

function createQueryBuilder(initialData: unknown = []) {
  let isSingle = false;
  let resultData = initialData;

  const builder: Record<string, unknown> = {
    then(onFulfilled?: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
      const payload = isSingle
        ? { data: null, error: null, count: 0, status: 200, statusText: 'OK' }
        : { data: resultData, error: null, count: 0, status: 200, statusText: 'OK' };
      return Promise.resolve(payload).then(onFulfilled, onRejected);
    },
    single() {
      isSingle = true;
      return builder;
    },
    maybeSingle() {
      isSingle = true;
      return builder;
    },
    insert() {
      resultData = null;
      return builder;
    },
    update() {
      resultData = null;
      return builder;
    },
    upsert() {
      resultData = null;
      return builder;
    },
    delete() {
      resultData = null;
      return builder;
    },
  };

  const chainMethods = [
    'select',
    'eq',
    'neq',
    'gt',
    'gte',
    'lt',
    'lte',
    'like',
    'ilike',
    'is',
    'in',
    'contains',
    'containedBy',
    'rangeGt',
    'rangeGte',
    'rangeLt',
    'rangeLte',
    'rangeAdjacent',
    'overlaps',
    'textSearch',
    'match',
    'not',
    'or',
    'filter',
    'order',
    'limit',
    'range',
    'abortSignal',
    'csv',
    'returns',
  ];

  for (const method of chainMethods) {
    builder[method] = () => builder;
  }

  return builder;
}

/**
 * Minimal offline Supabase client fallback used only when
 * NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY are missing.
 */
export function createMockSupabaseClient(): SupabaseClient {
  warnSupabaseNotConfigured();

  const auth = {
    getSession: async () => ({ data: { session: null }, error: null }),
    getUser: async () => ({ data: { user: null }, error: null }),
    getClaims: async () => ({ data: null, error: null }),
    onAuthStateChange: () => ({
      data: {
        subscription: {
          id: 'mock-subscription',
          callback: () => {},
          unsubscribe: () => {},
        },
      },
    }),
    signOut: async () => ({ error: null }),
    signInWithPassword: async () => ({ data: { user: null, session: null }, error: NOT_CONFIGURED_ERROR }),
    signInWithOAuth: async () => ({ data: { provider: 'google', url: '' }, error: NOT_CONFIGURED_ERROR }),
    signInAnonymously: async () => ({ data: { user: null, session: null }, error: NOT_CONFIGURED_ERROR }),
    signUp: async () => ({ data: { user: null, session: null }, error: NOT_CONFIGURED_ERROR }),
    resetPasswordForEmail: async () => ({ data: {}, error: NOT_CONFIGURED_ERROR }),
    updateUser: async () => ({ data: { user: null }, error: NOT_CONFIGURED_ERROR }),
    exchangeCodeForSession: async () => ({ data: { user: null, session: null }, error: NOT_CONFIGURED_ERROR }),
    refreshSession: async () => ({ data: { user: null, session: null }, error: NOT_CONFIGURED_ERROR }),
    setSession: async () => ({ data: { user: null, session: null }, error: NOT_CONFIGURED_ERROR }),
  };

  const mockClient = {
    from: () => createQueryBuilder([]),
    rpc: async () => ({ data: null, error: null }),
    auth,
    storage: {
      from: () => ({
        getPublicUrl: () => ({ data: { publicUrl: '' } }),
        upload: async () => ({ data: null, error: NOT_CONFIGURED_ERROR }),
        remove: async () => ({ data: null, error: NOT_CONFIGURED_ERROR }),
        list: async () => ({ data: [], error: null }),
        createSignedUrl: async () => ({ data: null, error: NOT_CONFIGURED_ERROR }),
      }),
    },
    channel: () => ({
      on() {
        return this;
      },
      subscribe() {
        return this;
      },
      unsubscribe: async () => 'ok',
    }),
    removeChannel: async () => 'ok',
  };

  return mockClient as unknown as SupabaseClient;
}
