import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { ENVIRONMENTS } from '../lib/config';
import { WeyroEnvStack } from '../lib/env-stack';
import { WeyroSharedStack } from '../lib/shared-stack';
import { WAF_RULES } from '../lib/cloudfront-waf';

const env = { account: '123456789012', region: 'ap-south-1' };
const build = (name: 'staging' | 'production') =>
  Template.fromStack(
    new WeyroEnvStack(new App(), `Test${name}`, { env, config: ENVIRONMENTS[name], imageTag: 'abc123', alertEmail: 'a@b.c' }),
  );
const staging = build('staging');
const production = build('production');

describe('safety of each environment', () => {
  it.each([
    ['staging', staging],
    ['production', production],
  ])('%s: the database is private, encrypted, PostgreSQL 16 and forces SSL', (_name, t) => {
    t.hasResourceProperties('AWS::RDS::DBInstance', {
      PubliclyAccessible: false,
      StorageEncrypted: true,
      Engine: 'postgres',
      EngineVersion: Match.stringLikeRegexp('^16\\.'),
    });
    t.hasResourceProperties('AWS::RDS::DBParameterGroup', { Parameters: { 'rds.force_ssl': '1' } });
  });

  it.each([
    ['staging', staging],
    ['production', production],
  ])('%s: the files bucket is fully private and HTTPS-only', (_name, t) => {
    t.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
    t.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Effect: 'Deny', Condition: { Bool: { 'aws:SecureTransport': 'false' } } }),
        ]),
      },
    });
  });

  it.each([
    ['staging', staging],
    ['production', production],
  ])('%s: the load balancer has no public address and only CloudFront may reach it', (_name, t) => {
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::LoadBalancer', { Scheme: 'internal' });
    t.hasResourceProperties('AWS::EC2::SecurityGroupIngress', { FromPort: 80, ToPort: 80, Description: 'Only CloudFront reaches the load balancer' });
    // No open-to-the-world rule on any security group.
    for (const sg of Object.values(t.findResources('AWS::EC2::SecurityGroup'))) {
      for (const rule of (sg as any).Properties.SecurityGroupIngress ?? []) expect(rule.CidrIp).not.toBe('0.0.0.0/0');
    }
  });

  it.each([
    ['staging', staging],
    ['production', production],
  ])('%s: no NAT gateway (cost), HTTPS for viewers, API responses never cached', (_name, t) => {
    t.resourceCountIs('AWS::EC2::NatGateway', 0);
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultCacheBehavior: Match.objectLike({
          ViewerProtocolPolicy: 'redirect-to-https',
          CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad', // AWS managed CachingDisabled
        }),
      }),
    });
  });

  it.each([
    ['staging', staging],
    ['production', production],
  ])('%s: a failing release rolls itself back and the old version keeps serving', (_name, t) => {
    t.hasResourceProperties('AWS::ECS::Service', {
      DeploymentConfiguration: Match.objectLike({
        DeploymentCircuitBreaker: { Enable: true, Rollback: true },
        MinimumHealthyPercent: 100,
      }),
    });
  });

  it.each([
    ['staging', staging],
    ['production', production],
  ])('%s: no storage keys: the API uses its role for S3', (_name, t) => {
    const [taskDef] = Object.values(t.findResources('AWS::ECS::TaskDefinition')) as any[];
    const container = taskDef.Properties.ContainerDefinitions[0];
    const names = [...container.Environment, ...container.Secrets].map((e: { Name: string }) => e.Name);
    expect(names).not.toContain('STORAGE_ACCESS_KEY');
    expect(names).not.toContain('STORAGE_SECRET_KEY');
    expect(names).toEqual(expect.arrayContaining(['DB_PASSWORD', 'JWT_ACCESS_SECRET', 'OTP_HASH_SECRET', 'STORAGE_BUCKET']));
    expect(container.Environment).toEqual(expect.arrayContaining([{ Name: 'TRUST_PROXY', Value: '2' }]));
  });
});

describe('edge protection and network (review M18, M19)', () => {
  it('production puts AWS WAF on the API distribution; staging does not (cost)', () => {
    production.resourceCountIs('Custom::CloudFrontWebAcl', 1);
    production.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({ WebACLId: Match.anyValue() }),
    });
    staging.resourceCountIs('Custom::CloudFrontWebAcl', 0);
  });

  it.each([
    ['staging', staging, 'api-staging.weyro.in'],
    ['production', production, 'api.weyro.in'],
  ])('%s: the API answers on its own weyro.in address with the us-east-1 certificate, TLS 1.2+ only', (_name, t, domain) => {
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        Aliases: [domain],
        ViewerCertificate: Match.objectLike({
          AcmCertificateArn: Match.stringLikeRegexp('^arn:aws:acm:us-east-1:'),
          MinimumProtocolVersion: 'TLSv1.2_2021',
          SslSupportMethod: 'sni-only',
        }),
      }),
    });
  });

  it('the WAF rules rate-limit per IP and on auth routes, and run the AWS managed sets', () => {
    const names = WAF_RULES.map((r) => r.Name);
    expect(names).toEqual([
      'rate-limit-per-ip',
      'rate-limit-auth',
      'AWSManagedRulesAmazonIpReputationList',
      'AWSManagedRulesCommonRuleSet',
      'AWSManagedRulesKnownBadInputsRuleSet',
    ]);
    expect(WAF_RULES.map((r) => r.Priority)).toEqual([0, 1, 2, 3, 4]);
  });

  it.each([
    ['staging', staging],
    ['production', production],
  ])('%s: CloudFront writes request logs to a private bucket kept 90 days', (_name, t) => {
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({ Logging: Match.objectLike({ Prefix: 'cloudfront/' }) }),
    });
    t.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: { Rules: Match.arrayWith([Match.objectLike({ Id: 'expire-cdn-logs', ExpirationInDays: 90 })]) },
    });
  });

  it.each([
    ['staging', staging],
    ['production', production],
  ])('%s: no security group allows all outbound traffic; the API only gets HTTPS, database and Redis', (_name, t) => {
    const groups = Object.values(t.findResources('AWS::EC2::SecurityGroup')) as any[];
    for (const g of groups) {
      for (const rule of g.Properties.SecurityGroupEgress ?? []) {
        // CDK's placeholder for "no outbound" is ICMP 252-86 to 255.255.255.255/32.
        if (rule.CidrIp === '255.255.255.255/32') continue;
        expect(rule.IpProtocol).not.toBe('-1');
        if (rule.CidrIp === '0.0.0.0/0') expect([rule.FromPort, rule.ToPort]).toEqual([443, 443]);
      }
    }
    const egress = Object.values(t.findResources('AWS::EC2::SecurityGroupEgress')) as any[];
    expect(egress.every((e) => e.Properties.IpProtocol !== '-1')).toBe(true);
  });
});

describe('first deploy and migrations', () => {
  it('runs the API by default, and runs 0 tasks when deployed with apiRunning=false (keys not filled yet)', () => {
    production.hasResourceProperties('AWS::ECS::Service', { DesiredCount: 2 });
    const off = Template.fromStack(
      new WeyroEnvStack(new App(), 'TestOff', {
        env,
        config: ENVIRONMENTS.production,
        imageTag: 'abc123',
        alertEmail: 'a@b.c',
        apiRunning: false,
      }),
    );
    off.hasResourceProperties('AWS::ECS::Service', { DesiredCount: 0 });
  });

  it('migrates before starting, waits for another task holding the migration lock, and allows 10 min', () => {
    production.hasResourceProperties('AWS::ECS::Service', { HealthCheckGracePeriodSeconds: 600 });
    const [taskDef] = Object.values(production.findResources('AWS::ECS::TaskDefinition')) as any[];
    const command: string = taskDef.Properties.ContainerDefinitions[0].Command[0];
    expect(command).toMatch(/until npm run db:migrate:deploy; do .*sleep 10; done; \} && exec node apps\/api\/dist\/main\.js$/);
    expect(command.indexOf('db:migrate:deploy')).toBeLessThan(command.indexOf('exec node'));
  });
});

describe('production is stricter than staging', () => {
  it('production keeps its secrets on delete; staging removes them (no leftovers after a failed deploy)', () => {
    const policies = (t: Template) =>
      Object.values(t.findResources('AWS::SecretsManager::Secret'))
        .filter((r: any) => /\/(jwt-access|jwt-refresh|otp-hash|providers)$/.test(r.Properties.Name ?? ''))
        .map((r: any) => r.DeletionPolicy);
    expect(policies(production)).toEqual(['Retain', 'Retain', 'Retain', 'Retain']);
    expect(policies(staging)).toEqual(['Delete', 'Delete', 'Delete', 'Delete']);
  });

  it('production keeps its database on delete and protects it; staging does not', () => {
    production.hasResource('AWS::RDS::DBInstance', { DeletionPolicy: 'Snapshot', Properties: Match.objectLike({ DeletionProtection: true }) });
    staging.hasResource('AWS::RDS::DBInstance', { DeletionPolicy: 'Delete', Properties: Match.objectLike({ DeletionProtection: false }) });
    production.hasResourceProperties('AWS::RDS::DBInstance', { BackupRetentionPeriod: 14 });
  });

  it('production runs the real SMS and payment services, never the staging test mode', () => {
    const envOf = (t: Template) =>
      (Object.values(t.findResources('AWS::ECS::TaskDefinition'))[0] as any).Properties.ContainerDefinitions[0].Environment;
    expect(ENVIRONMENTS.production.testMode).toBe(false);
    expect(envOf(production)).toEqual(
      expect.arrayContaining([
        { Name: 'NODE_ENV', Value: 'production' },
        { Name: 'PAYMENT_GATEWAY', Value: 'razorpay' },
        { Name: 'SMS_PROVIDER', Value: 'msg91' },
        expect.objectContaining({ Name: 'CORS_ORIGINS' }),
      ]),
    );
    expect(envOf(production).map((e: { Name: string }) => e.Name)).not.toContain('APP_ENV');
    // Staging: production mode with only SMS and payments in test mode.
    expect(envOf(staging)).toEqual(
      expect.arrayContaining([
        { Name: 'NODE_ENV', Value: 'production' },
        { Name: 'APP_ENV', Value: 'staging' },
        { Name: 'PAYMENT_GATEWAY', Value: 'mock' },
        { Name: 'SMS_PROVIDER', Value: 'console' },
        expect.objectContaining({ Name: 'CORS_ORIGINS' }),
      ]),
    );
  });
});

describe('capacity (docs/LOAD_TEST.md)', () => {
  const envOf = (t: Template) =>
    (Object.values(t.findResources('AWS::ECS::TaskDefinition'))[0] as any).Properties.ContainerDefinitions[0].Environment;

  it('production runs two 1 vCPU / 2 GB tasks with Redis; staging one task of the same size', () => {
    for (const t of [production, staging]) {
      t.hasResourceProperties('AWS::ECS::TaskDefinition', { Cpu: '1024', Memory: '2048' });
      expect(envOf(t)).toEqual(
        expect.arrayContaining([
          { Name: 'UV_THREADPOOL_SIZE', Value: '8' },
          { Name: 'DATABASE_POOL_MAX', Value: '8' },
        ]),
      );
    }
    production.hasResourceProperties('AWS::ECS::Service', { DesiredCount: 2 });
    production.resourceCountIs('AWS::ElastiCache::ReplicationGroup', 1);
    expect(envOf(production)).toEqual(expect.arrayContaining([expect.objectContaining({ Name: 'REDIS_URL' })]));
    staging.hasResourceProperties('AWS::ECS::Service', { DesiredCount: 1 });
  });

  it('production scales 2 → 4 servers on CPU (60% target); staging never scales; no scaling while the API is off', () => {
    production.hasResourceProperties('AWS::ApplicationAutoScaling::ScalableTarget', {
      MinCapacity: 2,
      MaxCapacity: 4,
      ScalableDimension: 'ecs:service:DesiredCount',
    });
    production.hasResourceProperties('AWS::ApplicationAutoScaling::ScalingPolicy', {
      PolicyType: 'TargetTrackingScaling',
      TargetTrackingScalingPolicyConfiguration: Match.objectLike({
        TargetValue: 60,
        PredefinedMetricSpecification: { PredefinedMetricType: 'ECSServiceAverageCPUUtilization' },
      }),
    });
    production.hasResourceProperties('AWS::CloudWatch::Alarm', { Threshold: 85, EvaluationPeriods: 3, MetricName: 'CPUUtilization', Namespace: 'AWS/ECS' });
    staging.resourceCountIs('AWS::ApplicationAutoScaling::ScalableTarget', 0);
    const off = Template.fromStack(
      new WeyroEnvStack(new App(), 'TestOff', { env, config: ENVIRONMENTS.production, imageTag: 'abc123', alertEmail: 'a@b.c', apiRunning: false }),
    );
    off.hasResourceProperties('AWS::ECS::Service', { DesiredCount: 0 });
    off.resourceCountIs('AWS::ApplicationAutoScaling::ScalableTarget', 0);
  });

  it('refuses more than one server without Redis', () => {
    expect(
      () => new WeyroEnvStack(new App(), 'TestBad', { env, config: { ...ENVIRONMENTS.staging, maxCount: 3 }, imageTag: 'abc123', alertEmail: 'a@b.c' }),
    ).toThrow(/needs redis/);
  });

  it('emails on failed-login spikes and on every admin sign-in', () => {
    for (const t of [production, staging]) {
      t.hasResourceProperties('AWS::Logs::MetricFilter', { FilterPattern: Match.stringLikeRegexp('LOGIN_FAILED') });
      t.hasResourceProperties('AWS::Logs::MetricFilter', { FilterPattern: Match.stringLikeRegexp('ADMIN_LOGIN') });
      t.hasResourceProperties('AWS::CloudWatch::Alarm', { AlarmDescription: Match.stringLikeRegexp('failed logins'), Threshold: 100 });
      t.hasResourceProperties('AWS::CloudWatch::Alarm', { AlarmDescription: Match.stringLikeRegexp('admin account'), Threshold: 1 });
    }
  });

  it('emails on every content report (Apple 1.2: act within 24 hours)', () => {
    production.hasResourceProperties('AWS::Logs::MetricFilter', { FilterPattern: Match.stringLikeRegexp('CONTENT_REPORT') });
  });

  it('emails when the API logs an OTP abuse alert', () => {
    for (const t of [production, staging]) {
      t.hasResourceProperties('AWS::Logs::MetricFilter', { FilterPattern: Match.stringLikeRegexp('OTP_ABUSE_ALERT') });
      t.hasResourceProperties('AWS::CloudWatch::Alarm', { AlarmDescription: Match.stringLikeRegexp('SMS pumping') });
    }
    staging.resourceCountIs('AWS::ElastiCache::ReplicationGroup', 0);
  });
});

describe('shared stack', () => {
  const shared = Template.fromStack(new WeyroSharedStack(new App(), 'TestShared', { env, alertEmail: 'a@b.c', monthlyBudgetUsd: 100 }));

  it('only this repository\'s staging/production GitHub environments can deploy', () => {
    shared.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({
            Condition: {
              StringEquals: { 'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com' },
              StringLike: {
                // Only GitHub's immutable subject (owner/repo ids): a freed, re-registered repo name
                // must not get the deploy role.
                'token.actions.githubusercontent.com:sub': [
                  'repo:revanthrao92-debug@261251511/weyro@1418567076:environment:aws-staging',
                  'repo:revanthrao92-debug@261251511/weyro@1418567076:environment:aws-production',
                ],
              },
            },
          }),
        ],
      },
    });
  });

  it('the deploy role may read (only) Weyro stack outputs for the post-deploy check', () => {
    shared.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'cloudformation:DescribeStacks',
            Effect: 'Allow',
            Resource: 'arn:aws:cloudformation:ap-south-1:123456789012:stack/Weyro*/*',
          }),
        ]),
      },
    });
  });

  it('images are immutable and scanned; a monthly budget emails at 80% forecast and 100% actual', () => {
    shared.hasResourceProperties('AWS::ECR::Repository', { ImageTagMutability: 'IMMUTABLE', ImageScanningConfiguration: { ScanOnPush: true } });
    shared.hasResourceProperties('AWS::Budgets::Budget', {
      NotificationsWithSubscribers: Match.arrayWith([
        Match.objectLike({ Notification: Match.objectLike({ NotificationType: 'FORECASTED', Threshold: 80 }) }),
        Match.objectLike({ Notification: Match.objectLike({ NotificationType: 'ACTUAL', Threshold: 100 }) }),
      ]),
    });
  });
});
