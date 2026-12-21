# Architecture — Chicken-in Jominos

```mermaid
flowchart TD
  A[Developer pushes app change] --> B[Jenkins Pipeline]
  B --> C[ESLint + Vitest]
  C --> D[SonarQube quality gate]
  D --> E[Trivy filesystem scan]
  E --> F[Docker build]
  F --> G[Trivy image scan]
  G --> H[GHCR: immutable commit SHA]
  H --> I[Cosign signature using Jenkins-managed key]
  I --> J[Update separate GitOps repository]
  J --> K[Argo CD detects Git change]
  K --> L[AWS EKS rolling deployment]
  L --> M[ALB Ingress / HTTPS]
  L --> N[Amazon RDS PostgreSQL]
```

The public web/API container is a single deployable workload. PostgreSQL is external (Amazon RDS). The database connection string is provided at runtime by a Kubernetes Secret populated from AWS Secrets Manager through External Secrets Operator (recommended). Argo CD deploys only the declarative manifests in the GitOps repository.
```

## Trust boundaries

- Jenkins has package-write and GitOps-repository-write credentials; it has no Kubernetes credentials.
- Argo CD has cluster reconciliation permissions and read-only access to the GitOps repository.
- The application Pod receives only its database connection secret; it does not need AWS API credentials.
- RDS is private and reachable only from approved EKS workloads.
- GHCR image tags are full commit SHAs; Cosign signing is enabled. Signature verification/admission policy must be configured separately to enforce signatures.
