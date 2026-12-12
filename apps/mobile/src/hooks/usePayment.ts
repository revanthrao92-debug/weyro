import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { apiClient } from '@/services/api-client';

export type PayTarget = { bookingId: string } | { sparePartOrderId: string };
export type PayOutcome = 'paid' | 'failed' | 'cancelled';

/**
 * Opens Razorpay's secure payment page in the in-app browser (works in Expo Go, on phones and on the
 * web) and resolves with the outcome once the customer is sent back to the app.
 * The server decides "paid" only after checking the payment with Razorpay.
 */
export function usePay() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (target: PayTarget): Promise<PayOutcome> => {
      const returnUrl = Linking.createURL('/payment-result');
      const { checkoutUrl } = await apiClient<{ checkoutUrl: string }>('/payments/checkout', {
        method: 'POST',
        body: JSON.stringify({ ...target, returnUrl }),
      });
      const result = await WebBrowser.openAuthSessionAsync(checkoutUrl, returnUrl);
      if (result.type !== 'success') return 'cancelled';
      const status = Linking.parse(result.url).queryParams?.status;
      return status === 'paid' || status === 'cancelled' ? status : 'failed';
    },
    onSettled: (_outcome, _error, target) => {
      if ('bookingId' in target) {
        queryClient.invalidateQueries({ queryKey: ['booking', target.bookingId] });
        queryClient.invalidateQueries({ queryKey: ['bookings'] });
      } else {
        queryClient.invalidateQueries({ queryKey: ['myOrders'] });
        queryClient.invalidateQueries({ queryKey: ['sparePartOrder', target.sparePartOrderId] });
      }
    },
  });
}
