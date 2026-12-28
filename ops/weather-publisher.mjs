// Cron-only dispatcher. Deploy on Workers Free with HTTP routes disabled.
export default {
  async scheduled(controller, env) {
    if (env.PUBLISH_ENABLED !== 'true') return;
    if (controller.cron !== '7,22,37,52 * * * *') {
      throw new Error('Unexpected weather publisher schedule');
    }
    if (!env.GITHUB_DISPATCH_TOKEN) {
      throw new Error('Weather publisher credential is missing');
    }
    let response;
    try {
      response = await fetch(
        'https://api.github.com/repos/uros-simcic/weather-app/actions/workflows/now.yml/dispatches',
        {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: 'Bearer ' + env.GITHUB_DISPATCH_TOKEN,
            'Content-Type': 'application/json',
            'User-Agent': 'weather-app-publisher',
            'X-GitHub-Api-Version': '2026-03-10',
          },
          body: JSON.stringify({ ref: 'master' }),
        },
      );
    } catch {
      // Do not expose transport errors, headers, or credentials.
      throw new Error('Weather publisher dispatch unavailable');
    }
    if (!response.ok) {
      throw new Error('Weather publisher dispatch returned HTTP ' + response.status);
    }
    // No retry: a timed-out request may already have started a workflow.
  },
};
