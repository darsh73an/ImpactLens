import { expect, it, vi } from "vitest";

import { GET } from "../app/api/v1/analyses/[[...segments]]/route";
import Home from "../app/page";

const clerkAuth = vi.hoisted(() => vi.fn());
vi.mock("@clerk/nextjs/server", () => ({ auth: clerkAuth }));
vi.mock("next/navigation", () => ({
  redirect: (location: string) => {
    throw new Error(`Redirect to ${location}`);
  },
}));
vi.mock("../components/dashboard/dashboard", () => ({ Dashboard: () => null }));

it("redirects signed-out dashboard requests", async () => {
  clerkAuth.mockResolvedValue({ userId: null });
  await expect(Home()).rejects.toThrow("Redirect to /sign-in");
});

it("renders an authenticated dashboard keyed to the verified session", async () => {
  clerkAuth.mockResolvedValue({ userId: "user_verified", sessionId: "sess_verified" });
  await expect(Home()).resolves.toMatchObject({ key: "sess_verified" });
});

const origin = "http://127.0.0.1:3000";
function history(initialHeaders: HeadersInit = {}) {
  const headers = new Headers(initialHeaders);
  headers.set("Host", "127.0.0.1:3000");
  return GET(
    new Request(`${origin}/api/v1/analyses`, {
      headers,
    }),
    { params: Promise.resolve({}) },
  );
}

it("forwards only the server-resolved token and rejects client Authorization", async () => {
  clerkAuth.mockResolvedValue({
    userId: "user_verified",
    getToken: () => Promise.resolve("server-token"),
  });
  const fetchUpstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
  const response = await history({ "X-User-Id": "user_spoofed", Cookie: "__session=opaque" });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(fetchUpstream.mock.calls[0]?.[1]?.headers).toEqual(
    new Headers({
      Accept: "application/json",
      Authorization: "Bearer server-token",
    }),
  );
  expect((await history({ Authorization: "Bearer client-token" })).status).toBe(401);
  expect(fetchUpstream).toHaveBeenCalledTimes(1);
});

it("stops serving authenticated requests after sign-out or session expiry", async () => {
  const fetchUpstream = vi.spyOn(globalThis, "fetch");
  clerkAuth.mockResolvedValueOnce({ userId: null });
  clerkAuth.mockResolvedValueOnce({
    userId: "user_verified",
    getToken: () => Promise.resolve(null),
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await history();
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
  expect(fetchUpstream).not.toHaveBeenCalled();
});
