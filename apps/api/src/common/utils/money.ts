/** Indian rupee amount for messages: "₹25,998" or "₹749.50" (at most 2 decimals). */
export function formatRupees(amount: number | string): string {
  return `₹${Number(amount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}
