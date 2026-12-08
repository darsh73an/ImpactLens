type Service = "api" | "worker";
type Check = "postgresql" | "redis" | "consumer";
type Probe = () => unknown;

function boundedCheck(probe: Probe | undefined, timeout: number) {
  let pending: Promise<boolean> | undefined;
  return async () => {
    if (!probe) return false;
    // Share in-flight checks, including a timed-out driver operation that has yet to settle.
    pending ??= Promise.resolve()
      .then(probe)
      .then(
        (result) => result !== false,
        () => false,
      )
      .finally(() => {
        pending = undefined;
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending,
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => {
            resolve(false);
          }, timeout);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
}

export function createReadinessCheck(
  service: Service,
  postgres?: Probe,
  redis?: Probe,
  consumer?: () => boolean,
) {
  const checkPostgres = boundedCheck(postgres, 6_000);
  const checkRedis = boundedCheck(redis, 3_000);
  return async () => {
    const [postgresReady, redisReady] = await Promise.all([checkPostgres(), checkRedis()]);
    const unavailable: Check[] = [];
    if (!postgresReady) unavailable.push("postgresql");
    if (!redisReady) unavailable.push("redis");
    if (service === "worker" && !consumer?.()) unavailable.push("consumer");
    return { service, status: unavailable.length ? "unavailable" : "ready", unavailable };
  };
}
