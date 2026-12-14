export function GET(_request: Request): Response {
  const e = process.env;
  return Response.json({ sha: e.VERCEL_GIT_COMMIT_SHA, env: e.VERCEL_ENV, deploymentId: e.VERCEL_DEPLOYMENT_ID, appEnv: e.LAB_ENV });
}
