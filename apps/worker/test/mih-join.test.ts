import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSessionToken } from "../src/auth";
import { api, apiWith, cookieOf, freshDeploy, workspaceSql } from "./support";

const endpoint = "https://ember2.chat-iq.workers.dev/api/join/mih";
const admin = { name: "Ada Lovelace", emailAddress: "ada@example.com" };
const profile = { name: "Grace Hopper", emailAddress: "grace@example.com" };
const form = () => ({ ticket: newSessionToken(), password: crypto.randomUUID() });
const join = (body: unknown, headers = {}, path = endpoint) =>
  apiWith({}, path, { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.10", ...headers }, body: JSON.stringify(body) });

async function setUp() {
  const first = await api("/api/first_run", { method: "POST", body: JSON.stringify({ ...admin, password: crypto.randomUUID() }) });
  expect(first.status).toBe(201);
  return cookieOf(first);
}

beforeEach(freshDeploy);
afterEach(() => { vi.restoreAllMocks(); });

it("sends only the single-use ticket to the fixed CRM and creates an ordinary member without verifying email", async () => {
  await setUp();
  const redeem = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(profile)).mockResolvedValue(new Response(null, { status: 410 }));
  const data = form();
  const answer = await join(data, { Cookie: "unrelated=cookie" });
  expect(redeem).toHaveBeenCalledExactlyOnceWith("https://app.makeithappenstrategies.net/api/onboarding/chat/redeem", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ticket: data.ticket }),
    redirect: "manual",
    signal: expect.any(AbortSignal),
  });
  expect(answer.status).toBe(201);
  const result = await answer.json();
  expect(result).toEqual({ user: { name: profile.name, id: expect.any(String), administrator: false } });
  expect(answer.headers.get("Set-Cookie")).toContain("HttpOnly; SameSite=None; Secure; Partitioned");
  expect(await (await api("/api/me", { headers: { Cookie: cookieOf(answer) } })).json()).toEqual(result);
  expect(await workspaceSql("SELECT role, email_verified_at FROM users WHERE email_address = ?", profile.emailAddress)).toEqual([{ role: 0, email_verified_at: null }]);
  expect((await join(data)).status).toBe(422);
});

it("never signs into an existing account or changes a signed-in session", async () => {
  const cookie = await setUp();
  const redeem = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(admin));
  const active = await join(form(), { Cookie: cookie });
  expect(active.status).toBe(409);
  expect(await active.json()).toMatchObject({ redirect: "/" });
  expect(redeem).not.toHaveBeenCalled();
  const duplicate = await join(form());
  expect(duplicate.status).toBe(409);
  expect(duplicate.headers.has("Set-Cookie")).toBe(false);
  expect(await duplicate.json()).toEqual({ error: expect.any(String) });
  expect(await workspaceSql("SELECT count(*) AS n FROM sessions")).toEqual([{ n: 1 }]);
});

it("rejects other deployments, cross-site writes and attempts to supply details before redemption", async () => {
  await setUp();
  const redeem = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(profile));
  expect((await join(form(), {}, "/api/join/mih")).status).toBe(404);
  expect((await join(form(), { "Sec-Fetch-Site": "cross-site" })).status).toBe(422);
  for (const invalid of [{ ticket: "incomplete" }, { password: "" }, profile, { administrator: true }]) {
    expect((await join({ ...form(), ...invalid })).status).toBe(422);
  }
  expect(redeem).not.toHaveBeenCalled();
});

it("checks workspace policy both before and after redeeming a ticket", async () => {
  const cookie = await setUp();
  const redeem = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    const disabled = await api("/api/account", { method: "PATCH", headers: { Cookie: cookie }, body: JSON.stringify({ settings: { joinLink: false } }) });
    expect(disabled.status).toBe(200);
    return Response.json(profile);
  });
  expect((await join(form())).status).toBe(403);
  expect((await join(form())).status).toBe(403);
  expect(redeem).toHaveBeenCalledTimes(1);
  expect(await workspaceSql("SELECT count(*) AS n FROM users")).toEqual([{ n: 1 }]);
});

it("fails closed on redirects, oversized responses, connection errors and invalid profile fields", async () => {
  await setUp();
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.redirect("https://example.org/"))
    .mockResolvedValueOnce(Response.json({ ...profile, name: "x".repeat(5000) }))
    .mockRejectedValueOnce(new Error("private"))
    .mockResolvedValueOnce(Response.json({ ...profile, emailAddress: "invalid" }))
    .mockResolvedValueOnce(Response.json({ ...profile, name: "x".repeat(500) }));
  for (const status of [503, 503, 503, 422, 422]) {
    const response = await join(form());
    expect(response.status).toBe(status);
    expect(response.headers.has("Set-Cookie")).toBe(false);
    expect(await response.text()).not.toContain("private");
  }
});

it("throttles invalid tickets on the same network before contacting the CRM", async () => {
  await setUp();
  const redeem = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 410 }));
  for (let i = 0; i < 30; i++) expect((await join(form())).status).toBe(422);
  expect((await join(form())).status).toBe(429);
  expect(redeem).toHaveBeenCalledTimes(30);
});
