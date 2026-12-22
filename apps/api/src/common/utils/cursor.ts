/**
 * Opaque cursor pagination using (createdAt, id) tuples.
 *
 * Instead of exposing raw database IDs as cursors (which can skip rows on
 * concurrent inserts), we encode a { createdAt, id } tuple. Queries then use
 * both fields for stable ordering:
 *
 *   WHERE (createdAt < cursor.createdAt)
 *      OR (createdAt = cursor.createdAt AND id < cursor.id)
 *   ORDER BY createdAt DESC, id DESC
 *
 * This ensures no rows are skipped or duplicated when new rows are inserted
 * between pages.
 */

export interface CursorTuple {
  createdAt: string;
  id: string;
}

/**
 * Encode a cursor tuple into an opaque base64url string.
 */
export function encodeCursor({ createdAt, id }: CursorTuple): string {
  const payload = JSON.stringify({ createdAt, id });
  return Buffer.from(payload).toString('base64url');
}

/**
 * The link to the next page of a (date desc, id desc) list: built from the page's last row when the page
 * is full, null otherwise. `at` picks the date the list is sorted by (createdAt unless told otherwise).
 */
export function nextPageCursor<T extends { id: string; createdAt?: Date }>(
  rows: T[],
  limit: number,
  at: (row: T) => Date = (row) => row.createdAt as Date,
): string | null {
  const last = rows[rows.length - 1];
  return rows.length === limit && last ? encodeCursor({ createdAt: at(last).toISOString(), id: last.id }) : null;
}

/**
 * Decode an opaque base64url cursor string into a cursor tuple.
 * Returns null if the cursor is invalid.
 */
export function decodeCursor(cursor: string): CursorTuple | null {
  try {
    const payload = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = JSON.parse(payload);
    if (
      typeof parsed.createdAt !== 'string' ||
      typeof parsed.id !== 'string' ||
      // A forged date would reach Prisma as an Invalid Date (500); treat it like any bad link.
      Number.isNaN(Date.parse(parsed.createdAt))
    ) {
      return null;
    }
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    return null;
  }
}

/**
 * Build a Prisma where clause for cursor-based pagination.
 * The cursor points to the last item of the previous page; we want items
 * strictly before it in (createdAt DESC, id DESC) order:
 *
 *   createdAt < cursor.createdAt
 *   OR (createdAt = cursor.createdAt AND id < cursor.id)
 *
 * (The previous version AND-ed `createdAt < c` with `id < i`, which silently
 * skipped every row that tied on createdAt, and every older row whose id
 * happened to sort higher than the cursor's id.)
 *
 * The condition is wrapped in `AND`, so it combines safely with a caller's own top-level `OR`
 * (e.g. a BOTH account's "my customer side OR my provider side"). Spreading a bare `OR` let the
 * caller's `OR` overwrite it, and page 2 came back as page 1.
 */
export function buildCursorWhere<T extends { createdAt?: Date | string; id?: string }>(
  cursor: CursorTuple | null,
  dateField: keyof T = 'createdAt',
): Record<string, any> {
  if (!cursor) {
    return {};
  }

  const cursorDate = new Date(cursor.createdAt);

  return {
    AND: [
      {
        OR: [
          { [dateField]: { lt: cursorDate } },
          { [dateField]: cursorDate, id: { lt: cursor.id } },
        ],
      },
    ],
  };
}
