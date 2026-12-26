import * as z from 'zod'
import type { ApiClient } from '../lib/api-client.js'

export const TONES = ['gentle', 'honest', 'savage', 'recruiter'] as const

export interface ReviewRequest {
  username: string
  tone: (typeof TONES)[number]
  refresh: boolean
}

// The app tries up to three AI models for 30 seconds each, after reading the profile from GitHub.
const REVIEW_TIMEOUT_MS = 150_000

const claimSchema = z.object({ text: z.string() })

/** The parts of the app's answer we use. Zod drops the rest (raw signals and facts, most of its 22 KB). */
const reviewSchema = z.object({
  tone: z.enum(TONES),
  signals: z.object({ profile: z.object({ login: z.string() }) }),
  scores: z.object({
    overall: z.number().nullable(),
    categories: z.array(z.object({ label: z.string(), score: z.number().nullable() })),
  }),
  roast: z.object({
    recruiter_view: z.array(claimSchema),
    roast: z.array(claimSchema),
    fixes: z.array(
      z.object({
        title: z.string(),
        reason: z.string(),
        steps: z.string(),
        effort: z.enum(['quick', 'medium', 'large']),
        repo: z.string().nullable(),
      }),
    ),
    repo_feedback: z.array(z.object({ repo: z.string(), text: z.string() })),
  }),
  created_at: z.string(),
  share_id: z.string().nullish(),
  is_cached: z.boolean(),
})

export type Review = z.infer<typeof reviewSchema>

/** Asks Delete Your GitHub for a review. It answers with a saved one if that is less than 24 hours old. */
export function requestReview(client: ApiClient, request: ReviewRequest): Promise<Review> {
  return client.json({
    method: 'POST',
    path: '/api/roasts',
    body: request,
    schema: reviewSchema,
    timeoutMs: REVIEW_TIMEOUT_MS,
  })
}
