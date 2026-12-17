const STAGES = ['database', 'build', 'storage'] as const;

type Stage = (typeof STAGES)[number];

/**
 * A bundle job failure, tagged with the stage that failed. The original error is kept as the cause,
 * so log the cause itself to keep its fields (code, syscall, hostname).
 */
class StageError extends Error {
  public override readonly name = 'StageError';

  public constructor(
    public readonly stage: Stage,
    cause: unknown
  ) {
    super(`${stage} stage failed`, { cause });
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
