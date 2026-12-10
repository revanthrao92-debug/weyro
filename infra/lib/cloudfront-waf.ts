import { CustomResource, Duration, Stack } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as cr from 'aws-cdk-lib/custom-resources';
import { Construct } from 'constructs';

/**
 * M18: AWS WAF for the API's CloudFront distribution.
 *
 * A CloudFront web ACL must live in us-east-1, and this project may not run CloudFormation there
 * (only WAF and CloudWatch Logs are allowed outside Mumbai). So a small function in this
 * (Mumbai) stack creates, updates and deletes the web ACL and its log group in us-east-1.
 * A web ACL on the private load balancer instead would only see CloudFront's addresses, and its
 * rate rules would trust a client-editable X-Forwarded-For header.
 */
export interface CloudFrontWafProps {
  /** Web ACL name, e.g. "weyro-production-api". Log group becomes aws-waf-logs-<name>. */
  name: string;
  logRetentionDays: number;
}

const managed = (name: string, priority: number, countOnly: string[] = []) => ({
  Name: name,
  Priority: priority,
  OverrideAction: { None: {} },
  Statement: {
    ManagedRuleGroupStatement: {
      VendorName: 'AWS',
      Name: name,
      ...(countOnly.length ? { RuleActionOverrides: countOnly.map((n) => ({ Name: n, ActionToUse: { Count: {} } })) } : {}),
    },
  },
  VisibilityConfig: { SampledRequestsEnabled: true, CloudWatchMetricsEnabled: true, MetricName: name },
});

/** The rules, in order. Exported so the infra test can check them. */
export const WAF_RULES = [
  {
    // Above the API's own 600/min per IP (IpFloodGuard) so the app limit normally acts first; this
    // one stops a flood before it costs any compute.
    Name: 'rate-limit-per-ip',
    Priority: 0,
    Action: { Block: {} },
    Statement: { RateBasedStatement: { Limit: 3000, EvaluationWindowSec: 300, AggregateKeyType: 'IP' } },
    VisibilityConfig: { SampledRequestsEnabled: true, CloudWatchMetricsEnabled: true, MetricName: 'rate-limit-per-ip' },
  },
  {
    // Login, sign-up and SMS-code routes: credential stuffing and OTP pumping.
    Name: 'rate-limit-auth',
    Priority: 1,
    Action: { Block: {} },
    Statement: {
      RateBasedStatement: {
        Limit: 100,
        EvaluationWindowSec: 300,
        AggregateKeyType: 'IP',
        ScopeDownStatement: {
          ByteMatchStatement: {
            FieldToMatch: { UriPath: {} },
            PositionalConstraint: 'STARTS_WITH',
            SearchString: '/api/v1/auth/',
            TextTransformations: [{ Priority: 0, Type: 'LOWERCASE' }],
          },
        },
      },
    },
    VisibilityConfig: { SampledRequestsEnabled: true, CloudWatchMetricsEnabled: true, MetricName: 'rate-limit-auth' },
  },
  managed('AWSManagedRulesAmazonIpReputationList', 2),
  // Count, not block: chat text and job descriptions may legitimately contain "<", and webhook
  // bodies can exceed 8 KB. Everything else in the common set blocks.
  managed('AWSManagedRulesCommonRuleSet', 3, ['SizeRestrictions_BODY', 'CrossSiteScripting_BODY']),
  managed('AWSManagedRulesKnownBadInputsRuleSet', 4),
];

const HANDLER = `
const { WAFV2Client, CreateWebACLCommand, UpdateWebACLCommand, GetWebACLCommand, DeleteWebACLCommand,
  PutLoggingConfigurationCommand, DeleteLoggingConfigurationCommand } = require('@aws-sdk/client-wafv2');
const { CloudWatchLogsClient, CreateLogGroupCommand, PutRetentionPolicyCommand } = require('@aws-sdk/client-cloudwatch-logs');
const waf = new WAFV2Client({ region: 'us-east-1' });
const logs = new CloudWatchLogsClient({ region: 'us-east-1' });
const visibility = (name) => ({ SampledRequestsEnabled: true, CloudWatchMetricsEnabled: true, MetricName: name.replace(/[^A-Za-z0-9]/g, '') });
const ignore = (names) => (e) => { if (!names.includes(e.name)) throw e; };

async function enableLogging(arn, name, retentionDays, account) {
  const group = 'aws-waf-logs-' + name;
  await logs.send(new CreateLogGroupCommand({ logGroupName: group })).catch(ignore(['ResourceAlreadyExistsException']));
  await logs.send(new PutRetentionPolicyCommand({ logGroupName: group, retentionInDays: retentionDays }));
  await waf.send(new PutLoggingConfigurationCommand({ LoggingConfiguration: {
    ResourceArn: arn,
    LogDestinationConfigs: ['arn:aws:logs:us-east-1:' + account + ':log-group:' + group],
    // Never keep login tokens or cookies in the logs.
    RedactedFields: [{ SingleHeader: { Name: 'authorization' } }, { SingleHeader: { Name: 'cookie' } }],
  } }));
}

exports.handler = async (event, context) => {
  const p = event.ResourceProperties;
  const rules = JSON.parse(p.Rules);
  const retention = Number(p.LogRetentionDays);
  const account = context.invokedFunctionArn.split(':')[4];
  if (event.RequestType === 'Create' || (event.RequestType === 'Update' && p.Name !== event.OldResourceProperties.Name)) {
    const res = await waf.send(new CreateWebACLCommand({
      Name: p.Name, Scope: 'CLOUDFRONT', DefaultAction: { Allow: {} }, Rules: rules, VisibilityConfig: visibility(p.Name),
    }));
    await enableLogging(res.Summary.ARN, p.Name, retention, account);
    return { PhysicalResourceId: p.Name + '|' + res.Summary.Id, Data: { Arn: res.Summary.ARN } };
  }
  const [name, id] = event.PhysicalResourceId.split('|');
  if (event.RequestType === 'Update') {
    const cur = await waf.send(new GetWebACLCommand({ Name: name, Id: id, Scope: 'CLOUDFRONT' }));
    await waf.send(new UpdateWebACLCommand({
      Name: name, Id: id, Scope: 'CLOUDFRONT', LockToken: cur.LockToken, DefaultAction: { Allow: {} }, Rules: rules, VisibilityConfig: visibility(name),
    }));
    await enableLogging(cur.WebACL.ARN, name, retention, account);
    return { PhysicalResourceId: event.PhysicalResourceId, Data: { Arn: cur.WebACL.ARN } };
  }
  // Delete (CloudFormation has already detached it from the distribution).
  if (!id) return { PhysicalResourceId: event.PhysicalResourceId };
  const cur = await waf.send(new GetWebACLCommand({ Name: name, Id: id, Scope: 'CLOUDFRONT' })).catch(ignore(['WAFNonexistentItemException']));
  if (!cur) return { PhysicalResourceId: event.PhysicalResourceId };
  await waf.send(new DeleteLoggingConfigurationCommand({ ResourceArn: cur.WebACL.ARN })).catch(ignore(['WAFNonexistentItemException']));
  await waf.send(new DeleteWebACLCommand({ Name: name, Id: id, Scope: 'CLOUDFRONT', LockToken: cur.LockToken }));
  return { PhysicalResourceId: event.PhysicalResourceId };
};
`;

export class CloudFrontWaf extends Construct {
  /** Pass to the distribution's webAclId. */
  readonly webAclArn: string;

  constructor(scope: Construct, id: string, props: CloudFrontWafProps) {
    super(scope, id);
    const account = Stack.of(this).account;

    const fn = new lambda.Function(this, 'Handler', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'index.handler',
      code: lambda.Code.fromInline(HANDLER),
      timeout: Duration.minutes(2),
      description: 'Manages the API web ACL in us-east-1 (CloudFront scope)',
    });
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          'wafv2:CreateWebACL',
          'wafv2:UpdateWebACL',
          'wafv2:GetWebACL',
          'wafv2:DeleteWebACL',
          'wafv2:PutLoggingConfiguration',
          'wafv2:DeleteLoggingConfiguration',
        ],
        resources: [
          `arn:aws:wafv2:us-east-1:${account}:global/webacl/${props.name}/*`,
          `arn:aws:wafv2:us-east-1:${account}:global/managedruleset/*/*`,
          `arn:aws:wafv2:us-east-1:${account}:global/ipset/*/*`,
          `arn:aws:wafv2:us-east-1:${account}:global/regexpatternset/*/*`,
          `arn:aws:wafv2:us-east-1:${account}:global/rulegroup/*/*`,
        ],
      }),
    );
    // WAF logging to CloudWatch Logs: the caller creates the log delivery and its resource policy.
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          'logs:CreateLogGroup',
          'logs:PutRetentionPolicy',
          'logs:CreateLogDelivery',
          'logs:DeleteLogDelivery',
          'logs:PutResourcePolicy',
          'logs:DescribeResourcePolicies',
          'logs:DescribeLogGroups',
        ],
        resources: ['*'],
      }),
    );

    const provider = new cr.Provider(this, 'Provider', { onEventHandler: fn });
    const acl = new CustomResource(this, 'WebAcl', {
      serviceToken: provider.serviceToken,
      resourceType: 'Custom::CloudFrontWebAcl',
      properties: {
        Name: props.name,
        Rules: JSON.stringify(WAF_RULES),
        LogRetentionDays: String(props.logRetentionDays),
      },
    });
    this.webAclArn = acl.getAttString('Arn');
  }
}
