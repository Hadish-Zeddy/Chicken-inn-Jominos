#!/usr/bin/env bash
set -Eeuo pipefail
# Docker Engine, Compose plugin and Trivy installer for Ubuntu/Debian.
if [[ "${EUID}" -eq 0 ]]; then SUDO=""; else SUDO="sudo"; fi
. /etc/os-release
if [[ "${ID}" != ubuntu && "${ID}" != debian ]]; then
  echo "Ubuntu/Debian only; detected ${ID}" >&2; exit 1
fi
${SUDO} apt-get update
${SUDO} apt-get install -y ca-certificates curl gnupg
${SUDO} install -m 0755 -d /etc/apt/keyrings
curl -fsSL "https://download.docker.com/linux/${ID}/gpg" | ${SUDO} gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
${SUDO} chmod a+r /etc/apt/keyrings/docker.gpg
ARCH="$(dpkg --print-architecture)"
echo "deb [arch=${ARCH} signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/${ID} ${VERSION_CODENAME} stable" | ${SUDO} tee /etc/apt/sources.list.d/docker.list >/dev/null
curl -fsSL https://aquasecurity.github.io/trivy-repo/deb/public.key | ${SUDO} gpg --dearmor --yes -o /etc/apt/keyrings/trivy.gpg
${SUDO} chmod a+r /etc/apt/keyrings/trivy.gpg
echo "deb [signed-by=/etc/apt/keyrings/trivy.gpg] https://aquasecurity.github.io/trivy-repo/deb ${VERSION_CODENAME} main" | ${SUDO} tee /etc/apt/sources.list.d/trivy.list >/dev/null
${SUDO} apt-get update
${SUDO} apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin trivy
${SUDO} systemctl enable --now docker
if [[ -n "${SUDO}" ]]; then
  ${SUDO} usermod -aG docker "${USER}"
  echo "Installed. Log out and back in for Docker group membership."
fi
docker --version
docker compose version
trivy --version
