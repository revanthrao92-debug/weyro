import type { CarSize, JobTypeId, PriceGuide } from '@weyro/api-contracts';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/api-client';
import {
  enqueueMutation,
  isNetworkFailure,
  randomId,
} from '@/services/offline-queue';

/**
 * Record ids reach the API path straight from deep links (weyro://requests/<id>), so they
 * are validated as UUIDs and encoded — a crafted id must not steer the authenticated
 * request to another endpoint (audit #43).
 */
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export function apiId(id: string): string {
  if (!UUID_RE.test(id)) throw new Error('Invalid record id');
  return encodeURIComponent(id);
}

export type ServiceRequest = {
  /** Weyro reference number, e.g. J-261127-0042-6. */
  ref?: string;
  id: string;
  customerId: string;
  /** Null when the request used free-form vehicle details instead of a saved vehicle. */
  vehicleId?: string | null;
  vehicle?: any;
  vehicleMake?: string | null;
  vehicleModel?: string | null;
  vehicleYear?: number | null;
  category: string;
  title: string;
  description: string;
  address: string;
  latitude: number;
  longitude: number;
  urgency: string;
  status: string;
  mediaUrls: string[];
  damagePhotos: string[];
  isBroadcast: boolean;
  fulfillmentType?: string;
  dropoffAddress?: string;
  dropoffLatitude?: number;
  dropoffLongitude?: number;
  towingVehicleType?: string;
  vehicleWeightKg?: number;
  towingDistanceKm?: number;
  towingEstimatedFare?: number;
  roadsideKind?: string | null;
  expiresAt: string;
  /** New quotes stop here (accepting still works until expiresAt). Missing on older requests. */
  quotesUntil?: string | null;
  /** Customer only: what garages usually charge for this job (real data, or null). */
  priceGuide?: PriceGuide | null;
  createdAt: string;
  quotationsCount?: number;
  quotations?: Quotation[];
};

export type Quotation = {
  /** Weyro reference number, e.g. J-261127-0042-6. */
  ref?: string;
  id: string;
  requestId: string;
  providerId: string;
  provider?: any;
  partsCost: number;
  labourCost: number;
  shippingCost?: number;
  totalCost: number;
  partCondition?: string;
  warrantyDays: number;
  etaDescription: string;
  /** When the provider can start and how long the job takes; missing on older quotes. */
  startsAt?: string | null;
  durationHours?: number | null;
  deliveryMethod?: string;
  notes?: string;
  status: string;
  createdAt: string;
  request?: ServiceRequest;
};

export type CreateServiceRequest = {
  vehicleId?: string;
  vehicleMake?: string;
  vehicleModel?: string;
  vehicleYear?: number;
  category: string;
  title: string;
  description: string;
  address: string;
  latitude: number;
  longitude: number;
  urgency: string;
  mediaUrls: string[];
  damagePhotos: string[];
  fulfillmentType?: string;
  dropoffAddress?: string;
  dropoffLatitude?: number;
  dropoffLongitude?: number;
  towingVehicleType?: string;
  vehicleWeightKg?: number;
  roadsideKind?: string;
  expiresInDays?: number;
  /** Price guide: the specific job the answers stand for, and the car size (detailing). */
  jobType?: JobTypeId;
  carSize?: CarSize;
};

export type CreateQuotation = {
  partsCost: number;
  labourCost: number;
  shippingCost?: number;
  partCondition?: string;
  warrantyDays: number;
  /** Older free-text time; new quotes send startsAt + durationHours instead. */
  etaDescription?: string;
  startsAt?: string;
  durationHours?: number;
  deliveryMethod?: string;
  notes?: string;
};

export type AcceptQuotation = {
  scheduledDate?: string;
  deliveryAddress?: string;
  notes?: string;
};

/** Customer requests */
export function useMyRequests(params?: {
  cursor?: string;
  limit?: number;
  status?: string;
}) {
  return useQuery({
    queryKey: ['myRequests', params],
    queryFn: async () => {
      const qs = new URLSearchParams();
      if (params?.cursor) qs.set('cursor', params.cursor);
      if (params?.limit) qs.set('limit', String(params.limit));
      if (params?.status) qs.set('status', params.status);
      return apiClient<{ items: ServiceRequest[]; nextCursor?: string | null }>(
        `/damage-requests/my?${qs.toString()}`
      );
    },
  });
}

export function useBroadcastFeed(params?: {
  lat?: number;
  lng?: number;
  radiusKm?: number;
  category?: string;
  cursor?: string;
  limit?: number;
}) {
  return useQuery({
    queryKey: ['broadcastFeed', params],
    queryFn: async () => {
      const qs = new URLSearchParams();
      if (params?.lat !== undefined) qs.set('lat', String(params.lat));
      if (params?.lng !== undefined) qs.set('lng', String(params.lng));
      if (params?.radiusKm) qs.set('radiusKm', String(params.radiusKm));
      if (params?.category) qs.set('category', params.category);
      if (params?.cursor) qs.set('cursor', params.cursor);
      if (params?.limit) qs.set('limit', String(params.limit));
      return apiClient<{ items: ServiceRequest[]; nextCursor?: string | null }>(
        `/damage-requests/broadcast-feed?${qs.toString()}`
      );
    },
  });
}

export function useRequest(id: string, live = false) {
  return useQuery({
    queryKey: ['request', id],
    queryFn: async () => apiClient<ServiceRequest>(`/damage-requests/${apiId(id)}`),
    enabled: !!id,
    // While open to quotes and on screen; stops by itself once the request
    // is accepted/cancelled/expired elsewhere.
    refetchInterval: (query) =>
      live && ['OPEN', 'QUOTES_RECEIVED'].includes(query.state.data?.status ?? '') ? 15_000 : false,
  });
}

export function useCreateServiceRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: CreateServiceRequest) => {
      // Same key on the first attempt and on any queued retry: if the server saved the request but
      // the answer was lost, the retry returns that request instead of creating a duplicate.
      const idempotencyKey = randomId();
      try {
        return await apiClient<ServiceRequest>('/damage-requests', {
          method: 'POST',
          body: JSON.stringify(data),
          headers: { 'Idempotency-Key': idempotencyKey },
        });
      } catch (error) {
        // A request is safe to queue: the server assigns the id and the
        // idempotency key prevents duplicates when it is retried.
        if (isNetworkFailure(error) && data.category !== 'PAYMENT') {
          await enqueueMutation({
            endpoint: '/damage-requests',
            method: 'POST',
            body: data,
            idempotencyKey,
          });
          return { queued: true as const };
        }
        throw error;
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['myRequests'] });
      queryClient.invalidateQueries({ queryKey: ['broadcastFeed'] });
    },
  });
}

export function useCancelRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      return apiClient<ServiceRequest>(`/damage-requests/${apiId(id)}/cancel`, {
        method: 'POST',
      });
    },
    onSuccess: (_, id) => {
      queryClient.invalidateQueries({ queryKey: ['myRequests'] });
      queryClient.invalidateQueries({ queryKey: ['request', id] });
    },
  });
}

/** Quotations */
export function useRequestQuotations(requestId: string, poll = false) {
  return useQuery({
    queryKey: ['quotations', requestId],
    refetchInterval: poll ? 15_000 : false,
    queryFn: async () =>
      apiClient<{ items: Quotation[]; nextCursor?: string | null }>(
        `/damage-requests/${apiId(requestId)}/quotations`
      ),
    enabled: !!requestId,
  });
}

/** How many requests the "Requests" tab lists, for the dashboards: the same list, so the same number. */
export function nearbyCount(feed?: { items: unknown[]; nextCursor?: string | null }): string {
  if (!feed) return '–'; // not known yet
  return `${feed.items.length}${feed.nextCursor ? '+' : ''}`;
}

export function useCreateQuotation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      requestId,
      data,
    }: {
      requestId: string;
      data: CreateQuotation;
    }) => {
      return apiClient<Quotation>(
        `/damage-requests/${apiId(requestId)}/quotations`,
        {
          method: 'POST',
          body: JSON.stringify(data),
        }
      );
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({
        queryKey: ['quotations', variables.requestId],
      });
      // The request screen decides "form or your quote" from myQuotations.
      queryClient.invalidateQueries({ queryKey: ['myQuotations'] });
      queryClient.invalidateQueries({ queryKey: ['broadcastFeed'] }); // "Be the first to quote"
      queryClient.invalidateQueries({ queryKey: ['providerDashboard'] });
    },
  });
}

export function useAcceptQuotation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      quotationId,
      data,
    }: {
      quotationId: string;
      data: AcceptQuotation;
    }) => {
      return apiClient(`/quotations/${apiId(quotationId)}/accept`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    onSuccess: () => {
      // Accepting moves the request to ACCEPTED and rejects the other quotes.
      queryClient.invalidateQueries({ queryKey: ['request'] });
      queryClient.invalidateQueries({ queryKey: ['myRequests'] });
      queryClient.invalidateQueries({ queryKey: ['quotations'] });
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
    },
  });
}

export function useMyQuotations(
  params?: { cursor?: string; limit?: number; status?: string },
  enabled = true,
) {
  return useQuery({
    queryKey: ['myQuotations', params],
    enabled,
    queryFn: async () => {
      const qs = new URLSearchParams();
      if (params?.cursor) qs.set('cursor', params.cursor);
      if (params?.limit) qs.set('limit', String(params.limit));
      if (params?.status) qs.set('status', params.status);
      return apiClient<{ items: Quotation[]; nextCursor?: string | null }>(
        `/quotations/my?${qs.toString()}`
      );
    },
  });
}

export function useUpdateQuotation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      id,
      data,
    }: {
      id: string;
      data: Partial<CreateQuotation>;
    }) => {
      return apiClient<Quotation>(`/quotations/${apiId(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['myQuotations'] });
      queryClient.invalidateQueries({ queryKey: ['broadcastFeed'] }); // "Be the first to quote"
      queryClient.invalidateQueries({ queryKey: ['providerDashboard'] });
    },
  });
}

export function useWithdrawQuotation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      return apiClient<Quotation>(`/quotations/${apiId(id)}/withdraw`, {
        method: 'POST',
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['myQuotations'] });
      queryClient.invalidateQueries({ queryKey: ['broadcastFeed'] });
    },
  });
}
