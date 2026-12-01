const loopbackHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?$/i;

export function isLocalRequest(
  host: string | null | undefined,
  origin: string | null | undefined,
  fetchSite: string | null | undefined,
) {
  return (
    !!host &&
    loopbackHost.test(host) &&
    (fetchSite == null || fetchSite === "same-origin" || fetchSite === "none") &&
    (origin == null || origin === `http://${host}` || origin === `https://${host}`)
  );
}
