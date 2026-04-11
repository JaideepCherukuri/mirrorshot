# Deployment Automation

This repo now has split production automation:

- Frontend
  - Trigger: native Vercel Git integration on pushes to `main`
  - Vercel project: `mirrorfast`
  - Linked GitHub repo: `JaideepCherukuri/mirrorshot`
  - Root directory: `frontend`
  - Public URLs:
    - `https://mirrorfast.jaideepch.com`
    - `https://mirrorfast.vercel.app`

- `.github/workflows/deploy-backend.yml`
  - Trigger: pushes to `main` that touch `backend-ts/**`
  - Target: Cloud Run service `mirrorshot-backend`
  - Region: `us-central1`
  - Project: `gen-lang-client-0105190198`

## Required GitHub Secrets

- `GCP_WORKLOAD_IDENTITY_PROVIDER`
- `GCP_SERVICE_ACCOUNT`

## Notes

- The frontend no longer depends on a GitHub Actions workflow. Vercel now deploys directly from the linked GitHub repository.
- The backend workflow performs a source deploy from `backend-ts/`, which matches the currently live Cloud Run deployment path.
- For backend auto-deploys to be effective, the `backend-ts/` source must be committed to GitHub. Untracked local files will not be available to GitHub Actions.
