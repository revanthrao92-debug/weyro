import { useMemo } from 'react';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { apiClient } from '@/services/api-client';

type Page<T> = { items: T[]; nextCursor?: string | null };

/**
 * A server list that keeps loading pages (the API returns 20 at a time plus `nextCursor`).
 * The key is `[...baseKey, 'paged', params]`, so invalidating `baseKey` (as every mutation does)
 * refreshes it too. `items` is every page loaded so far; call `loadMore` at the end of the list.
 */
export function usePagedList<T>(
  baseKey: unknown[],
  path: string,
  params?: Record<string, string | number | boolean | undefined>,
  opts?: { refetchInterval?: number; keepPrevious?: boolean },
) {
  const query = useInfiniteQuery({
    queryKey: [...baseKey, 'paged', params ?? null],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const qs = new URLSearchParams();
      for (const [key, value] of Object.entries(params ?? {})) {
        if (value !== undefined && value !== '') qs.set(key, String(value));
      }
      if (pageParam) qs.set('cursor', pageParam);
      const query = qs.toString();
      return apiClient<Page<T>>(query ? `${path}?${query}` : path);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: opts?.refetchInterval,
    // Keep the old results on screen while a new search loads (no skeleton flash).
    placeholderData: opts?.keepPrevious ? keepPreviousData : undefined,
  });

  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);
  const loadMore = () => {
    if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
  };

  return { ...query, items, loadMore, hasMore: !!query.hasNextPage, isLoadingMore: query.isFetchingNextPage };
}
