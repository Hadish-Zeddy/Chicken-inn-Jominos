# Chicken-inn — DevSecOps + GitOps food-ordering platform

A React + Node.js food-ordering starter using Jenkins for CI/CD, SonarQube for SAST and Trivy for container image scanning:

- Application repository: frontend, API, tests, Dockerfile, SonarQube and a root-level Jenkinsfile.
- GitOps repository: Kubernetes manifests and Argo CD Application.
- Jenkins tests and scans source, builds and scans an immutable container, pushes it to GHCR, signs it with Cosign, then updates the image references in the GitOps repository.
- Argo CD watches GitOps and reconciles the EKS cluster. CI never needs Kubernetes credentials.

## Included functionality

- Responsive Chicken-in Jominos menu with Chicken, Pizza, Sides and Drinks categories.
- Shopping basket, quantity controls and KES totals.
- Delivery details and cash-on-delivery order submission.
- Express API with menu endpoint, order validation, rate limiting, health checks and parameterized PostgreSQL queries.
- PostgreSQL schema for orders and order items.
- Docker multi-stage build, non-root runtime and health check.
- SonarQube analysis/quality gate and Trivy filesystem + image vulnerability scans.
- Lowercase GHCR image reference, SHA image tag, Cosign signing and GitOps manifest update.
- EKS Deployment, ClusterIP Service, ALB Ingress, HPA, PDB and Argo CD Application.

> Scope: this is an MVP foundation with starter admin/courier portals, customer authentication APIs, inventory administration, M-Pesa Daraja integration scaffolding, notification outbox adapters and an Argo CD migration hook. Some business workflows still require end-to-end integration and provider/staging verification before real customer orders or payments.

## 1. Create the two GitHub repositories

Create:

1. `chicken-in-jominos` — application repository.
2. `chicken-in-jominos-gitops` — separate GitOps repository.

Copy the contents of `application/` to the first repository root and `gitops/` to the second repository root. Use `main` as the default branch in both.

## 2. Application configuration

### Jenkins prerequisites

Install Jenkins LTS with Pipeline, Git, GitHub Branch Source, Credentials Binding, NodeJS, SonarQube Scanner and Workspace Cleanup plugins. Configure a multibranch Pipeline (or Pipeline-from-SCM job) pointing to the application repository and set the script path to `Jenkinsfile`. Configure a GitHub webhook to trigger builds on pushes and pull requests. Create an agent with the label `docker-node22`; it must have Node.js 22/npm, Docker Engine with permission to build and push images, Trivy, Cosign and Python 3 installed. Use a dedicated, isolated agent; do not expose a privileged Docker socket to untrusted pull-request jobs.

Configure these Jenkins global/folder environment variables (or equivalent job parameters):

| Variable | Example / purpose |
|---|---|
| `GHCR_OWNER` | Lowercase GitHub owner or organization, e.g. `your-github-owner` |

Create these Jenkins credentials with the exact IDs below. Generate a Cosign key pair on a trusted workstation with `cosign generate-key-pair`, then store `cosign.key` as the `cosign-private-key` secret file and its passphrase as `cosign-key-passphrase`. Keep the public key in your deployment/security policy repository; never commit the private key.

| Secret | Purpose |
|---|---|
| `ghcr-push` | Username/password credential: GitHub username + fine-grained PAT with `write:packages` for GHCR |
| `gitops-write` | Username/password credential: GitHub username + fine-grained PAT with Contents read/write on the GitOps repository only |
| `cosign-private-key` | Secret file containing the Cosign private key |
| `cosign-key-passphrase` | Secret text containing the Cosign private-key passphrase |

In Jenkins, configure a SonarQube server named `SonarQube` under **Manage Jenkins → System**, and configure a SonarQube Scanner installation named `SonarScanner` under **Manage Jenkins → Tools**. Configure the SonarQube webhook to `https://JENKINS_URL/sonarqube-webhook/` so the quality-gate wait can complete. Set `GITOPS_REPOSITORY` and `GITOPS_BRANCH` in the Jenkinsfile to your GitOps repository and branch. Keep all tokens in Jenkins Credentials, not in the Jenkinsfile or repository.

### SonarQube

Create a project with key `chicken-in-jominos` and generate a project analysis token. The Jenkinsfile runs the scan and waits for the quality gate. Configure the quality gate to suit your organization's coverage, reliability and security standards. The Jenkins agent must be able to reach the SonarQube instance.

### GHCR naming and casing

The Jenkinsfile builds `ghcr.io/<GHCR_OWNER>/chicken-in-jominos`, where `GHCR_OWNER` must be lowercase. Images are tagged with the full Git commit SHA; avoid deploying mutable `latest` tags.

Set the GHCR package visibility to **public** if you want EKS to pull without registry credentials. If private, create a Kubernetes `imagePullSecret` using a narrowly scoped read-only GHCR token and add `imagePullSecrets` to the Deployment pod spec. Never commit that token to Git.

## 3. Run locally

Requirements: Node.js 22+, npm, Docker Compose.

```bash
cd application
cp .env.example .env
npm install
npm run lint
npm test
npm run build
```

Start the local database and application:

```bash
docker compose up --build
```

Open `http://localhost:3000`. The Compose database is for local development only. The schema is loaded from `db-schema.sql` on first database initialization.

For a local non-container app process, start PostgreSQL separately, apply the schema and run `npm run dev` for Vite. The Express API runs with `npm start`; for local combined serving, run `npm run build && npm start`.

## 4. Provision production PostgreSQL

Use Amazon RDS for PostgreSQL in private subnets, not a database Pod in EKS. Recommended baseline:

- Multi-AZ for production, automated backups and point-in-time recovery.
- Encryption at rest with AWS KMS.
- TLS in transit; require SSL and validate the RDS CA certificate.
- Security group allows PostgreSQL only from the EKS application security group / approved node or Pod security group.
- Dedicated database and least-privilege application user; no schema-owner or superuser credentials at runtime.
- Store the connection string in AWS Secrets Manager.

Apply `application/db-schema.sql` to the RDS database through a controlled migration step before the first deployment. Example (run from a secured admin environment):

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db-schema.sql
```

Do not put the real connection string in GitHub variables, Git, or a plain Kubernetes Secret manifest. The Deployment expects a Secret named `chicken-in-jominos-db` with key `DATABASE_URL`.

### Create the Kubernetes database Secret

Preferred: install External Secrets Operator, configure a `ClusterSecretStore` named `aws-secrets-manager` with IRSA / EKS Pod Identity access to the one Secrets Manager secret, and adapt/apply `gitops/kubernetes/chicken-in-jominos/external-secret.example.yaml` (it is an example and is not included in the default Kustomize resources). Store the database URI in Secrets Manager at `chicken-in-jominos/production/database` under property `DATABASE_URL`.

For a controlled initial test only, you can create the Secret out-of-band:

```bash
kubectl create namespace chicken-in-jominos
kubectl -n chicken-in-jominos create secret generic chicken-in-jominos-db \
  --from-literal=DATABASE_URL='postgresql://USER:PASSWORD@RDS_ENDPOINT:5432/DBNAME?sslmode=require'
```

Do not save this command with real credentials in shell history or shared logs. Ensure the Node PostgreSQL driver validates the RDS CA according to your organization's TLS policy; mount/provide the current AWS RDS CA bundle where required. `DB_SSL=true` is set in the Deployment.

## 5. Provision AWS EKS and ingress

1. Create an EKS cluster and managed node group (or an approved Fargate/compute profile) in private subnets.
2. Configure IAM roles using EKS Pod Identity or IRSA; do not place AWS access keys in Pods.
3. Install the AWS Load Balancer Controller with its least-privilege IAM role.
4. Request/import an ACM certificate in the same AWS Region as the ALB.
5. Update `gitops/kubernetes/chicken-in-jominos/ingress.yaml`: replace the certificate ARN and `order.example.com` with your values.
6. Ensure cluster DNS resolves the hostname to the ALB after it is provisioned.
7. Install Metrics Server for HPA metrics if it is not already available.
8. Ensure nodes can pull the GHCR image (public package or configured imagePullSecret).

The example Ingress is internet-facing. For internal-only ordering, change the ALB scheme to `internal` and configure private DNS/network access.

## 6. Configure the GitOps repository and Argo CD

Update `gitops/argocd-application.yaml` with the real GitOps repository URL and branch. Install Argo CD into the `argocd` namespace. For a public GitOps repository, apply:

```bash
kubectl apply -n argocd -f argocd-application.yaml
```

For a private repository, add it to Argo CD using a read-only repository credential via `argocd repo add` or a repository Secret. `gitops/argocd/repository-secret.example.yaml` is a template only: do not commit a real token. Prefer a credential template or external secret manager.

Argo CD is configured for automated sync, self-heal and prune. Review resource ownership and pruning policy before production. Argo CD must be able to read the GitOps repository; Jenkins needs write access to it.

## 7. Trigger the Jenkins pipeline

Commit the root-level `Jenkinsfile` with the application and GitOps directories in the application repository. Configure the Jenkins job as a multibranch Pipeline using that Jenkinsfile, then push a change or run the job manually.

```bash
git add .
git commit -m "feat: deliver Chicken-in Jominos through Jenkins"
git push origin main
```

Pipeline stages:

1. Checkout source and derive the immutable full commit-SHA image tag.
2. Install Node dependencies, run ESLint and Vitest.
3. Run SonarQube analysis and wait for the quality gate.
4. Run Trivy filesystem scan (HIGH/CRITICAL findings fail the job).
5. On `main` only, build the Docker image and run Trivy image scan.
6. Push `ghcr.io/<lowercase-owner>/chicken-in-jominos:<commit-sha>` and sign its digest using the Cosign key stored in Jenkins Credentials.
7. Update both `deployment.yaml` and `migration-job.yaml` in the GitOps repository.
8. Argo CD detects the GitOps commit and reconciles EKS.

Pull-request/feature-branch builds run the test and source-security stages only; they do not publish images or update GitOps. The Jenkinsfile does not require Kubernetes credentials.

## 8. Verify the rollout

```bash
kubectl -n chicken-in-jominos get deploy,pods,svc,ingress,hpa,pdb
kubectl -n chicken-in-jominos rollout status deployment/chicken-in-jominos
kubectl -n chicken-in-jominos get deployment chicken-in-jominos \
  -o jsonpath='{.spec.template.spec.containers[0].image}{"\\n"}'
```

Check Argo CD application status:

```bash
argocd app get chicken-in-jominos
argocd app wait chicken-in-jominos --health --sync
```

Test public health and menu endpoints:

```bash
curl -fsS https://order.example.com/api/health/live
curl -fsS https://order.example.com/api/menu
```

Submit a small test order using the UI. Confirm that one row appears in `orders` and its lines appear in `order_items`. Delete test customer data according to your retention policy.

## 9. Production hardening checklist

- [ ] Pin Jenkins agent tool versions and automate dependency updates.
- [ ] Add lockfile (`package-lock.json`) and use `npm ci` in CI and Docker build; commit the generated lockfile after validating dependencies.
- [ ] Add API integration tests for invalid input, unavailable products, DB failures, duplicate submissions and order persistence.
- [ ] Add authentication and authorization for customer accounts and staff/admin order management.
- [ ] Add idempotency keys to prevent duplicate orders on retry and a durable order-status/event workflow.
- [ ] Integrate a PCI-compliant payment provider through hosted/tokenized checkout; never store card data in this app.
- [ ] Move menu/pricing/availability into a database or managed catalog service and enforce server-side pricing (already done for current static menu).
- [ ] Add database migrations, backup/restore drills, retention and privacy controls for customer addresses/phone numbers.
- [ ] Add structured logs, metrics, tracing, alerting and operational dashboards.
- [ ] Configure WAF, TLS, DNS, rate limits, bot protection, network policies and secrets rotation.
- [ ] Restrict Jenkins build permissions, isolate agents, protect the `main` branch and require approval for production changes.
- [ ] Verify Cosign signatures and provenance at admission/deployment time (signing alone does not enforce verification).
- [ ] Perform SAST/DAST, dependency review, threat modeling, load testing and disaster-recovery testing.

## Repository layout

```text
chicken-in-jominos/
├── Jenkinsfile
├── application/
│   ├── src/App.jsx
│   ├── src/server.js
│   ├── src/style.css
│   ├── tests/
│   ├── Dockerfile
│   ├── db-schema.sql
│   ├── sonar-project.properties
│   └── docker-compose.yml
└── gitops/
    ├── argocd-application.yaml
    ├── argocd/repository-secret.example.yaml
    └── kubernetes/chicken-in-jominos/
        ├── deployment.yaml
        ├── service.yaml
        ├── ingress.yaml
        ├── hpa.yaml
        ├── pdb.yaml
        └── kustomization.yaml
```


## Platform modules added (v1.1)

### Admin portal and customer authentication
- Admin portal: `/admin.html`; courier portal: `/courier.html`.
- Customer registration: `POST /api/auth/register`; login: `POST /api/auth/login`; profile: `GET /api/auth/me`.
- JWT bearer tokens are signed with `JWT_SECRET`; roles are `customer`, `admin`, and `courier`. Passwords use bcrypt.
- Create the first administrator using `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `npm run seed:admin` after migrations. Provision courier accounts through a controlled admin/operator process; do not allow public role selection.

### Stock management and courier operations
- Admin inventory endpoints: `GET /api/admin/inventory`, `PUT /api/admin/inventory/:menuItemId`.
- Admin order management: `GET /api/admin/orders`, `PATCH /api/admin/orders/:id/status`, `POST /api/admin/orders/:id/assign-courier`.
- Courier workflow: `GET /api/courier/jobs`, `PATCH /api/courier/jobs/:id/status` (`picked_up`, `en_route`, `delivered`).
- Before accepting production orders, connect order creation to inventory reservations/decrements in a single database transaction and add idempotency keys. The current inventory endpoints provide stock administration, not yet a complete reservation ledger.

### Online payments and notifications
- Daraja STK Push endpoint: `POST /api/payments/daraja/stk-push`; callback: `POST /api/payments/daraja/callback`. Configure sandbox first, then production credentials and a publicly reachable HTTPS callback. Never trust the browser's payment success state; reconcile provider callbacks and payment events server-side.
- Notification outbox table supports SMS/email work. Configure Africa's Talking (`AT_API_KEY`, `AT_USERNAME`, optional `AT_SENDER_ID`) and Resend (`RESEND_API_KEY`, `EMAIL_FROM`). The protected worker endpoint is `POST /api/internal/notifications/process` and requires `NOTIFICATION_WORKER_TOKEN`. Schedule a worker/cron to call it; for high volume use a dedicated queue consumer.

### Automated database migrations
- SQL migrations live in `application/migrations` and are tracked in `schema_migrations`.
- Argo CD runs `migration-job.yaml` as a Sync hook at wave -1 before the application rollout. It uses the same immutable image tag and the `chicken-in-jominos-secrets` Kubernetes secret. Ensure that secret contains `DATABASE_URL` and `DB_SSL`.
- Migration jobs must be backward-compatible (expand/contract) to support rolling deployments and rollback. Take database backups and test restore before production migrations.

### Required production secrets
`DATABASE_URL`, `DB_SSL`, `JWT_SECRET`, `DARAJA_CONSUMER_KEY`, `DARAJA_CONSUMER_SECRET`, `DARAJA_SHORTCODE`, `DARAJA_PASSKEY`, `DARAJA_CALLBACK_URL`, `AT_API_KEY`, `AT_USERNAME`, `AT_SENDER_ID`, `RESEND_API_KEY`, `EMAIL_FROM`, and `NOTIFICATION_WORKER_TOKEN`. Store these in AWS Secrets Manager and sync with External Secrets Operator; do not commit secret values.

### Security and readiness caveats
The new endpoints and portals are a starter implementation requiring integration tests, provider sandbox verification, CSRF/origin policy review, admin/courier account provisioning, notification worker scheduling, payment callback signature/source validation, rate limiting on authentication, audit logging, and inventory reservation transactions before real-money production use. The migration hook is configured but must be verified in a staging EKS cluster.

BON APPETITE 🍔🍗🍕🍷🍽️
