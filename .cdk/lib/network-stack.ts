import { CfnOutput, Stack, StackProps } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Construct } from "constructs";

/** Lesson 1: networking. Stack is an independently deployable CloudFormation unit. */
export class NetworkStack extends Stack {
  public readonly vpc: ec2.Vpc;
  constructor(scope: Construct, id: string, props: StackProps) {
    // scope = parent, id = stable CDK name, props = configuration.
    super(scope, id, props);
    // An L2 construct creates several resources: VPC, subnets, routes and gateways.
    this.vpc = new ec2.Vpc(this, "Vpc", {
      ipAddresses: ec2.IpAddresses.cidr("10.90.0.0/16"),
      maxAzs: 2,
      natGateways: 1, // Lab tradeoff: one NAT incurs cost and is a single AZ dependency.
      subnetConfiguration: [
        { name: "public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        // Functions need outbound HTTPS to AWS APIs and CFN response URLs.
        { name: "functions", subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
        // RDS has no internet route. Clients reach it over private VPC addresses.
        { name: "database", subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });
    new CfnOutput(this, "VpcId", { value: this.vpc.vpcId });
  }
}
