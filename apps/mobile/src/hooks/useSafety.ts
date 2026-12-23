import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/api-client';

/** Store rule (Apple 1.2 / Google UGC): report content and block people. */
export type ReportTarget = 'MESSAGE' | 'REVIEW' | 'THREAD';
export type ReportReason = 'SPAM' | 'ABUSE' | 'SCAM' | 'INAPPROPRIATE' | 'OTHER';

export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  ABUSE: 'Abusive or threatening',
  SCAM: 'Scam or fraud',
  SPAM: 'Spam or advertising',
  INAPPROPRIATE: 'Inappropriate or offensive',
  OTHER: 'Something else',
};

export function useReport() {
  return useMutation({
    mutationFn: (input: { targetType: ReportTarget; targetId: string; reason: ReportReason; details?: string }) =>
      apiClient<{ id: string }>('/reports', { method: 'POST', body: JSON.stringify(input) }),
  });
}

export function useBlockFromThread() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (threadId: string) =>
      apiClient('/blocks', { method: 'POST', body: JSON.stringify({ threadId }) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['chatThreads'] });
      queryClient.invalidateQueries({ queryKey: ['chat', 'unreadCount'] });
      queryClient.invalidateQueries({ queryKey: ['blocks'] });
    },
  });
}

export type BlockedPerson = { id: string; name: string; createdAt: string };

export function useBlocks() {
  return useQuery({
    queryKey: ['blocks'],
    queryFn: () => apiClient<{ items: BlockedPerson[] }>('/blocks'),
  });
}

export function useUnblock() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (blockId: string) => apiClient(`/blocks/${blockId}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['blocks'] });
      queryClient.invalidateQueries({ queryKey: ['chatThreads'] });
      queryClient.invalidateQueries({ queryKey: ['chat', 'unreadCount'] });
    },
  });
}

export type OpenReport = {
  id: string;
  targetType: 'MESSAGE' | 'REVIEW' | 'USER';
  targetId: string;
  reason: ReportReason;
  details: string | null;
  createdAt: string;
  preview: string;
};

export function useAdminReports() {
  return useQuery({
    queryKey: ['adminReports'],
    queryFn: () => apiClient<{ items: OpenReport[]; total?: number }>('/admin/reports'),
  });
}

/** The list holds the oldest 100; say so when more are waiting (audit #22). */
export function reportQueueNote(shown: number, total: number | undefined): string | null {
  return total !== undefined && total > shown
    ? `Showing the oldest ${shown} of ${total}. Handle these to see the rest.`
    : null;
}

export function useResolveReport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; action: 'REMOVE_CONTENT' | 'DISMISS' }) =>
      apiClient(`/admin/reports/${input.id}/resolve`, { method: 'POST', body: JSON.stringify({ action: input.action }) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['adminReports'] }),
  });
}
