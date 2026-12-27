const DEFAULT_API_POOL_SIZE = 10;
/** The listening connections of the pool, which are held for the life of the process, and two for the work. */
const MIN_API_POOL_SIZE = 5;
const MAX_API_POOL_SIZE = 100;

/** `ALLDOTS_API_POOL_SIZE`: the most connections of the API's request pool, the default when unset or empty. */
export function readApiPoolSize(value: string | undefined): number {
  if (!value) return DEFAULT_API_POOL_SIZE;
  const size = Number(value);
  if (!/^[0-9]+$/.test(value) || size < MIN_API_POOL_SIZE || size > MAX_API_POOL_SIZE) {
    throw new Error(
      `ALLDOTS_API_POOL_SIZE is not a whole number from ${MIN_API_POOL_SIZE} to ${MAX_API_POOL_SIZE}: ${value}`,
    );
  }
  return size;
}
