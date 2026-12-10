import { z } from 'zod';

export const REPORT_REASONS = ['SPAM', 'ABUSE', 'SCAM', 'INAPPROPRIATE', 'OTHER'] as const;

export const createReportSchema = z
  .object({
    // THREAD = report the other person in that chat (the app never sees raw user ids).
    targetType: z.enum(['MESSAGE', 'REVIEW', 'USER', 'THREAD']),
    targetId: z.string().uuid(),
    reason: z.enum(REPORT_REASONS),
    details: z.string().trim().max(1000).optional(),
  })
  .strict();
export class CreateReportDto implements z.infer<typeof createReportSchema> {
  static readonly schema = createReportSchema;
  targetType!: 'MESSAGE' | 'REVIEW' | 'USER' | 'THREAD';
  targetId!: string;
  reason!: (typeof REPORT_REASONS)[number];
  details?: string;
}

/** Block the other person in a chat (the app never sees raw user ids), or a user id directly. */
export const createBlockSchema = z
  .object({
    threadId: z.string().uuid().optional(),
    userId: z.string().uuid().optional(),
  })
  .strict()
  .refine((v) => Boolean(v.threadId) !== Boolean(v.userId), { message: 'Give either threadId or userId' });
export class CreateBlockDto {
  static readonly schema = createBlockSchema;
  threadId?: string;
  userId?: string;
}

export const resolveReportSchema = z
  .object({
    action: z.enum(['REMOVE_CONTENT', 'DISMISS']),
  })
  .strict();
export class ResolveReportDto implements z.infer<typeof resolveReportSchema> {
  static readonly schema = resolveReportSchema;
  action!: 'REMOVE_CONTENT' | 'DISMISS';
}
