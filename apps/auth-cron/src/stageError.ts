const STAGES = ['database', 'build', 'upload'] as const;

type Stage = (typeof STAGES)[number];

/**
 * A bundle job failure, tagged with the stage that failed. The original error is kept as the cause.
 */
class StageError extends Error {
  public override readonly name = 'StageError';

  public constructor(
    public readonly stage: Stage,
    cause: unknown
  ) {
    super(`${stage} stage failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

/**
 * Runs an action of the given stage, turning whatever it throws into a {@link StageError}.
 */
async function inStage<T>(stage: Stage, action: () => T | Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (err) {
    throw new StageError(stage, err);
  }
}

export { STAGES, StageError, inStage, type Stage };
