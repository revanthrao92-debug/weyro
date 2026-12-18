/**
 * Messages list: preview line and newest-activity-first order, including paging. Real app + database.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../modules/auth/auth.service';
import { seedRegisterOtp } from './otp-helper';

type Session = { token: string; userId: string; profileId: string };

describe('Messages list (Postgres)', () => {
  const API = '/api/v1';
  const suffix = String(Date.now()).slice(-7);
  let seq = 0;
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const users: string[] = [];

  const register = async (role: 'CUSTOMER' | 'PROVIDER'): Promise<Session> => {
    const phone = `+9179${suffix}${seq++}`;
    const res = (await app.get(AuthService).register({
      email: `e2e-chatlist-${suffix}-${seq}@example.com`, phone, otpCode: await seedRegisterOtp(prisma, phone), password: 'ChatList123!', role,
      firstName: 'Chat', lastName: 'List',
      ...(role === 'PROVIDER' ? { providerType: 'GARAGE', businessName: `List Garage ${seq}`, address: 'Kukatpally', latitude: 17.49, longitude: 78.4 } : {}),
    } as never)) as { accessToken: string; user: any };
    users.push(res.user.id);
    return { token: res.accessToken, userId: res.user.id, profileId: res.user.customerProfile?.id ?? res.user.providerProfile?.id };
  };
  const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await app.close();
  });

  it('shows the latest message as the preview and puts the most recent conversation first', async () => {
    const customer = await register('CUSTOMER');
    const first = await register('PROVIDER');
    const second = await register('PROVIDER');
    const t1 = (await http().post(`${API}/chat/threads`).set(as(customer)).send({ providerId: first.profileId })).body.id;
    const t2 = (await http().post(`${API}/chat/threads`).set(as(customer)).send({ providerId: second.profileId })).body.id;

    await http().post(`${API}/chat/threads/${t2}/messages`).set(as(customer)).send({ content: 'hello second' });
    await new Promise((r) => setTimeout(r, 20));
    await http().post(`${API}/chat/threads/${t1}/messages`).set(as(customer)).send({ content: 'older chat, newest message' });

    const list = await http().get(`${API}/chat/threads`).set(as(customer));
    expect(list.status).toBe(200);
    expect(list.body.items.map((t: { id: string }) => t.id)).toEqual([t1, t2]);
    expect(list.body.items[0].lastMessage).toBe('older chat, newest message');
    expect(list.body.items[1].lastMessage).toBe('hello second');

    // Paging one at a time returns every conversation exactly once, in the same order.
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: request.Response = await http().get(`${API}/chat/threads`).query({ limit: 1, ...(cursor ? { cursor } : {}) }).set(as(customer));
      seen.push(...page.body.items.map((t: { id: string }) => t.id));
      cursor = page.body.nextCursor;
    } while (cursor);
    expect(seen).toEqual([t1, t2]);
  });
});
