import { setTimeout as sleep } from 'node:timers/promises'

export type Outcome<T> = { done: true; value: T } | { done: false }

/** What the tools need: run some work, or collect it if it is already running. */
export interface CallRunner<T> {
  run(key: string, start: () => Promise<T>): Promise<Outcome<T>>
}

/**
 * Keeps slow work running after we stop waiting for it.
 *
 * Many MCP clients give up on a tool call after 60 seconds, but an AI review can take longer. So a tool
 * waits a while, and if the work is not done it asks the assistant to call again. The second call picks
 * up the same work instead of starting (and paying for) it twice.
 */
export class PendingCalls<T> implements CallRunner<T> {
  readonly #calls = new Map<string, Promise<T>>()
  readonly #waitMs: number
  readonly #keepMs: number

  /** @param keepMs how long a finished result waits to be collected */
  constructor({ waitMs = 50_000, keepMs = 10 * 60_000 } = {}) {
    this.#waitMs = waitMs
    this.#keepMs = keepMs
  }

  /** Starts the work, or joins it if work with this key is already running or waiting to be collected. */
  async run(key: string, start: () => Promise<T>): Promise<Outcome<T>> {
    const call = this.#calls.get(key) ?? this.#start(key, start)
    const stopWaiting = new AbortController()
    try {
      const outcome = await Promise.race([
        call.then((value): Outcome<T> => ({ done: true, value })),
        sleep(this.#waitMs, { done: false } as const, { signal: stopWaiting.signal }),
      ])
      if (outcome.done) this.#forget(key, call)
      return outcome
    } catch (error) {
      this.#forget(key, call)
      throw error
    } finally {
      stopWaiting.abort()
    }
  }

  /**
   * The same store, for one person only. Nobody else can collect their results, even with identical arguments.
   *
   * @param beforeStart runs before new work starts, but not when collecting. It can throw to refuse.
   */
  forOwner(owner: string, beforeStart: () => void = () => {}): CallRunner<T> {
    return {
      run: (key, start) =>
        this.run(JSON.stringify([owner, key]), async () => {
          beforeStart()
          return start()
        }),
    }
  }

  #start(key: string, start: () => Promise<T>): Promise<T> {
    const call = start()
    this.#calls.set(key, call)
    const forgetLater = () => void setTimeout(() => this.#forget(key, call), this.#keepMs).unref()
    // Handling the failure here also stops Node from exiting if it happens while nobody is waiting.
    call.then(forgetLater, forgetLater)
    return call
  }

  #forget(key: string, call: Promise<T>): void {
    if (this.#calls.get(key) === call) this.#calls.delete(key)
  }
}
