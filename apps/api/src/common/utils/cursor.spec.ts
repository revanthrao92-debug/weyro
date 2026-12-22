import { buildCursorWhere, decodeCursor, encodeCursor, nextPageCursor } from './cursor';

/** Tiny evaluator for the exact where-shape buildCursorWhere returns. */
function matches(row: { createdAt: Date; id: string }, where: Record<string, any>): boolean {
  const or = where.AND?.[0]?.OR;
  if (!or) return true;
  return or.some((clause: any) => {
    const created = clause.createdAt;
    const createdOk =
      created instanceof Date ? row.createdAt.getTime() === created.getTime() : row.createdAt < created.lt;
    const idOk = clause.id ? row.id < clause.id.lt : true;
    return createdOk && idOk;
  });
}

describe('buildCursorWhere', () => {
  it('returns no filter for the first page', () => {
    expect(buildCursorWhere(null)).toEqual({});
  });

  it('is the (createdAt, id) tuple comparison, not createdAt AND id', () => {
    const where = buildCursorWhere({ createdAt: '2026-11-16T10:00:00.000Z', id: 'm' });
    expect(where).toEqual({
      AND: [
        {
          OR: [
            { createdAt: { lt: new Date('2026-11-16T10:00:00.000Z') } },
            { createdAt: new Date('2026-11-16T10:00:00.000Z'), id: { lt: 'm' } },
          ],
        },
      ],
    });
  });

  it("survives a caller's own top-level OR (BOTH accounts): the page filter is not overwritten", () => {
    const callerWhere = { OR: [{ customerId: 'c1' }, { providerId: 'p1' }] };
    const merged = { ...buildCursorWhere({ createdAt: '2026-11-16T10:00:00.000Z', id: 'm' }), ...callerWhere };
    expect(merged.OR).toBe(callerWhere.OR);
    expect(merged.AND[0].OR).toHaveLength(2);
  });

  it('pages through rows with tied timestamps and non-monotonic ids exactly once', () => {
    // 12 rows in groups of 4 sharing a createdAt; ids are random-looking (like uuids),
    // so id order has nothing to do with time order.
    const ids = ['f3', '0a', '9c', 'b1', '44', 'e8', '21', 'd7', '6f', 'a5', '1b', '8e'];
    const rows = ids.map((id, i) => ({ id, createdAt: new Date(Date.UTC(2026, 10, 16, 10, 0, 0) - Math.floor(i / 4) * 60_000) }));
    const ordered = [...rows].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1),
    );

    for (const pageSize of [1, 2, 3, 5, 7]) {
      const seen: string[] = [];
      let cursor: ReturnType<typeof decodeCursor> = null;
      for (let guard = 0; guard < 50; guard++) {
        const where = buildCursorWhere(cursor);
        const page = ordered.filter((r) => matches(r, where)).slice(0, pageSize);
        seen.push(...page.map((r) => r.id));
        if (page.length < pageSize) break;
        const last = page[page.length - 1];
        cursor = decodeCursor(encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id }));
      }
      expect(seen).toEqual(ordered.map((r) => r.id)); // every row, once, in order
    }
  });
});

describe('decodeCursor', () => {
  const link = (payload: unknown) => Buffer.from(JSON.stringify(payload)).toString('base64url');

  it('round-trips a real link', () => {
    const tuple = { createdAt: '2026-12-01T10:00:00.000Z', id: 'abc' };
    expect(decodeCursor(encodeCursor(tuple))).toEqual(tuple);
  });

  it('treats a link whose date is not a date as no link (it used to reach the database as a 500)', () => {
    expect(decodeCursor(link({ createdAt: 'not-a-date', id: 'x' }))).toBeNull();
    expect(decodeCursor(link({ createdAt: '', id: 'x' }))).toBeNull();
  });
});

describe('nextPageCursor', () => {
  const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 10, n));
  const rows = [{ id: 'c', createdAt: at(3) }, { id: 'b', createdAt: at(2) }, { id: 'a', createdAt: at(1) }];

  it('links to the next page from the last row of a full page', () => {
    expect(nextPageCursor(rows, 3)).toBe(encodeCursor({ createdAt: at(1).toISOString(), id: 'a' }));
  });

  it('has no next page when the page is not full', () => {
    expect(nextPageCursor(rows, 4)).toBeNull();
    expect(nextPageCursor([], 20)).toBeNull();
  });

  it('can page by another date (chat threads use the last message time)', () => {
    const threads = [{ id: 't1', lastMessageAt: at(9) }];
    expect(nextPageCursor(threads, 1, (t) => t.lastMessageAt)).toBe(encodeCursor({ createdAt: at(9).toISOString(), id: 't1' }));
  });
});
