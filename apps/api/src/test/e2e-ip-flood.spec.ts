/**
 * H4: requests that fail authentication are still rate-limited per IP (the limit runs before
 * authentication). Own app instance, so using up the IP budget can't affect other suites.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { IP_FLOOD_LIMIT_PER_MINUTE } from '../common/guards/ip-flood.guard';

describe('IP flood limit before authentication (H4)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('counts forged-token requests and refuses them with 429 past the limit', async () => {
    const forged = { Authorization: 'Bearer not-a-real-token' };
    const statuses: number[] = [];
    for (let i = 0; i < IP_FLOOD_LIMIT_PER_MINUTE + 3; i++) {
      statuses.push((await request(app.getHttpServer()).get('/api/v1/auth/me').set(forged)).status);
    }
    expect(statuses.slice(0, IP_FLOOD_LIMIT_PER_MINUTE).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(IP_FLOOD_LIMIT_PER_MINUTE)).toEqual([429, 429, 429]);
  });
});
