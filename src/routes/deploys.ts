import { Router } from 'express';
import { config } from '../config.js';

const router = Router();

// Mapea el estado de una corrida de GitHub Actions a algo tipo Vercel.
function mapStatus(status: string, conclusion: string | null): string {
  if (['queued', 'requested', 'waiting', 'pending'].includes(status)) return 'queued';
  if (status === 'in_progress') return 'building';
  if (status === 'completed') {
    switch (conclusion) {
      case 'success':
        return 'ready';
      case 'cancelled':
        return 'canceled';
      case 'skipped':
        return 'skipped';
      default:
        return 'failed'; // failure, timed_out, startup_failure, action_required, stale, neutral...
    }
  }
  return status || 'unknown';
}

// Lee el version.json que el deploy publica en el VPS para saber qué commit está LIVE.
async function getLive(): Promise<any | null> {
  if (!config.github.liveUrl) return null;
  try {
    const r = await fetch(config.github.liveUrl, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

// GET /api/deploys  -> lista de deploys (corridas de GitHub Actions de la rama configurada)
router.get('/', async (req, res, next) => {
  try {
    const { token, repo, branch } = config.github;
    if (!token) {
      return res.json({
        configured: false,
        repo,
        branch,
        message: 'Falta GITHUB_TOKEN en el .env de qeb-diff-back',
        live: null,
        deploys: [],
      });
    }

    const per = Math.min(Math.max(Number(req.query.per_page) || 25, 1), 50);
    const url = `https://api.github.com/repos/${repo}/actions/runs?branch=${encodeURIComponent(branch)}&per_page=${per}`;

    const r = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'qeb-diff',
      },
      signal: AbortSignal.timeout(15000),
    });

    if (!r.ok) {
      const body = await r.text();
      return res.status(502).json({ error: `GitHub respondió ${r.status}`, detail: body.slice(0, 300) });
    }

    const data: any = await r.json();
    const live = await getLive();
    const liveSha: string | null = live?.commit ?? null;

    const deploys = (data.workflow_runs ?? []).map((w: any) => {
      const created = new Date(w.created_at).getTime();
      const updated = new Date(w.updated_at).getTime();
      return {
        id: w.id,
        sha: w.head_sha,
        shortSha: String(w.head_sha || '').slice(0, 7),
        message: String(w.head_commit?.message ?? '').split('\n')[0],
        author: w.head_commit?.author?.name ?? w.actor?.login ?? '',
        status: mapStatus(w.status, w.conclusion),
        rawStatus: w.status,
        conclusion: w.conclusion,
        event: w.event,
        runNumber: w.run_number,
        createdAt: w.created_at,
        updatedAt: w.updated_at,
        durationSec: updated > created ? Math.round((updated - created) / 1000) : null,
        url: w.html_url,
        isLive: liveSha ? w.head_sha === liveSha : false,
      };
    });

    res.json({
      configured: true,
      repo,
      branch,
      live: live
        ? { commit: live.commit, commitShort: live.commitShort, deployedAt: live.deployedAt, buildTime: live.buildTime }
        : null,
      deploys,
    });
  } catch (e) {
    next(e);
  }
});

export default router;
