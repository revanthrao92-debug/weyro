/**
 * Store rule (Apple 1.2, Google UGC): report and block. Real app + database.
 * Run via `npm run test:e2e -w @weyro/api`.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { REMOVED_MESSAGE, SafetyService } from '../modules/safety/safety.service';
import { seedRegisterOtp } from './otp-helper';

type Session = { token: string; userId: string; profileId: string };

describe('Report and block (Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const users: string[] = [];
  const requestIds: string[] = [];
  let customer: Session, garage: Session, threadId: string;

  const register = async (role: 'CUSTOMER' | 'PROVIDER'): Promise<Session> => {
    const phone = `+9178${suffix}${seq++}`;
    const res = (await app.get(AuthService).register({
      email: `e2e-safe-${suffix}-${seq}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone), password: 'Safety123!', role,
      firstName: 'Safe', lastName: 'Ty',
      ...(role === 'PROVIDER' ? { providerType: 'GARAGE', businessName: `Safe Garage ${seq}`, address: 'Gachibowli', latitude: 17.44, longitude: 78.35 } : {}),
    } as never)) as { accessToken: string; user: any };
    users.push(res.user.id);
    if (role === 'PROVIDER') await prisma.providerProfile.updateMany({ where: { userId: res.user.id }, data: { verificationStatus: 'VERIFIED' } });
    return { token: res.accessToken, userId: res.user.id, profileId: res.user.customerProfile?.id ?? res.user.providerProfile?.id };
  };
  const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });
  const newRequest = async () => {
    const res = await http().post(`${API}/damage-requests`).set(as(customer)).send({
      category: 'REPAIR', title: 'Scratch', description: 'Scratch on the bonnet', vehicleMake: 'Tata', vehicleModel: 'Nexon',
      address: 'Gachibowli', latitude: 17.44, longitude: 78.35, urgency: 'NORMAL', mediaUrls: [], damagePhotos: [],
    });
    expect(res.status).toBe(201);
    requestIds.push(res.body.id);
    return res.body.id as string;
  };
  const say = (s: Session, content: string) => http().post(`${API}/chat/threads/${threadId}/messages`).set(as(s)).send({ content });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
    customer = await register('CUSTOMER');
    garage = await register('PROVIDER');
    const thread = await http().post(`${API}/chat/threads`).set(as(customer)).send({ providerId: garage.profileId });
    expect(thread.status).toBe(201);
    threadId = thread.body.id;
  });

  afterAll(async () => {
    for (const id of requestIds) {
      await prisma.outboxEvent.deleteMany({ where: { payload: { path: ['data', 'requestId'], equals: id } } }).catch(() => undefined);
    }
    await prisma.userBlock.deleteMany({ where: { OR: [{ blockerId: { in: users } }, { blockedId: { in: users } }] } });
    await prisma.contentReport.deleteMany({ where: { reporterId: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app.close();
  });

  it('a customer reports an abusive message; the admin removes it', async () => {
    const msg = await say(garage, 'rude message');
    expect(msg.status).toBe(201);
    const rep = await http().post(`${API}/reports`).set(as(customer)).send({ targetType: 'MESSAGE', targetId: msg.body.id, reason: 'ABUSE' });
    expect(rep.status).toBe(201);
    // Own message can't be reported; strangers can't report a chat they're not in.
    expect((await http().post(`${API}/reports`).set(as(garage)).send({ targetType: 'MESSAGE', targetId: msg.body.id, reason: 'ABUSE' })).status).toBe(400);

    // Only admins see the queue.
    expect((await http().get(`${API}/admin/reports`).set(as(customer))).status).toBe(403);
    const safety = app.get(SafetyService);
    const open = await safety.listOpenReports();
    expect(open.items.find((r) => r.id === rep.body.id)?.preview).toBe('rude message');

    await safety.resolve(users[0], rep.body.id, { action: 'REMOVE_CONTENT' });
    expect((await prisma.message.findUniqueOrThrow({ where: { id: msg.body.id } })).content).toBe(REMOVED_MESSAGE);
    expect((await prisma.contentReport.findUniqueOrThrow({ where: { id: rep.body.id } })).status).toBe('ACTIONED');
    expect((await prisma.auditLog.count({ where: { action: 'report.remove_content', entityId: msg.body.id } }))).toBe(1);
  });

  it('a person can be reported from a chat, stored as that user', async () => {
    const rep = await http().post(`${API}/reports`).set(as(customer)).send({ targetType: 'THREAD', targetId: threadId, reason: 'SCAM' });
    expect(rep.status).toBe(201);
    expect(await prisma.contentReport.findUniqueOrThrow({ where: { id: rep.body.id } })).toMatchObject({ targetType: 'USER', targetId: garage.userId });
  });

  it('a block stops messages both ways, hides the chat, and stops quotes; unblocking restores', async () => {
    const block = await http().post(`${API}/blocks`).set(as(customer)).send({ threadId });
    expect(block.status).toBe(201);

    expect((await say(garage, 'still there?')).status).toBe(403);
    expect((await say(customer, 'hello')).status).toBe(403);
    const threads = await http().get(`${API}/chat/threads`).set(as(customer));
    expect((threads.body.items ?? threads.body).some((t: { id: string }) => t.id === threadId)).toBe(false);
    expect((await http().post(`${API}/chat/threads`).set(as(garage)).send({ providerId: garage.profileId })).status).not.toBe(201);

    const req = await newRequest();
    const quote = await http().post(`${API}/damage-requests/${req}/quotations`).set(as(garage))
      .send({ partsCost: 500, labourCost: 300, warrantyDays: 7, etaDescription: '1 day' });
    expect(quote.status).toBe(403);

    const list = await http().get(`${API}/blocks`).set(as(customer));
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].name).toMatch(/Safe Garage/);
    expect(JSON.stringify(list.body)).not.toContain(garage.userId); // no raw user ids handed out

    expect((await http().delete(`${API}/blocks/${list.body.items[0].id}`).set(as(customer))).status).toBe(200);
    expect((await say(garage, 'back again')).status).toBe(201);
  });

  it('a reported review is removed and the rating recomputed', async () => {
    // A finished job with a 1-star review (marked complete and reviewed directly; that flow is tested elsewhere).
    const req = await newRequest();
    const quote = await http().post(`${API}/damage-requests/${req}/quotations`).set(as(garage))
      .send({ partsCost: 100, labourCost: 100, warrantyDays: 7, etaDescription: '1 day' });
    expect(quote.status).toBe(201);
    const accepted = await http().post(`${API}/quotations/${quote.body.id}/accept`).set(as(customer)).send({});
    expect(accepted.status).toBe(201);
    const booking = await prisma.booking.update({ where: { id: accepted.body.id }, data: { status: 'COMPLETED' } });
    const review = await prisma.review.create({
      data: { bookingId: booking.id, customerId: customer.profileId, providerId: garage.profileId, rating: 1, comment: 'spam link' },
    });
    await prisma.providerProfile.update({ where: { id: garage.profileId }, data: { avgRating: 1, totalReviews: 1 } });

    const rep = await http().post(`${API}/reports`).set(as(garage)).send({ targetType: 'REVIEW', targetId: review.id, reason: 'SPAM' });
    expect(rep.status).toBe(201);
    await app.get(SafetyService).resolve(users[0], rep.body.id, { action: 'REMOVE_CONTENT' });

    expect((await prisma.review.findUniqueOrThrow({ where: { id: review.id } })).status).toBe('REMOVED');
    expect(await prisma.providerProfile.findUniqueOrThrow({ where: { id: garage.profileId } })).toMatchObject({ avgRating: 0, totalReviews: 0 });
  });
});
