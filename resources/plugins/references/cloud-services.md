# Cloud services across providers

Equivalence table used by cosmo-cloudarch (and by any skill that names a managed service). Use the
**official product name** from this table in `data.service`, the provider id in
`data.provider`, and the category in `data.category` (rule 21 in `diagram-architecture.md`).

| `data.provider` | Provider | Account boundary | Network | Region id example (Frankfurt unless noted) |
|---|---|---|---|---|
| `aws` | Amazon Web Services | AWS account (AWS Organizations, OU) | VPC | `eu-central-1` |
| `azure` | Microsoft Azure | subscription + resource group (management groups) | Virtual Network (VNet) | `germanywestcentral` |
| `gcp` | Google Cloud | project (folders, organization) | VPC network (global, subnets regional) | `europe-west3` |
| `oci` | Oracle Cloud Infrastructure | tenancy + compartment | Virtual Cloud Network (VCN) | `eu-frankfurt-1` |
| `huawei` | Huawei Cloud | account + enterprise project | Virtual Private Cloud (VPC) | `tr-west-1` (Istanbul) ⚠ |
| `alibaba` | Alibaba Cloud | account (Resource Directory) + resource group | Virtual Private Cloud (VPC) | `eu-central-1` |
| `on-prem` | own data centre / colocation | — | — | — |
| `other` | any other provider (Hetzner, DigitalOcean, Vercel, Cloudflare…): write the provider name in `data.technology` | | | |

**Legend.** ⚠ = name, scope or availability not confirmed for this table: check the provider's
current product page before you write it into a document, and keep the ⚠ (or write
"to be verified") if you cannot. — = no first-party equivalent known; use a partner or
self-managed option and say so. Provider product names change (renames are noted as "formerly");
never invent a name that is not here or on the provider's site.

## Service equivalence

| Capability (`data.category`) | AWS | Microsoft Azure | Google Cloud | Oracle Cloud (OCI) | Huawei Cloud | Alibaba Cloud |
|---|---|---|---|---|---|---|
| Virtual machines (`compute`) | Amazon EC2 | Azure Virtual Machines | Compute Engine | OCI Compute | Elastic Cloud Server (ECS) | Elastic Compute Service (ECS) |
| Managed Kubernetes (`containers`) | Amazon EKS | Azure Kubernetes Service (AKS) | Google Kubernetes Engine (GKE) | OCI Kubernetes Engine (OKE) | Cloud Container Engine (CCE) | Container Service for Kubernetes (ACK) |
| Serverless containers (`containers`) | AWS Fargate (with Amazon ECS/EKS), AWS App Runner | Azure Container Apps | Cloud Run | OCI Container Instances | Cloud Container Instance (CCI) | Elastic Container Instance (ECI), Serverless App Engine (SAE) |
| Container registry (`containers`) | Amazon ECR | Azure Container Registry | Artifact Registry | OCI Container Registry | SoftWare Repository for Container (SWR) | Container Registry (ACR) |
| Functions (`serverless`) | AWS Lambda | Azure Functions | Cloud Run functions (formerly Cloud Functions) | OCI Functions | FunctionGraph | Function Compute |
| Object storage (`storage`) | Amazon S3 | Azure Blob Storage | Cloud Storage | OCI Object Storage | Object Storage Service (OBS) | Object Storage Service (OSS) |
| Block storage (`storage`) | Amazon EBS | Azure Managed Disks | Persistent Disk, Hyperdisk | OCI Block Volume | Elastic Volume Service (EVS) | Elastic Block Storage (cloud disks) |
| File storage (`storage`) | Amazon EFS, Amazon FSx | Azure Files | Filestore | OCI File Storage | Scalable File Service (SFS) | File Storage NAS |
| Relational database (`data`) | Amazon RDS, Amazon Aurora | Azure Database for PostgreSQL / MySQL (flexible server), Azure SQL Database | Cloud SQL, AlloyDB for PostgreSQL, Spanner | OCI Database with PostgreSQL, MySQL HeatWave, Autonomous Database | RDS for MySQL / PostgreSQL / SQL Server, GaussDB | ApsaraDB RDS, PolarDB |
| NoSQL / document (`data`) | Amazon DynamoDB, Amazon DocumentDB | Azure Cosmos DB | Firestore, Bigtable | Oracle NoSQL Database Cloud Service | Document Database Service (DDS), GeminiDB ⚠ | Tablestore, ApsaraDB for MongoDB |
| Cache (`data`) | Amazon ElastiCache, Amazon MemoryDB | Azure Cache for Redis, Azure Managed Redis | Memorystore | OCI Cache | Distributed Cache Service (DCS) | Tair (Redis OSS-compatible, formerly ApsaraDB for Redis) ⚠ |
| Message queue (`integration`) | Amazon SQS, Amazon MQ | Azure Service Bus, Azure Queue Storage | Pub/Sub, Cloud Tasks | OCI Queue | Distributed Message Service (DMS) for RabbitMQ / RocketMQ | ApsaraMQ for RocketMQ / RabbitMQ, Simple Message Queue (formerly MNS) ⚠ |
| Pub/sub, streaming (`integration`) | Amazon SNS, Amazon Kinesis Data Streams, Amazon MSK | Azure Event Hubs | Pub/Sub, Google Cloud Managed Service for Apache Kafka | OCI Streaming | DMS for Kafka | ApsaraMQ for Kafka |
| Event bus (`integration`) | Amazon EventBridge | Azure Event Grid | Eventarc | OCI Events | EventGrid (EG) ⚠ | EventBridge |
| Workflow / orchestration (`integration`) | AWS Step Functions | Azure Logic Apps, Durable Functions | Workflows | OCI Process Automation ⚠ | FunctionGraph workflows ⚠ | CloudFlow (formerly Serverless Workflow) ⚠ |
| API gateway (`network`) | Amazon API Gateway | Azure API Management | API Gateway, Apigee | OCI API Gateway | API Gateway (APIG) | API Gateway |
| CDN (`edge`) | Amazon CloudFront | Azure Front Door | Cloud CDN (Media CDN for streaming) | — (partner CDN) ⚠ | Content Delivery Network (CDN) | Alibaba Cloud CDN, Edge Security Acceleration (ESA) ⚠ |
| DNS (`network`) | Amazon Route 53 | Azure DNS | Cloud DNS | OCI DNS | Domain Name Service (DNS) | Alibaba Cloud DNS |
| Load balancer (`network`) | Elastic Load Balancing (ALB, NLB) | Azure Load Balancer (L4), Azure Application Gateway (L7) | Cloud Load Balancing | OCI Load Balancer, OCI Network Load Balancer | Elastic Load Balance (ELB) | Server Load Balancer (ALB, NLB, CLB) |
| NAT / egress (`network`) | NAT gateway | Azure NAT Gateway | Cloud NAT | OCI NAT Gateway | NAT Gateway | NAT Gateway |
| Private service access (`network`) | AWS PrivateLink (VPC endpoints) | Azure Private Link (private endpoints) | Private Service Connect | OCI Service Gateway, private endpoints | VPC Endpoint (VPCEP) | PrivateLink |
| Hybrid connectivity (`network`) | AWS Direct Connect, AWS Site-to-Site VPN | Azure ExpressRoute, Azure VPN Gateway | Cloud Interconnect, Cloud VPN | OCI FastConnect, OCI Site-to-Site VPN | Direct Connect, Virtual Private Network (VPN) | Express Connect, VPN Gateway |
| WAF (`security`) | AWS WAF | Azure Web Application Firewall | Google Cloud Armor | OCI Web Application Firewall | Web Application Firewall (WAF) | Web Application Firewall (WAF) |
| DDoS protection (`security`) | AWS Shield | Azure DDoS Protection | Google Cloud Armor | built-in DDoS protection ⚠ | Anti-DDoS | Anti-DDoS |
| Secrets (`security`) | AWS Secrets Manager | Azure Key Vault (secrets) | Secret Manager | OCI Vault (secrets) | Cloud Secret Management Service (CSMS, part of DEW) | KMS secrets (Secrets Manager) ⚠ |
| Key management / HSM (`security`) | AWS KMS, AWS CloudHSM | Azure Key Vault, Azure Key Vault Managed HSM | Cloud KMS, Cloud HSM | OCI Vault (keys, HSM) | Data Encryption Workshop (DEW: KMS, Dedicated HSM) | Key Management Service (KMS) |
| Workforce identity / IAM (`identity`) | AWS IAM, AWS IAM Identity Center | Microsoft Entra ID, Azure RBAC | Cloud IAM, Cloud Identity | OCI IAM (identity domains) | Identity and Access Management (IAM) | Resource Access Management (RAM), IDaaS ⚠ |
| Workload identity (`identity`) | IAM roles (instance profiles, IRSA / EKS Pod Identity) | Managed identities, workload identity federation | Service accounts, Workload Identity Federation | Instance / resource principals | IAM agencies ⚠ | RAM roles (RRSA for ACK) ⚠ |
| Customer identity (`identity`) | Amazon Cognito | Microsoft Entra External ID | Identity Platform | OCI IAM identity domains | — ⚠ | IDaaS ⚠ |
| Metrics / monitoring (`observability`) | Amazon CloudWatch | Azure Monitor (Application Insights) | Cloud Monitoring | OCI Monitoring, OCI Application Performance Monitoring | Cloud Eye, Application Performance Management (APM) | CloudMonitor, Application Real-Time Monitoring Service (ARMS) |
| Logs (`observability`) | Amazon CloudWatch Logs | Azure Monitor Logs (Log Analytics) | Cloud Logging | OCI Logging | Log Tank Service (LTS) | Simple Log Service (SLS) |
| Audit trail (`security`) | AWS CloudTrail | Azure Monitor activity log | Cloud Audit Logs | OCI Audit | Cloud Trace Service (CTS) | ActionTrail |
| Posture / threat detection (`security`) | AWS Security Hub, Amazon GuardDuty | Microsoft Defender for Cloud | Security Command Center | Cloud Guard | SecMaster ⚠ | Security Center ⚠ |
| Data warehouse (`analytics`) | Amazon Redshift | Microsoft Fabric, Azure Synapse Analytics | BigQuery | Autonomous Data Warehouse | Data Warehouse Service (GaussDB(DWS)) | AnalyticDB, MaxCompute |
| AI / ML platform (`ai-ml`) | Amazon SageMaker AI, Amazon Bedrock | Azure Machine Learning, Azure AI Foundry (Azure OpenAI) | Vertex AI | OCI Data Science, OCI Generative AI | ModelArts | Platform for AI (PAI), Model Studio |
| Native IaC (`management`) | AWS CloudFormation, AWS CDK | Azure Resource Manager templates, Bicep | Infrastructure Manager (Terraform) | OCI Resource Manager (Terraform) | Resource Formation Service (RFS) ⚠ | Resource Orchestration Service (ROS) |
| Terraform / OpenTofu provider | `hashicorp/aws` | `hashicorp/azurerm` (+ `azure/azapi`) | `hashicorp/google` | `oracle/oci` | `huaweicloud/huaweicloud` | `aliyun/alicloud` |
| Pricing calculator | AWS Pricing Calculator | Azure pricing calculator | Google Cloud Pricing Calculator | OCI Cost Estimator | Huawei Cloud Price Calculator | Alibaba Cloud Pricing Calculator |
| Cost management | AWS Cost Explorer, AWS Budgets | Microsoft Cost Management | Cloud Billing reports, budgets | OCI Cost Analysis, budgets | Cost Center ⚠ | Expenses and Costs ⚠ |
| Architecture framework | AWS Well-Architected Framework (6 pillars) | Azure Well-Architected Framework (5 pillars) | Google Cloud Well-Architected Framework (formerly Architecture Framework) | OCI best practices framework (OCI Architecture Center) | Huawei Cloud Well-Architected Framework ⚠ | Alibaba Cloud Well-Architected Framework ⚠ |

Categories (`data.category`): `compute`, `containers`, `serverless`, `storage`, `data`,
`integration`, `network`, `edge`, `security`, `identity`, `observability`, `analytics`, `ai-ml`,
`management`.

## IaC resource types → services (reverse extraction)

Read resource **types and names** only; never copy values of secrets, keys, passwords or
connection strings into a diagram or document. Never read `*.tfstate` content beyond resource
types/addresses (state files hold secrets in plain text).

| Source | How to recognise it | Provider / service from |
|---|---|---|
| Terraform / OpenTofu | `*.tf`, `*.tofu`, `.terraform.lock.hcl`; `provider "<name>"` and `required_providers` | resource prefix: `aws_*`, `azurerm_*` / `azapi_resource`, `google_*`, `oci_*`, `huaweicloud_*`, `alicloud_*`; modules from the registry (`terraform-aws-modules/vpc/aws`) |
| AWS CloudFormation / SAM | `AWSTemplateFormatVersion`, `Resources:` with `Type: AWS::…`, `Transform: AWS::Serverless-2016-10-31` | `AWS::Lambda::Function` → AWS Lambda, `AWS::RDS::DBInstance` → Amazon RDS … |
| AWS CDK | `cdk.json`, `aws-cdk-lib` imports; synthesised `cdk.out/*.template.json` | constructs (`new ecs.FargateService`, `new rds.DatabaseInstance`) or the synthesised template |
| Bicep / ARM | `*.bicep`, `*.bicepparam`; JSON with `deploymentTemplate.json#` schema; `azure.yaml` (azd) | `Microsoft.<Namespace>/<type>`: `Microsoft.Web/sites` → App Service / Functions, `Microsoft.ContainerService/managedClusters` → AKS, `Microsoft.App/containerApps` → Container Apps |
| Pulumi | `Pulumi.yaml`, `Pulumi.<stack>.yaml` | package (`@pulumi/aws`, `pulumi_azure_native`, `@pulumi/gcp`, `pulumi_oci`, `pulumi_alicloud`) and resource class |
| Kubernetes / Helm / Kustomize | `kind: Deployment/StatefulSet/Service/Ingress`, `Chart.yaml`, `values.yaml`, `kustomization.yaml` | workloads become services inside the managed-Kubernetes node; annotations name the cloud LB (`service.beta.kubernetes.io/aws-load-balancer-type`, `kubernetes.io/ingress.class: alb`, `cloud.google.com/neg`) |
| Alibaba ROS | `ROSTemplateFormatVersion`, `Type: ALIYUN::…` | `ALIYUN::ECS::Instance` → ECS, `ALIYUN::RDS::DBInstance` → ApsaraDB RDS |
| Other | `serverless.yml`, `app.yaml` (App Engine), `cloudbuild.yaml`, `fly.toml`, `vercel.json`, `docker-compose*.yml` | provider and services named there |

Examples of the mapping (one per provider): `aws_ecs_service` + `aws_ecs_cluster` → Amazon ECS
(Fargate when `launch_type = "FARGATE"`); `azurerm_kubernetes_cluster` → AKS;
`google_cloud_run_v2_service` → Cloud Run; `oci_containerengine_cluster` → OKE;
`huaweicloud_cce_cluster` → CCE; `alicloud_cs_managed_kubernetes` → ACK. Network frames come
from `aws_vpc`/`aws_subnet`, `azurerm_virtual_network`/`azurerm_subnet`,
`google_compute_network`/`google_compute_subnetwork`, `oci_core_vcn`/`oci_core_subnet`,
`huaweicloud_vpc`/`huaweicloud_vpc_subnet`, `alicloud_vpc`/`alicloud_vswitch`.

## Regions and data residency (KVKK / GDPR)

- Pick the region from where the users and the data must be, then latency, then service
  availability (not every service exists in every region: check the provider's
  "products by region" page) and price.
- KVKK md. 9 (as amended by Law 7499, in force 1 June 2024): personal data may go abroad on an
  adequacy decision, appropriate safeguards (e.g. the Board's standard contract, which must be
  notified to the Authority within five business days of signing) or the listed occasional
  exceptions. A region outside the users' country is a cross-border transfer: record the legal basis in
  `docs/cloud-architecture.md` and in `docs/standards.md` when cosmo-standards owns it.
- GDPR chapter V applies to transfers out of the EEA; an EU region of a non-EU provider still
  needs a transfer assessment for support/admin access.
- A Türkiye region exists at Huawei Cloud (Istanbul) ⚠; for the other providers check the
  current region list rather than assuming one.
