# Chicken-in Jominos DevSecOps Stack

Docker Compose package for Jenkins, SonarQube, Prometheus and Grafana. The host installer adds Docker Engine, Docker Compose and Trivy.

## Install

On Ubuntu 22.04/24.04 or Debian 12:

```bash
chmod +x install-host-tools.sh
./install-host-tools.sh
```

Log out and back in after Docker group membership is added. Docker access is root-equivalent; only grant it to trusted operators.

## Configure secrets and application metrics

Create unique strong passwords in `.env` from `.env.example`. Do not commit secrets.

Generate one shared metrics token and configure it in both Compose projects:

```bash
mkdir -p secrets
openssl rand -hex 32 | tee secrets/app_metrics_token
sudo chown 65534:65534 secrets/app_metrics_token\nsudo chmod 400 secrets/app_metrics_token
```

Set the exact same token as `METRICS_BEARER_TOKEN` in the application environment. For local Compose, from the `application/` directory run `printf "METRICS_BEARER_TOKEN=%s\n" "$(cat ../devsecops/secrets/app_metrics_token)" >> .env`. The application exposes a protected `/metrics` endpoint only when this token is configured. The Prometheus container reads the token file. Do not expose the token in source control, logs, or client-side code.

## Start the tooling

```bash
cp .env.example .env
# Edit .env and set strong unique values.
docker compose config
docker compose up -d --build
docker compose ps
```

The Jenkins image is built with the Prometheus metrics plugin. Jenkins metrics are scraped at `/prometheus/`. The root Jenkinsfile continues to run lint/tests, SonarQube analysis and quality gate, Trivy scans, Docker image build/publish to Docker Hub/signing and GitOps updates.

Jenkins initial password:

```bash
docker exec chicken-jominos-jenkins cat /var/jenkins_home/secrets/initialAdminPassword
```

SonarQube first login is admin/admin; change it immediately. Configure project key `chicken-in-jominos`, Jenkins server name `SonarQube`, scanner tool `SonarScanner`, and webhook `https://YOUR_JENKINS_HOST/sonarqube-webhook/`.

### Configure a blocking SonarQube Quality Gate

In SonarQube, open **Quality Gates** and create a gate named `Chicken-Jominos-Strict`. Add conditions on **new code** so the gate fails when:
- New Bugs is greater than 0.
- New Vulnerabilities is greater than 0.
- New Security Hotspots Reviewed is below 100%.

Assign this gate to the `chicken-in-jominos` project under **Project Settings → Quality Gate** (or make it the global default). The Jenkinsfile waits up to 10 minutes for the analysis result and explicitly calls `error()` unless the returned status is `OK`. This blocks the later Trivy/image build, image push/signing and GitOps deployment stages. Keep the SonarQube webhook configured at `https://YOUR_JENKINS_HOST/sonarqube-webhook/` so Jenkins receives the quality-gate result promptly.


## Start the application

In the application directory, configure its database and set `METRICS_BEARER_TOKEN` to the same value stored in `devsecops/secrets/app_metrics_token`. Then run:

```bash
docker compose up -d --build
```

The tooling stack scrapes the host-published application at `host.docker.internal:3000`. The Prometheus service has a host-gateway mapping for Linux Docker hosts. If the app uses another host port, update the target in `prometheus.yml`.

## Dashboards and targets

- Jenkins: `http://EC2_PUBLIC_IP:8080`
- SonarQube: `http://EC2_PUBLIC_IP:9000`
- Prometheus: `http://EC2_PUBLIC_IP:9090/targets`
- Grafana: `http://EC2_PUBLIC_IP:3001`

Grafana provisions Prometheus and the Chicken-in Jominos dashboard automatically. The dashboard includes API request rate, HTTP latency, host CPU/memory and container CPU/memory. Jenkins metrics are available in Prometheus for building additional CI dashboards.

## Automated secret and dependency scanning

The repository includes a GitHub Actions workflow at `.github/workflows/security-scan.yml`. It runs on pushes and pull requests targeting `main` and can also be started manually.

Security checks include:

- **Gitleaks:** detects accidentally committed API keys, passwords, tokens and other secret patterns across repository history.
- **npm audit:** checks the application's npm dependency tree and fails on high/critical advisories.
- **Dependency Review:** checks dependency changes introduced by pull requests and fails on high-severity findings.
- **Trivy filesystem scan:** checks dependencies, IaC/configuration and secret patterns for HIGH/CRITICAL findings; results are uploaded to GitHub code scanning when available.

The Jenkinsfile runs Gitleaks in a container and performs `npm audit --audit-level=high` before SonarQube and Trivy gates. The existing Trivy stages also scan the application filesystem and built container image.

**Important:** The workflow creates a temporary npm lockfile only if one is absent. For reproducible dependency resolution, generate and commit `application/package-lock.json` using `npm install` from the application directory, then use `npm ci` in CI. Review and remediate findings rather than suppressing them indiscriminately. If a real secret is detected, revoke/rotate it immediately; deleting it from the latest commit does not remove it from Git history.

## Operations and security

```bash
docker compose logs -f jenkins sonarqube prometheus grafana
trivy fs --scanners vuln,misconfig,secret --severity HIGH,CRITICAL .
docker compose down
```

For production, restrict console ports with firewall/security groups, use HTTPS and strong authentication, back up named volumes, and keep images patched. Never expose Jenkins, SonarQube, Prometheus or Grafana publicly without access controls. Jenkins has access to the host Docker socket; use trusted jobs only and prefer isolated ephemeral build agents. The application metrics endpoint requires bearer-token authentication.


### Configure Docker Hub publishing in Jenkins

Create a Docker Hub access token with permission to push to the target repository. In Jenkins, add a **Username with password** credential with ID `dockerhub-push`, using your Docker Hub username and access token (not your account password). Set the Jenkins global or folder environment variable `DOCKERHUB_NAMESPACE` to the lowercase Docker Hub username or organization that owns the image repository. The pipeline publishes `docker.io/DOCKERHUB_NAMESPACE/chicken-in-jominos:<git-commit-sha>` and signs the pushed image digest with Cosign. Ensure the repository exists on Docker Hub and that the credential has write access. Remove the old `ghcr-push` credential and `GHCR_OWNER` configuration after migration.
