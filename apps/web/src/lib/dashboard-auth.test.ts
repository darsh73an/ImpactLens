import { expect, it, vi } from "vitest";

import { DELETE, GET } from "../app/api/v1/analyses/[[...segments]]/route";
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
    sessionId: "sess_verified",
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
    sessionId: "sess_verified",
    getToken: () => Promise.resolve(null),
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await history();
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
  expect(fetchUpstream).not.toHaveBeenCalled();
});

it("requires a verified session and explicit confirmation to bridge a DELETE", async () => {
  const id = `analysis-${"a".repeat(64)}`;
  const path = `/api/v1/analyses/${id}`;
  const remove = (headers: Record<string, string> = {}) =>
    DELETE(
      new Request(`${origin}${path}`, {
        method: "DELETE",
        headers: { Host: new URL(origin).host, "X-Confirm-Delete": "true", ...headers },
      }),
      { params: Promise.resolve({ segments: [id] }) },
    );
  const upstream = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 204 }));
  const getToken = vi.fn().mockResolvedValue("server-token");
  clerkAuth.mockResolvedValue({ userId: "user_verified", getToken });
  expect((await remove()).status).toBe(401);
  expect(getToken).not.toHaveBeenCalled();
  clerkAuth.mockResolvedValue({ userId: "user_verified", sessionId: "sess_verified", getToken });
  expect((await remove({ Authorization: "Bearer client-token" })).status).toBe(401);
  expect((await remove({ Origin: "https://elsewhere.example" })).status).toBe(403);
  expect((await remove({ "X-Confirm-Delete": "false" })).status).toBe(400);
  const deleted = await remove({ Cookie: "__session=opaque", "X-User-Id": "user_other" });
  expect(deleted.status).toBe(204);
  expect(deleted.headers.get("cache-control")).toBe("no-store");
  expect(upstream).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(new RegExp(`127\\.0\\.0\\.1:[0-9]+${path}$`)),
    expect.objectContaining({
      method: "DELETE",
      headers: new Headers({
        Accept: "application/json",
        Authorization: "Bearer server-token",
        "X-Confirm-Delete": "true",
      }),
    }),
  );
});
