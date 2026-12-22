# Chicken-in Jominos DevSecOps Stack

Docker Compose package for Jenkins, SonarQube, Prometheus and Grafana. The host installer adds Docker Engine, Docker Compose and Trivy.

## Services

| Tool | URL | Role |
|---|---|---|
| Jenkins | http://localhost:8080 | CI/CD |
| SonarQube | http://localhost:9000 | Static analysis and quality gates |
| Prometheus | http://localhost:9090 | Metrics |
| Grafana | http://localhost:3001 | Dashboards |
| Node Exporter / cAdvisor | Internal | Host and container metrics |
| Docker / Trivy | Host CLI | Container builds and security scans |

## Install host dependencies

Supported on Ubuntu 22.04/24.04 and Debian 12:

```bash
chmod +x devsecops/install-host-tools.sh
./devsecops/install-host-tools.sh
```

Log out and back in after Docker group membership is added. Docker access is root-equivalent; only grant it to trusted operators.

## Configure and start

```bash
cd devsecops
cp .env.example .env
```

Edit `.env` and replace both sample passwords with unique, strong values. Never commit `.env`.

```bash
docker compose config
docker compose pull
docker compose up -d
docker compose ps
```

Jenkins initial password:

```bash
docker exec chicken-jominos-jenkins cat /var/jenkins_home/secrets/initialAdminPassword
```

Complete Jenkins setup and install Pipeline, Git, GitHub Branch Source, Credentials Binding, NodeJS, SonarQube Scanner and Workspace Cleanup plugins.

SonarQube first login is admin/admin; change it immediately. Create project key `chicken-in-jominos`, create an analysis token, configure Jenkins server name `SonarQube`, scanner tool `SonarScanner`, and SonarQube webhook `https://YOUR_JENKINS_HOST/sonarqube-webhook/`.

Grafana uses credentials from `.env`. Prometheus is preconfigured as the default Grafana data source.

## Connect the existing Jenkinsfile

The repository's root `Jenkinsfile` expects a trusted agent labelled `docker-node22` with Node.js 22/npm, Docker CLI/daemon access, Trivy, Cosign, Python 3 and Git. Register a dedicated agent with that exact label. Configure the Jenkins credentials and variables described in the root README.

The Jenkins container mounts the host Docker socket to support image builds. This grants powerful host access to jobs running on the controller. Restrict access to trusted administrators and trusted branches; never run untrusted pull-request code on this controller. For stronger isolation, move builds to dedicated ephemeral agents.

## Monitoring

Prometheus scrapes itself, Node Exporter and cAdvisor. Check http://localhost:9090/targets. Grafana is available at http://localhost:3001. The application does not currently expose a Prometheus metrics endpoint; add application instrumentation before enabling an app scrape target.

## Operations

```bash
docker compose logs -f jenkins sonarqube prometheus grafana
trivy fs --scanners vuln,misconfig,secret --severity HIGH,CRITICAL .
docker compose down
```

To delete all persisted data (destructive):

```bash
docker compose down -v
```

For production, use a dedicated tooling VM, restrict console ports with firewall/security groups, use HTTPS and strong authentication, back up named volumes, and keep images patched. Do not expose Jenkins, SonarQube, Prometheus or Grafana publicly without access controls. This stack is separate from the application/EKS runtime.
