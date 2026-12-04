import { QueryClient } from '@tanstack/react-query';

export type QueryDomain =
  | 'telemetry'
  | 'onboarding'
  | 'swarm'
  | 'consent'
  | 'escrow'
  | 'reputation'
  | 'red-team'
  | 'compliance';

export function principalQueryKey(principalAccount: string, domain: QueryDomain) {
  return ['principal', principalAccount, domain] as const;
}

export async function switchPrincipalSafely(
  queryClient: QueryClient,
  previousAccount: string | null,
  nextAccount: string,
  setAccount: (acc: string) => void,
): Promise<void> {
  if (previousAccount && previousAccount !== nextAccount) {
    await queryClient.cancelQueries({ queryKey: ['principal', previousAccount] });
    queryClient.removeQueries({ queryKey: ['principal', previousAccount] });
  }
  setAccount(nextAccount);
}

export const appQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 4_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});
