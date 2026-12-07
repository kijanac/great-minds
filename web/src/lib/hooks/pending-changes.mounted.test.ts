import { Uuid } from "@great-minds/domain";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { auth } from "#lib/auth.svelte.ts";
import Fixture from "./pending-changes-fixture.svelte";

const uuid = (value: number) =>
  Uuid.make(`00000000-0000-4000-8000-${String(value).padStart(12, "0")}`);
const person = (id: number, name: string, access: string) => ({
  id: uuid(id),
  user_id: uuid(id + 100),
  name,
  email: `${name.toLowerCase()}@example.com`,
  access,
  admin: false,
  requested_at: "2026-01-01T00:00:00Z",
  decided_at: null,
});
const json = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });

let target: HTMLDivElement;
let dispose: () => Promise<void>;
let people: ReturnType<typeof person>[];
let saves: { id: string; settle: (response: Response) => void }[];

const row = (name: string) => {
  const found = [...target.querySelectorAll("li")].find((item) => item.textContent?.includes(name));
  if (found === undefined) throw new Error(`Missing row: ${name}`);
  return found;
};
const press = (name: string, label: string) => {
  const button = [...row(name).querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (button === undefined) throw new Error(`Missing ${label} for ${name}`);
  button.click();
  flushSync();
};
const settle = async (id: number, response: Response) => {
  await vi.waitFor(() => expect(saves.some((save) => save.id === uuid(id))).toBe(true));
  saves.find((save) => save.id === uuid(id))?.settle(response);
};

beforeEach(() => {
  target = document.createElement("div");
  document.body.append(target);
  people = [person(1, "Dmitri", "pending"), person(2, "Elena", "pending")];
  saves = [];
  auth.isAuthenticated = true;
  auth.userId = uuid(900);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      location.origin,
    );
    if (init?.method !== "POST") return json(people);
    return new Promise<Response>((resolve) =>
      saves.push({ id: url.pathname.split("/").at(-1) ?? "", settle: resolve }),
    );
  });
  const component = mount(Fixture, { target });
  dispose = () => unmount(component);
  flushSync();
});

afterEach(async () => {
  await dispose();
  target.remove();
  vi.unstubAllGlobals();
});

const hasButton = (name: string, label: string) =>
  [...target.querySelectorAll("li")]
    .filter((item) => item.textContent?.includes(name))
    .some((item) =>
      [...item.querySelectorAll("button")].some((button) => button.textContent?.trim() === label),
    );
const listed = (name: string) =>
  [...target.querySelectorAll("li")].some((item) => item.textContent?.includes(name));

it("shows a change at once, and reports a failed save even after a later change", async () => {
  await vi.waitFor(() => expect(hasButton("Dmitri", "approve")).toBe(true));

  press("Dmitri", "approve");
  press("Elena", "decline");
  expect(hasButton("Dmitri", "approve")).toBe(false);
  expect(listed("Dmitri")).toBe(true);
  expect(listed("Elena")).toBe(false);

  await settle(1, new Response(null, { status: 503 }));
  people = [people[0]!];
  await settle(2, new Response(null, { status: 204 }));

  await vi.waitFor(() => expect(hasButton("Dmitri", "approve")).toBe(true));
  expect(listed("Elena")).toBe(false);
  expect(target.querySelector('[role="alert"]')?.textContent).toContain("503");
});
