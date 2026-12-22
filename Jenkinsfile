pipeline {
  agent { label 'docker-node22' }

  options {
    timestamps()
    disableConcurrentBuilds(abortPrevious: true)
    timeout(time: 45, unit: 'MINUTES')
    buildDiscarder(logRotator(numToKeepStr: '30'))
  }

  environment {
    APP_NAME = 'chicken-in-jominos'
    REGISTRY = 'docker.io'
    // Set DOCKERHUB_NAMESPACE to your lowercase Docker Hub username or organization.
    IMAGE = "docker.io/${DOCKERHUB_NAMESPACE}/chicken-in-jominos"
    GITOPS_REPOSITORY = 'YOUR_GITHUB_OWNER/chicken-in-jominos-gitops'
    GITOPS_BRANCH = 'main'
    GITOPS_DIR = 'gitops'
  }

  stages {
    stage('Checkout') {
      steps {
        checkout scm
        script {
          env.IMAGE_TAG = sh(script: 'git rev-parse HEAD', returnStdout: true).trim()
          if (!env.DOCKERHUB_NAMESPACE?.trim()) {
            error('Set DOCKERHUB_NAMESPACE to your lowercase Docker Hub username or organization in Jenkins configuration.')
          }
          if (env.DOCKERHUB_NAMESPACE != env.DOCKERHUB_NAMESPACE.toLowerCase()) {
            error('DOCKERHUB_NAMESPACE must be lowercase for Docker Hub image naming.')
          }
        }
      }
    }

    stage('Install dependencies') {
      steps {
        dir('application') {
          sh 'npm install'
        }
      }
    }

    stage('Lint and unit tests') {
      steps {
        dir('application') {
          sh 'npm run lint'
          sh 'npm test'
        }
      }
    }

    stage('Secret scan') {
      steps {
        sh '''
          docker run --rm -v "$WORKSPACE:/repo" zricethezav/gitleaks:latest detect \
            --source=/repo --redact --exit-code 1
        '''
      }
    }

    stage('Dependency vulnerability audit') {
      steps {
        dir('application') {
          sh '''
            if [ ! -f package-lock.json ]; then
              npm install --package-lock-only --ignore-scripts
            fi
            npm audit --audit-level=high
          '''
        }
      }
    }

    stage('SonarQube analysis') {
      steps {
        dir('application') {
          withSonarQubeEnv('SonarQube') {
            def scannerHome = tool 'SonarScanner'
            sh """
              \"${scannerHome}/bin/sonar-scanner\" \
                -Dsonar.projectKey=chicken-in-jominos \
                -Dsonar.sources=src \
                -Dsonar.tests=tests \
                -Dsonar.javascript.lcov.reportPaths=coverage/lcov.info
            """
          }
        }
      }
    }

    stage('SonarQube quality gate') {
      steps {
        timeout(time: 10, unit: 'MINUTES') {
          script {
            def qualityGate = waitForQualityGate()
            echo "SonarQube Quality Gate status: ${qualityGate.status}"
            if (qualityGate.status != 'OK') {
              error("SonarQube Quality Gate failed: ${qualityGate.status}. Stopping pipeline before image build, push, signing or deployment.")
            }
          }
        }
      }
    }

    stage('Trivy filesystem scan') {
      steps {
        dir('application') {
          sh 'trivy fs --scanners vuln,misconfig,secret --severity HIGH,CRITICAL --exit-code 1 --ignore-unfixed .'
        }
      }
    }

    stage('Build container') {
      when { branch 'main' }
      steps {
        dir('application') {
          sh 'docker build --pull -t "$IMAGE:$IMAGE_TAG" .'
        }
      }
    }

    stage('Scan container') {
      when { branch 'main' }
      steps {
        sh 'trivy image --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 "$IMAGE:$IMAGE_TAG"'
      }
    }

    stage('Push and sign image') {
      when { branch 'main' }
      steps {
        withCredentials([
          usernamePassword(credentialsId: 'dockerhub-push', usernameVariable: 'DOCKERHUB_USER', passwordVariable: 'DOCKERHUB_TOKEN'),
          file(credentialsId: 'cosign-private-key', variable: 'COSIGN_KEY_FILE'),
          string(credentialsId: 'cosign-key-passphrase', variable: 'COSIGN_PASSWORD')
        ]) {
          sh '''
            set +x
            echo "$DOCKERHUB_TOKEN" | docker login "$REGISTRY" -u "$DOCKERHUB_USER" --password-stdin
            docker push "$IMAGE:$IMAGE_TAG"
            DIGEST=$(docker inspect --format='{{index .RepoDigests 0}}' "$IMAGE:$IMAGE_TAG" | cut -d@ -f2)
            test -n "$DIGEST"
            cosign sign --yes --key "$COSIGN_KEY_FILE" "$IMAGE@$DIGEST"
            docker logout "$REGISTRY"
          '''
        }
      }
    }

    stage('Update GitOps repository') {
      when { branch 'main' }
      steps {
        dir(env.GITOPS_DIR) {
          deleteDir()
        }
        dir(env.GITOPS_DIR) {
          git branch: env.GITOPS_BRANCH,
              credentialsId: 'gitops-write',
              url: "https://github.com/${env.GITOPS_REPOSITORY}.git"
          sh '''
            python3 - <<'PY'
            import os, pathlib, re
            base = pathlib.Path('kubernetes/chicken-in-jominos')
            for name in ('deployment.yaml', 'migration-job.yaml'):
                path = base / name
                data = path.read_text()
                updated, count = re.subn(
                    r'(?m)^(\s*image:\s*)[^\s]+$',
                    lambda m: m.group(1) + f"{os.environ['IMAGE']}:{os.environ['IMAGE_TAG']}",
                    data,
                    count=1,
                )
                if count != 1:
                    raise SystemExit(f'Expected exactly one image field in {name}')
                path.write_text(updated)
            PY
            git config user.name 'Jenkins CI'
            git config user.email 'jenkins-ci@users.noreply.github.com'
            git add kubernetes/chicken-in-jominos/deployment.yaml kubernetes/chicken-in-jominos/migration-job.yaml
            git commit -m "deploy(chicken-in-jominos): ${IMAGE_TAG}" || echo 'No manifest changes'
            git push origin HEAD:${GITOPS_BRANCH}
          '''
        }
      }
    }
  }

  post {
    always {
      sh 'docker image rm "$IMAGE:$IMAGE_TAG" >/dev/null 2>&1 || true'
      cleanWs()
    }
    success {
      echo 'CI passed. For main-branch builds, the image was published/signed and GitOps manifests were updated.'
    }
    failure {
      echo 'Pipeline failed. Review the stage logs; no GitOps update occurs before all security gates pass.'
    }
  }
}
