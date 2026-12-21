import { CfnOutput, Duration, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elasticache from 'aws-cdk-lib/aws-elasticache';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as cr from 'aws-cdk-lib/custom-resources';
import { Construct } from 'constructs';
import { ECR_REPOSITORY, type EnvConfig } from './config';
import { CloudFrontWaf } from './cloudfront-waf';

export interface EnvStackProps extends StackProps {
  config: EnvConfig;
  /** Image tag to run (the git commit, set by the deploy workflow). */
  imageTag: string;
  alertEmail: string;
  /**
   * false = build everything but run 0 API tasks. The API refuses to start in production without the
   * provider keys (Razorpay, MSG91), and those are filled in Secrets Manager only after the first
   * deploy, so the very first deploy runs with the API off, then again with it on.
   */
  apiRunning?: boolean;
}

const API_PORT = 4000;
const DB_NAME = 'weyro';
/** Provider keys the owner fills in (Secrets Manager console). Empty ones are left unset at start-up. */
const PROVIDER_KEYS = [
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'MSG91_AUTH_KEY',
  'MSG91_OTP_TEMPLATE_ID',
  'MSG91_SENDER_ID',
  'SENTRY_DSN',
] as const;

/**
 * One Weyro environment (staging or production) in Mumbai:
 * CloudFront (HTTPS) → private load balancer (CloudFront VPC origin, no public address) →
 * Fargate API tasks → RDS PostgreSQL + PostGIS, optional Valkey, private S3.
 */
export class WeyroEnvStack extends Stack {
  constructor(scope: Construct, id: string, props: EnvStackProps) {
    super(scope, id, props);
    const { config } = props;
    const prefix = `weyro-${config.name}`;

    // ── Network: no NAT gateway (saves ~$35/month). Tasks get a public IP for outbound calls
    // (MSG91, Razorpay, Sentry, ECR), but accept traffic only from the load balancer.
    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'private', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });

    // M19: nothing gets "all outbound". The API only needs HTTPS out (AWS APIs, ECR, Razorpay, MSG91,
    // Expo push, Sentry), the database and Redis; DNS uses the VPC resolver, which security groups
    // don't filter. Blocks reverse shells and odd-port exfiltration if the API is ever compromised.
    const albSg = new ec2.SecurityGroup(this, 'AlbSg', { vpc, description: 'Private load balancer', allowAllOutbound: false });
    const apiSg = new ec2.SecurityGroup(this, 'ApiSg', { vpc, description: 'API tasks', allowAllOutbound: false });
    const dbSg = new ec2.SecurityGroup(this, 'DbSg', { vpc, description: 'PostgreSQL', allowAllOutbound: false });
    apiSg.addIngressRule(albSg, ec2.Port.tcp(API_PORT), 'Only the load balancer reaches the API');
    albSg.addEgressRule(apiSg, ec2.Port.tcp(API_PORT), 'Load balancer to the API (traffic and health checks)');
    dbSg.addIngressRule(apiSg, ec2.Port.tcp(5432), 'Only the API reaches the database');
    apiSg.addEgressRule(dbSg, ec2.Port.tcp(5432), 'API to the database');
    apiSg.addEgressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS: AWS APIs, ECR, payment/SMS/push providers');

    // ── Database: PostgreSQL 16 + PostGIS 3.4 (same as local and CI). Password managed by RDS,
    // without characters that would need escaping in a connection URL.
    const db = new rds.DatabaseInstance(this, 'Database', {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16_13 }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.BURSTABLE4_GRAVITON, ec2.InstanceSize[config.dbInstance.toUpperCase() as 'MICRO']),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [dbSg],
      databaseName: DB_NAME,
      credentials: rds.Credentials.fromGeneratedSecret('weyro', {
        secretName: `${prefix}/database`,
        excludeCharacters: ` %+~\`#$&*()|[]{}:;<>?!'/@"\\=,^`,
      }),
      multiAz: config.dbMultiAz,
      allocatedStorage: 20,
      maxAllocatedStorage: 100,
      storageType: rds.StorageType.GP3,
      storageEncrypted: true,
      publiclyAccessible: false,
      backupRetention: Duration.days(config.dbBackupDays),
      deletionProtection: config.protectData,
      removalPolicy: config.protectData ? RemovalPolicy.SNAPSHOT : RemovalPolicy.DESTROY,
      enablePerformanceInsights: true, // 7-day retention is free
      autoMinorVersionUpgrade: true,
      parameterGroup: new rds.ParameterGroup(this, 'DbParams', {
        engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16_13 }),
        parameters: { 'rds.force_ssl': '1' },
      }),
    });

    // ── Redis (Valkey), only when more than one API server runs (shared rate limits, sockets).
    let redisUrl: string | undefined;
    if (config.redis) {
      const redisSg = new ec2.SecurityGroup(this, 'RedisSg', { vpc, description: 'Valkey', allowAllOutbound: false });
      redisSg.addIngressRule(apiSg, ec2.Port.tcp(6379), 'Only the API reaches Redis');
      apiSg.addEgressRule(redisSg, ec2.Port.tcp(6379), 'API to Redis');
      const subnets = new elasticache.CfnSubnetGroup(this, 'RedisSubnets', {
        description: 'Valkey private subnets',
        subnetIds: vpc.isolatedSubnets.map((s) => s.subnetId),
      });
      const redis = new elasticache.CfnReplicationGroup(this, 'Redis', {
        replicationGroupDescription: `${prefix} Valkey`,
        engine: 'valkey',
        cacheNodeType: 'cache.t4g.micro',
        numCacheClusters: 1,
        transitEncryptionEnabled: true,
        atRestEncryptionEnabled: true,
        cacheSubnetGroupName: subnets.ref,
        securityGroupIds: [redisSg.securityGroupId],
      });
      redisUrl = `rediss://${redis.attrPrimaryEndPointAddress}:${redis.attrPrimaryEndPointPort}`;
    }

    // ── Files: private bucket for uploads and the nightly dataset (docs/DATA.md).
    const bucket = new s3.Bucket(this, 'Files', {
      bucketName: `${prefix}-files-${this.account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: config.protectData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !config.protectData,
      lifecycleRules: [
        {
          id: 'datasets-to-cheaper-storage',
          prefix: 'datasets/',
          transitions: [{ storageClass: s3.StorageClass.GLACIER_INSTANT_RETRIEVAL, transitionAfter: Duration.days(90) }],
        },
        { id: 'abandoned-uploads', abortIncompleteMultipartUploadAfter: Duration.days(2) },
      ],
      cors: [
        {
          // The web app uploads photos straight to S3 with short-lived signed URLs.
          allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET],
          allowedOrigins: ['*'],
          allowedHeaders: ['*'],
          maxAge: 3000,
        },
      ],
    });

    // ── Secrets: three generated by AWS, one the owner fills with provider keys.
    // Production keeps them even if the stack is deleted; staging removes them with the stack, so a
    // failed first deploy (rolled back) doesn't leave secrets that block the next attempt.
    const secretRemoval = config.protectData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    const generated = (name: string) =>
      new secretsmanager.Secret(this, name, {
        secretName: `${prefix}/${name}`,
        generateSecretString: { passwordLength: 48, excludePunctuation: true },
        removalPolicy: secretRemoval,
      });
    const jwtAccess = generated('jwt-access');
    const jwtRefresh = generated('jwt-refresh');
    const otpHash = generated('otp-hash');
    const providers = new secretsmanager.Secret(this, 'Providers', {
      secretName: `${prefix}/providers`,
      description: 'Fill in: Razorpay, MSG91 and Sentry keys (empty values are ignored at start-up).',
      generateSecretString: {
        secretStringTemplate: JSON.stringify(Object.fromEntries(PROVIDER_KEYS.map((k) => [k, '']))),
        generateStringKey: 'placeholder',
      },
      removalPolicy: secretRemoval,
    });

    // ── API on Fargate.
    const cluster = new ecs.Cluster(this, 'Cluster', { vpc, clusterName: prefix });
    const repository = ecr.Repository.fromRepositoryName(this, 'ApiRepository', ECR_REPOSITORY);
    const taskDef = new ecs.FargateTaskDefinition(this, 'ApiTask', {
      cpu: config.taskCpu,
      memoryLimitMiB: config.taskMemoryMb,
      runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.X86_64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
    });
    bucket.grantReadWrite(taskDef.taskRole); // the server's role: no storage keys anywhere

    const logGroup = new logs.LogGroup(this, 'ApiLogs', {
      logGroupName: `/weyro/${config.name}/api`,
      retention: config.logRetentionDays as logs.RetentionDays,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // Load balancer first: CloudFront's address is the API's public URL.
    const alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      vpc,
      internetFacing: false, // reachable only through CloudFront's VPC origin
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroup: albSg,
      idleTimeout: Duration.seconds(65),
    });
    // M18: request logs for incident response (who called what, from where), 90 days.
    const cdnLogs = new s3.Bucket(this, 'CdnLogs', {
      bucketName: `${prefix}-cdn-logs-${this.account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      // CloudFront standard logs are delivered with an object ACL.
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_PREFERRED,
      removalPolicy: config.protectData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !config.protectData,
      lifecycleRules: [{ id: 'expire-cdn-logs', expiration: Duration.days(90) }],
    });
    const waf = config.waf
      ? new CloudFrontWaf(this, 'Waf', { name: `${prefix}-api`, logRetentionDays: config.logRetentionDays })
      : undefined;
    // Custom address (api.weyro.in): the certificate must live in us-east-1, so it is referenced by ARN.
    const customDomain =
      config.domainName && config.certificateArn
        ? {
            domainNames: [config.domainName],
            certificate: acm.Certificate.fromCertificateArn(this, 'ApiCertificate', config.certificateArn),
            minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
          }
        : {};
    const distribution = new cloudfront.Distribution(this, 'Cdn', {
      comment: `${prefix} API`,
      ...customDomain,
      webAclId: waf?.webAclArn,
      enableLogging: true,
      logBucket: cdnLogs,
      logFilePrefix: 'cloudfront/',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200, // includes India edge locations
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: origins.VpcOrigin.withApplicationLoadBalancer(alb, {
          protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY, // AWS-internal hop; viewers always use HTTPS
          readTimeout: Duration.seconds(60),
        }),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED, // an API: never cache responses
        originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      },
    });
    const publicUrl = config.domainName && config.certificateArn
      ? `https://${config.domainName}`
      : `https://${distribution.distributionDomainName}`;

    // Only CloudFront's VPC-origin security group may reach the load balancer. Its id isn't
    // exposed by CloudFormation, so it's read once the distribution exists.
    const cfSg = new cr.AwsCustomResource(this, 'CloudFrontOriginSg', {
      onCreate: {
        service: 'EC2',
        action: 'describeSecurityGroups',
        parameters: {
          Filters: [
            { Name: 'vpc-id', Values: [vpc.vpcId] },
            { Name: 'group-name', Values: ['CloudFront-VPCOrigins-Service-SG'] },
          ],
        },
        physicalResourceId: cr.PhysicalResourceId.of(`${prefix}-cf-origin-sg`),
      },
      policy: cr.AwsCustomResourcePolicy.fromSdkCalls({ resources: cr.AwsCustomResourcePolicy.ANY_RESOURCE }),
      installLatestAwsSdk: false,
    });
    cfSg.node.addDependency(distribution);
    // A separate rule resource (not inline on the group): the group must exist before the load
    // balancer and CloudFront, while this rule can only be added after them.
    new ec2.CfnSecurityGroupIngress(this, 'AlbFromCloudFront', {
      groupId: albSg.securityGroupId,
      sourceSecurityGroupId: cfSg.getResponseField('SecurityGroups.0.GroupId'),
      ipProtocol: 'tcp',
      fromPort: 80,
      toPort: 80,
      description: 'Only CloudFront reaches the load balancer',
    });

    const secret = (s: secretsmanager.ISecret, field?: string) => ecs.Secret.fromSecretsManager(s, field);
    taskDef.addContainer('api', {
      image: ecs.ContainerImage.fromEcrRepository(repository, props.imageTag),
      logging: ecs.LogDrivers.awsLogs({ logGroup, streamPrefix: 'api' }),
      portMappings: [{ containerPort: API_PORT }],
      environment: {
        NODE_ENV: 'production',
        PORT: String(API_PORT),
        API_PUBLIC_URL: publicUrl,
        TRUST_PROXY: '2', // CloudFront, then the load balancer
        DB_HOST: db.dbInstanceEndpointAddress,
        DB_NAME,
        // Per task. The load test used ~20% of 10, so 8 is plenty; 2 tasks x 8 stays far under RDS limits.
        DATABASE_POOL_MAX: '8',
        // bcrypt and other crypto run on libuv's pool (default 4 threads); logins queue behind it.
        UV_THREADPOOL_SIZE: '8',
        STORAGE_DRIVER: 's3',
        STORAGE_BUCKET: bucket.bucketName,
        STORAGE_REGION: this.region,
        // Staging test mode (config.testMode): codes in the logs, simulated payments, until MSG91 and
        // Razorpay test keys are ready. Production: always the real providers.
        ...(config.testMode
          ? { APP_ENV: 'staging', PAYMENT_GATEWAY: 'mock', SMS_PROVIDER: 'console' }
          : { PAYMENT_GATEWAY: 'razorpay', SMS_PROVIDER: 'msg91' }),
        // The API's own address is always allowed, plus any web app listed in config.
        CORS_ORIGINS: [publicUrl, ...config.corsOrigins].join(','),
        SENTRY_ENVIRONMENT: config.name,
        SENTRY_RELEASE: props.imageTag,
        ...(redisUrl ? { REDIS_URL: redisUrl } : {}),
      },
      secrets: {
        DB_USER: secret(db.secret!, 'username'),
        DB_PASSWORD: secret(db.secret!, 'password'),
        JWT_ACCESS_SECRET: secret(jwtAccess),
        JWT_REFRESH_SECRET: secret(jwtRefresh),
        OTP_HASH_SECRET: secret(otpHash),
        ...Object.fromEntries(PROVIDER_KEYS.map((k) => [k, secret(providers, k)])),
      },
      // Build the connection URL, drop provider keys not filled in yet, migrate, then start.
      // A failed migration stops the new version; the old one keeps serving (rolling deploy).
      entryPoint: ['sh', '-c'],
      command: [
        [
          'export DATABASE_URL="postgresql://$DB_USER:$DB_PASSWORD@$DB_HOST:5432/$DB_NAME?sslmode=require"',
          'export DIRECT_URL="$DATABASE_URL"',
          // `if` (not `[ ] && unset`): a filled-in last key must not make the loop "fail" and stop start-up.
          `for k in ${PROVIDER_KEYS.join(' ')}; do eval "v=\\$$k"; if [ -z "$v" ]; then unset "$k"; fi; done`,
          // Prisma holds a database lock while migrating and gives up after ~10 s if another task has it.
          // Retry instead of exiting, so a second task waits for the first one's migration (up to 5 min).
          '{ n=0; until npm run db:migrate:deploy; do n=$((n+1)); if [ $n -ge 30 ]; then exit 1; fi; sleep 10; done; }',
          'exec node apps/api/dist/main.js',
        ].join(' && '),
      ],
    });

    const service = new ecs.FargateService(this, 'ApiService', {
      cluster,
      serviceName: `${prefix}-api`,
      taskDefinition: taskDef,
      desiredCount: props.apiRunning === false ? 0 : config.desiredCount,
      assignPublicIp: true,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroups: [apiSg],
      minHealthyPercent: 100, // keep the old version serving until the new one is healthy
      maxHealthyPercent: 200,
      circuitBreaker: { enable: true, rollback: true }, // a failing release rolls itself back
      // Migrations run before the API listens. A task killed mid-migration leaves it marked failed and blocks
      // every later deploy, so allow 10 min. Long data migrations belong in a one-off task, not here.
      healthCheckGracePeriod: Duration.minutes(10),
      enableExecuteCommand: false,
    });
    // Automatic scaling: add servers when average CPU stays above 60%, remove them when it falls.
    // Only while the API is meant to run (a first deploy runs with apiRunning=false and 0 tasks).
    // Each deploy sets the count back to desiredCount; under load, scaling adds servers again
    // within a few minutes.
    if (config.maxCount > 1 && !config.redis) {
      throw new Error(`${config.name}: maxCount ${config.maxCount} needs redis (shared rate limits, OTP limits, sockets)`);
    }
    if (props.apiRunning !== false && config.maxCount > config.desiredCount) {
      const scaling = service.autoScaleTaskCount({ minCapacity: config.desiredCount, maxCapacity: config.maxCount });
      scaling.scaleOnCpuUtilization('CpuScaling', {
        targetUtilizationPercent: 60,
        scaleOutCooldown: Duration.minutes(1),
        scaleInCooldown: Duration.minutes(5),
      });
    }
    const listener = alb.addListener('Http', { port: 80, open: false });
    const targets = listener.addTargets('Api', {
      port: API_PORT,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [service],
      deregistrationDelay: Duration.seconds(20),
      healthCheck: { path: '/api/v1/ready', interval: Duration.seconds(15), healthyThresholdCount: 2, unhealthyThresholdCount: 3 },
    });

    // ── Alarms → email.
    const topic = new sns.Topic(this, 'Alerts', { displayName: `Weyro ${config.name} alerts` });
    topic.addSubscription(new subs.EmailSubscription(props.alertEmail));
    const alarm = (id: string, metric: cloudwatch.IMetric, threshold: number, description: string, evaluationPeriods = 1) =>
      new cloudwatch.Alarm(this, id, {
        metric,
        threshold,
        evaluationPeriods,
        alarmDescription: description,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new cwActions.SnsAction(topic));
    alarm(
      'Api5xx',
      targets.metrics.httpCodeTarget(elbv2.HttpCodeTarget.TARGET_5XX_COUNT, { period: Duration.minutes(5), statistic: 'Sum' }),
      10,
      'The API returned 10+ server errors in 5 minutes',
    );
    // The API logs OTP_ABUSE_ALERT (once an hour) at 80% of the OTP global hourly cap and when it is hit.
    const otpAbuse = new logs.MetricFilter(this, 'OtpAbuseFilter', {
      logGroup,
      metricNamespace: 'Weyro',
      metricName: `${config.name}-otp-abuse-alerts`,
      filterPattern: logs.FilterPattern.anyTerm('OTP_ABUSE_ALERT'),
      metricValue: '1',
    });
    alarm(
      'OtpAbuse',
      otpAbuse.metric({ period: Duration.minutes(5), statistic: 'Sum' }),
      1,
      'Login-code SMS sends reached 80% of (or hit) the hourly cap: possible SMS pumping',
    );
    // Log-based security alarms (markers written by auth.service.ts).
    const logAlarm = (id: string, marker: string, threshold: number, description: string) => {
      const filter = new logs.MetricFilter(this, `${id}Filter`, {
        logGroup,
        metricNamespace: 'Weyro',
        metricName: `${config.name}-${marker.toLowerCase().replace(/_/g, '-')}`,
        filterPattern: logs.FilterPattern.anyTerm(marker),
        metricValue: '1',
      });
      alarm(id, filter.metric({ period: Duration.minutes(5), statistic: 'Sum' }), threshold, description);
    };
    logAlarm('LoginFailures', 'LOGIN_FAILED', 100, '100+ failed logins in 5 minutes: possible password guessing');
    logAlarm('AdminLogin', 'ADMIN_LOGIN', 1, 'Someone signed in to the admin account');
    // Store rule (Apple 1.2): reported content must be handled within 24 hours.
    logAlarm('ContentReport', 'CONTENT_REPORT', 1, 'A user reported a message, review or person: review it in the admin Reports screen within 24 hours');
    // Sustained high CPU even with scaling means it has hit maxCount: time to raise it or the server size.
    alarm('ApiCpu', service.metricCpuUtilization({ period: Duration.minutes(5) }), 85, 'API CPU above 85% for 15 minutes (scaling may be at its maximum)', 3);
    alarm('ApiUnhealthy', targets.metrics.unhealthyHostCount({ period: Duration.minutes(5) }), 1, 'An API server is failing its health check', 2);
    alarm('DbCpu', db.metricCPUUtilization({ period: Duration.minutes(5) }), 80, 'Database CPU above 80% for 15 minutes', 3);
    new cloudwatch.Alarm(this, 'DbStorageLow', {
      metric: db.metricFreeStorageSpace({ period: Duration.minutes(15) }),
      threshold: 2 * 1024 ** 3,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      alarmDescription: 'Database has less than 2 GB free',
    }).addAlarmAction(new cwActions.SnsAction(topic));

    new CfnOutput(this, 'CloudFrontDomain', {
      value: distribution.distributionDomainName,
      description: 'Cloudflare: CNAME the API address to this, proxy off (DNS only)',
    });
    new CfnOutput(this, 'ApiUrl', { value: `${publicUrl}/api/v1`, description: 'EXPO_PUBLIC_API_URL for this environment' });
    new CfnOutput(this, 'FilesBucket', { value: bucket.bucketName });
    new CfnOutput(this, 'ProvidersSecret', { value: providers.secretName, description: 'Fill in Razorpay, MSG91 and Sentry keys here' });
    new CfnOutput(this, 'LogGroup', { value: logGroup.logGroupName });
  }
}
