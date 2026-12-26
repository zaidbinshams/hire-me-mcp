import type { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'
import { requestReview, TONES, type Review, type ReviewRequest } from '../clients/github-review.js'
import type { ApiClient } from '../lib/api-client.js'
import { AppError, toErrorResult } from '../lib/errors.js'
import type { Logger } from '../lib/logger.js'
import type { PendingCalls } from '../lib/pending-calls.js'

export interface ReviewToolDeps {
  reviewClient: ApiClient
  pendingReviews: PendingCalls<Review>
  /** The website's address, for share links. */
  reviewSiteUrl: string
  logger: Logger
}

const inputSchema = z.object({
  username: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe('A GitHub username such as "octocat", or a github.com profile URL. Not an organization.'),
  tone: z
    .enum(TONES)
    .default('honest')
    .describe(
      'gentle: encouraging. honest: direct and balanced. savage: a humorous roast, only if the user wants one. ' +
        'recruiter: how a hiring recruiter would see it.',
    ),
  refresh: z
    .boolean()
    .default(false)
    .describe(
      'Leave false to reuse a review from the last 24 hours. Set true only if the user asks for a new one, ' +
        'for example after improving their profile. New reviews are limited to 10 per hour.',
    ),
})

const score = z.number().nullable().describe('0 to 100, or null if unknown')

const outputSchema = z.object({
  username: z.string(),
  tone: z.enum(TONES),
  overall_score: score,
  category_scores: z.array(z.object({ category: z.string(), score })),
  first_impressions: z.array(z.string()).describe('What a recruiter notices first'),
  comments: z.array(z.string()).describe('The review itself, in the chosen tone'),
  top_fixes: z
    .array(
      z.object({
        title: z.string(),
        why: z.string(),
        how: z.string(),
        effort: z.enum(['quick', 'medium', 'large']),
        repo: z.string().nullable().describe('null when it is about the whole profile'),
      }),
    )
    .describe('Most important first'),
  repo_feedback: z.array(z.object({ repo: z.string(), feedback: z.string() })),
  reviewed_at: z.string(),
  from_cache: z.boolean().describe('true if this is a saved review from the last 24 hours'),
  share_url: z.string().nullable().describe('Public page with the full review and its evidence'),
})

export function registerReviewGithubProfile(server: McpServer, deps: ReviewToolDeps): void {
  server.registerTool(
    'review_github_profile',
    {
      title: 'Review a GitHub profile',
      description:
        "Reviews a person's public GitHub profile the way a recruiter would. Returns scores, the most " +
        'important fixes and feedback on individual repositories. Use it when the user wants feedback on a ' +
        'GitHub profile or wants to improve one. It reads public data only. Each new review is saved on a ' +
        'public page (share_url). It can take a minute. If it says the review is still being written, call ' +
        'it again with the same arguments to collect it.',
      inputSchema,
      outputSchema,
      annotations: {
        // Not read-only: a new review is saved on a public page and uses the app's AI quota.
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (request) => {
      try {
        const review = await getReview(deps, request)
        const summary = summarize(review, deps.reviewSiteUrl)
        // The same data twice: clients that do not read structured results use the text.
        return { structuredContent: summary, content: [{ type: 'text', text: JSON.stringify(summary) }] }
      } catch (error) {
        return toErrorResult(error, deps.logger)
      }
    },
  )
}

async function getReview(deps: ReviewToolDeps, request: ReviewRequest): Promise<Review> {
  const key = JSON.stringify([request.username.toLowerCase(), request.tone, request.refresh])
  const outcome = await deps.pendingReviews.run(key, () => requestReview(deps.reviewClient, request))
  if (outcome.done) return outcome.value
  throw new AppError(
    'still_working',
    'The review is still being written. Wait 20 seconds, then call review_github_profile again with ' +
      'exactly the same arguments to collect it. This does not start a second review.',
  )
}

function summarize(review: Review, siteUrl: string): z.infer<typeof outputSchema> {
  const { scores, roast } = review
  return {
    username: review.signals.profile.login,
    tone: review.tone,
    overall_score: scores.overall,
    category_scores: scores.categories.map(({ label, score }) => ({ category: label, score })),
    first_impressions: roast.recruiter_view.map(({ text }) => text),
    comments: roast.roast.map(({ text }) => text),
    top_fixes: roast.fixes.map(({ title, reason, steps, effort, repo }) => ({
      title,
      why: reason,
      how: steps,
      effort,
      repo,
    })),
    repo_feedback: roast.repo_feedback.map(({ repo, text }) => ({ repo, feedback: text })),
    reviewed_at: review.created_at,
    from_cache: review.is_cached,
    share_url: review.share_id ? new URL(`/r/${review.share_id}`, siteUrl).href : null,
  }
}
