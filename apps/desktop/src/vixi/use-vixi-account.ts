// The Vixi account the settings scope's backend is signed in to. Two reads: the backend's store
// (instant, no network on its side) and, once signed in, one live refresh from Vixi per view so plan
// and allowance are current. The live answer wins when it succeeds; a failed refresh keeps the stored
// view, which is still true. A sign-in or sign-out finished in the onboarding overlay re-reads both.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { VIXI_PROVIDER_ID } from '@vixi/services'
import { useCallback, useEffect, useMemo } from 'react'

import { disconnectOAuthProvider, type ProfileScope, profileScopeKey } from '@/hermes'
import { $desktopOnboarding, startManualProviderOAuth } from '@/store/onboarding'

import { getVixiAccount, refreshVixiAccount, type VixiAccount } from './api'

export const vixiAccountQueryKey = (scope?: ProfileScope) => ['vixi', 'account', profileScopeKey(scope)] as const

export function useVixiAccount(scope?: ProfileScope) {
  const queryClient = useQueryClient()
  const scopeKey = profileScopeKey(scope)
  const queryKey = useMemo(() => ['vixi', 'account', scopeKey] as const, [scopeKey])
  const stored = useQuery({ queryKey, queryFn: () => getVixiAccount(scope), staleTime: 30_000, retry: false })
  const signedIn = stored.data?.signed_in === true

  const live = useQuery({
    enabled: signedIn,
    queryFn: () => refreshVixiAccount(scope),
    queryKey: [...queryKey, 'live'],
    retry: false,
    staleTime: Infinity
  })

  const data = useMemo<undefined | VixiAccount>(() => {
    if (signedIn && live.data?.ok) {
      const { ok: _ok, ...account } = live.data

      return account as VixiAccount
    }

    return stored.data
  }, [live.data, signedIn, stored.data])

  // The overlay owns sign-in: when a manual flow it ran closes, the stored account may have changed.
  useEffect(() => {
    let manual = $desktopOnboarding.get().manual

    return $desktopOnboarding.listen(next => {
      if (manual && !next.manual) {
        void queryClient.invalidateQueries({ queryKey })
      }

      manual = next.manual
    })
  }, [queryClient, queryKey])

  const signIn = useCallback(() => startManualProviderOAuth(VIXI_PROVIDER_ID, scope), [scope])

  const signOut = useCallback(async () => {
    await disconnectOAuthProvider(VIXI_PROVIDER_ID, scope, { mode: 'disconnect' })
    queryClient.removeQueries({ queryKey: [...queryKey, 'live'] })
    await queryClient.invalidateQueries({ queryKey })
  }, [queryClient, queryKey, scope])

  return {
    data,
    error: stored.error,
    isPending: stored.isPending,
    refetch: stored.refetch,
    signIn,
    signOut
  }
}
